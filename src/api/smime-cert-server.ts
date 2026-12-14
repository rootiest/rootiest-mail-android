// Member certificates on the key service (rootiest-wks docs/api.md, "Member
// certificates"; rootiest/rootiest-infra#342): S/MIME certificates from the
// Rootiest members CA for the member's own addresses. Every request is a
// POST to https://wks.rootiest.dev/api/v1/smime-cert with an `action`, sent
// with the RootiestID token the app already sends to Stalwart, as the
// calendar key's (api/calendar-key-server.ts). The webmail's Encryption
// plugin asks the same service (its src/rootiest/smime-cert-server.ts).
// `get` lists the addresses the member may certify, and `issue` may choose
// among them (the service checks the choice).

import { jmapClient } from './jmap-client';
import { ROOTIEST_SMIME_CERT_URL } from '../lib/rootiest';
import { serverBackupAvailable } from './key-backup-server';

/**
 * What happened to an address's SMIMEA record: created, updated, unchanged,
 * no_zone (that domain's DNS isn't published by Rootiest yet), failed
 * (publish retries) or off. For an address the new certificate leaves out:
 * removed (its members CA record was deleted), or failed.
 */
export type SmimeaOutcome = string;

export interface Challenge {
  nonce: string;
  /** The text to sign, as UTF-8. */
  message: string;
  expires: string;
}

export interface Issued {
  /** PEM. */
  certificate: string;
  /** PEM, the members CA then the root. */
  chain: string[];
  serial: string;
  notBefore: string;
  notAfter: string;
  addresses: string[];
  managed: boolean;
  smimea: Record<string, SmimeaOutcome>;
}

export interface HeldCertificate {
  certificate: string;
  serial: string;
  issued: string;
  notAfter: string;
  addresses: string[];
  managed: boolean;
  /** For a key the service holds: PKCS #8, PBES2, under the managed phrase. */
  encryptedKey?: string;
}

export interface MemberCertificates {
  /** Valid ones only, newest first. */
  certificates: HeldCertificate[];
  /** Expired ones whose key the service holds, newest first: kept to read old mail. */
  expired?: HeldCertificate[];
  chain: string[];
  managed: boolean;
  /** Every address the member may certify; undefined when the service couldn't ask the mail server. */
  available?: string[];
}

export interface IssueRequest {
  /** Base64 DER SubjectPublicKeyInfo; left out, a managed member gets a key the service makes. */
  publicKey?: string;
  nonce?: string;
  /** Base64 of the raw r || s or a DER ECDSA-Sig-Value. */
  signature?: string;
  /** The addresses to certify, from `available` (1 to 20); left out, all of them. */
  addresses?: string[];
}

/**
 * The service refused or failed; `code` is its error code (docs/api.md) or
 * `http_<status>` (`unreachable` when nothing came back). For bad_address,
 * `addresses` lists the ones refused.
 */
export class SmimeCertError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly addresses: string[] = []) {
    super(`Certificate service: ${code}`);
    this.name = 'SmimeCertError';
  }
}

/** Can this account ask for a certificate? The same accounts as the key backup (Rootiest's mail server, a token). */
export function smimeCertServerAvailable(): boolean {
  return serverBackupAvailable();
}

type Doc = Record<string, unknown> | null;

async function call(body: Record<string, unknown>): Promise<{ status: number; doc: Doc }> {
  let res: Response;
  try {
    await jmapClient.ensureFreshToken();
    res = await fetch(ROOTIEST_SMIME_CERT_URL, {
      method: 'POST',
      headers: { Authorization: jmapClient.authHeader, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    // Nothing came back from the service (offline, no token).
    throw new SmimeCertError(0, 'unreachable');
  }
  const text = await res.text().catch(() => '');
  let doc: Doc = null;
  try {
    const parsed = text ? JSON.parse(text) : null;
    doc = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { status: res.status, doc };
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

function fail(status: number, doc: Doc): never {
  throw new SmimeCertError(status, typeof doc?.error === 'string' ? doc.error : `http_${status}`, strings(doc?.addresses));
}

function outcomes(v: unknown): Record<string, SmimeaOutcome> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, o]) => typeof o === 'string')) as Record<string, string>;
}

/** A challenge to sign with the key that is to be certified. */
export async function fetchChallenge(): Promise<Challenge> {
  const { status, doc } = await call({ action: 'challenge' });
  if (status !== 200 || !str(doc?.nonce) || !str(doc?.message)) fail(status, doc);
  return { nonce: str(doc!.nonce), message: str(doc!.message), expires: str(doc!.expires) };
}

/** A certificate for the member's addresses (and SMIMEA records for it). */
export async function issueCertificate(request: IssueRequest): Promise<Issued> {
  const { status, doc } = await call({ action: 'issue', ...request });
  if (status !== 200 || !str(doc?.certificate)) fail(status, doc);
  return {
    certificate: str(doc!.certificate),
    chain: strings(doc!.chain),
    serial: str(doc!.serial),
    notBefore: str(doc!.notBefore),
    notAfter: str(doc!.notAfter),
    addresses: strings(doc!.addresses),
    managed: doc!.managed === true,
    smimea: outcomes(doc!.smimea),
  };
}

/** The member's valid certificates, the expired ones whose keys it holds, whether their keys are managed, and the addresses they may certify. */
export async function fetchCertificates(): Promise<MemberCertificates> {
  const { status, doc } = await call({ action: 'get' });
  if (status !== 200 || !Array.isArray(doc?.certificates)) fail(status, doc);
  const held = (list: unknown): HeldCertificate[] => (Array.isArray(list) ? list : [])
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object' && typeof (c as Record<string, unknown>).certificate === 'string')
    .map((c) => ({
      certificate: str(c.certificate),
      serial: str(c.serial),
      issued: str(c.issued),
      notAfter: str(c.notAfter),
      addresses: strings(c.addresses),
      managed: c.managed === true,
      ...(str(c.encryptedKey) ? { encryptedKey: str(c.encryptedKey) } : {}),
    }));
  return {
    certificates: held(doc!.certificates),
    // A service from before rootiest-infra#342's last item has no `expired`.
    expired: held(doc!.expired),
    chain: strings(doc!.chain),
    managed: doc!.managed === true,
    ...(Array.isArray(doc!.available) ? { available: strings(doc!.available) } : {}),
  };
}

/** Write the SMIMEA records of the newest valid certificate again. */
export async function publishAgain(): Promise<{ serial: string; smimea: Record<string, SmimeaOutcome> }> {
  const { status, doc } = await call({ action: 'publish' });
  if (status !== 200) fail(status, doc);
  return { serial: str(doc?.serial), smimea: outcomes(doc?.smimea) };
}
