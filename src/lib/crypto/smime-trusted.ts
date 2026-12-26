// Trusted S/MIME issuers and trusted signer certificates (rootiest/rootiest-
// mail-android#95, rootiest/rootiest-infra#342): what smime/trust.ts checks a
// signer against. The webmail's Encryption plugin has the same lists
// (src/smime/index.js loadTrust): its admin's trusted issuers, the member's
// own issuers and signer certificates, and the recipient certificates the
// member imported by hand.
//
// Here the admin's part is the issuers the Rootiest build trusts by itself
// (smime/builtin-issuers.ts); the member's own are in smime-trust-store.
//
// The key backup (key-backup.ts) is one OpenPGP private-key block, so it
// can't carry these: unlike the webmail's JSON backup, it leaves them out.

import { isRootiest } from '../rootiest';
import { useSmimeTrustStore, type TrustedSmimeRecord } from '../../stores/smime-trust-store';
import { visibleKeys } from './key-account';
import { distrustCertificate, keysChanged, trustSignerCertificate as keepTrustedCertificate } from './keyring';
import { base64Decode, base64Encode } from './mime';
import { ROOTIEST_SMIME_ROOT_PEM } from './smime/builtin-issuers';
import type { SmimeTrustInput } from './smime/trust';

const pemBody = (pem: string) => base64Decode(pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, ''));

/** The issuers the Rootiest build trusts by itself, as DER. */
export function builtInIssuers(rootiest = isRootiest): Uint8Array[] {
  return rootiest ? [pemBody(ROOTIEST_SMIME_ROOT_PEM)] : [];
}

/**
 * What a verification trusts: the built-in issuers, the member's own, and as
 * single certificates the ones they trusted from a signed message and the
 * certificates they imported by hand under Recipient certificates.
 */
export function smimeTrustInput({ builtIn = isRootiest }: { builtIn?: boolean } = {}): SmimeTrustInput {
  const trusted = useSmimeTrustStore.getState().trusted;
  const issuers = [
    ...builtInIssuers(builtIn),
    ...trusted.filter((r) => r.kind === 'issuer' && r.certificate).map((r) => base64Decode(r.certificate!)),
  ];
  const chosen = visibleKeys()
    .filter((k) => k.kind === 'smime' && !k.hasPrivate && (k.source === 'import' || k.trusted === true))
    .map((k) => k.fingerprint);
  return { issuers, pinned: [...trusted.filter((r) => r.kind === 'signer').map((r) => r.fingerprint), ...chosen] };
}

/** A trusted issuer or signer certificate as the settings list it. */
export interface TrustedView {
  kind: 'issuer' | 'signer';
  fingerprint: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  /** Name constraints of an issuer: the names it may vouch for, and the ones it may not. */
  permitted: string[];
  excluded: string[];
  /** A trusted signer's addresses. */
  emails?: string[];
  /** Trusted by the app itself: can't be removed. */
  builtIn: boolean;
}

/** Why an issuer file is refused. */
export class IssuerRefusedError extends Error {
  reason: 'notCa' | 'nameConstraints' | 'unreadable';
  constructor(reason: IssuerRefusedError['reason']) {
    super(`Issuer refused: ${reason}`);
    this.name = 'IssuerRefusedError';
    this.reason = reason;
  }
}

/** An issuer from a file, ready to be trusted. */
export interface IssuerCandidate {
  der: Uint8Array;
  view: TrustedView;
}

async function describe(der: Uint8Array, kind: 'issuer' | 'signer', builtIn: boolean): Promise<TrustedView> {
  const cert = await import('./smime/certificate');
  const parsed = cert.parseCertificateDer(der);
  const info = await cert.extractCertificateInfo(parsed, der);
  const constraints = cert.issuerCapabilities(parsed).nameConstraints;
  const names = (byForm: Record<1 | 2, string[]> | undefined) => [...(byForm?.[1] ?? []), ...(byForm?.[2] ?? []).map((n) => `DNS:${n}`)];
  return {
    kind,
    fingerprint: info.fingerprint,
    subject: info.subject,
    issuer: info.issuer,
    notBefore: info.notBefore,
    notAfter: info.notAfter,
    permitted: names(constraints?.permitted),
    excluded: names(constraints?.excluded),
    ...(kind === 'signer' ? { emails: info.emailAddresses } : {}),
    builtIn,
  };
}

/** Everything trusted, built-in issuers first, for the settings. */
export async function trustedList(records: TrustedSmimeRecord[] = useSmimeTrustStore.getState().trusted, rootiest = isRootiest): Promise<TrustedView[]> {
  const out: TrustedView[] = [];
  for (const der of builtInIssuers(rootiest)) out.push(await describe(der, 'issuer', true));
  const builtIn = new Set(out.map((v) => v.fingerprint));
  for (const r of records) {
    // An issuer the app trusts by itself, added again: listed once.
    if (r.kind === 'issuer' && builtIn.has(r.fingerprint)) continue;
    if (r.kind === 'issuer' && r.certificate) {
      try {
        out.push(await describe(base64Decode(r.certificate), 'issuer', false));
        continue;
      } catch {
        // unreadable: listed from the record, so it can be removed
      }
    }
    out.push({ kind: r.kind, fingerprint: r.fingerprint, subject: r.subject, issuer: r.issuer, notBefore: r.notBefore, notAfter: r.notAfter, permitted: [], excluded: [], emails: r.emails, builtIn: false });
  }
  return out;
}

/**
 * The issuers in a certificate file (PEM, possibly several, or DER) that may
 * vouch for others: certificate authorities whose name constraints, if any,
 * can be checked. IssuerRefusedError when there are none.
 */
export async function readIssuerFile(bytes: Uint8Array): Promise<IssuerCandidate[]> {
  const cert = await import('./smime/certificate');
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const pems = cert.pemCertificates(text);
  const ders = pems.length ? pems : /-----BEGIN /.test(text) ? [] : [bytes];
  const out: IssuerCandidate[] = [];
  let readable = false;
  let constrained = false;
  for (const der of ders) {
    let parsed;
    try {
      parsed = cert.parseCertificateDer(der);
    } catch {
      continue;
    }
    readable = true;
    const caps = cert.issuerCapabilities(parsed);
    if (caps.isCa && caps.uncheckable) constrained = true;
    if (!caps.canIssue) continue;
    const exact = new Uint8Array(parsed.toSchema(true).toBER(false));
    const view = await describe(exact, 'issuer', false);
    if (!out.some((c) => c.view.fingerprint === view.fingerprint)) out.push({ der: exact, view });
  }
  if (out.length === 0) throw new IssuerRefusedError(!readable ? 'unreadable' : constrained ? 'nameConstraints' : 'notCa');
  return out;
}

/** Trust the issuers read by readIssuerFile; open messages verify again. */
export function addTrustedIssuers(candidates: IssuerCandidate[]): void {
  const { save } = useSmimeTrustStore.getState();
  for (const { der, view } of candidates) {
    save({
      kind: 'issuer',
      fingerprint: view.fingerprint,
      certificate: base64Encode(der, 1 << 30),
      subject: view.subject,
      issuer: view.issuer,
      notBefore: view.notBefore,
      notAfter: view.notAfter,
      addedAt: new Date().toISOString(),
    });
  }
  keysChanged();
}

/**
 * Trust one signer's certificate ("Trust" on a signed message): kept by
 * fingerprint, as the plugin's kind 'signer', and as a certificate mail to
 * its addresses is encrypted with. Refused unless it names `fromEmail`.
 */
export async function trustSignerCertificate(der: Uint8Array, fromEmail?: string): Promise<void> {
  const { describeCertificate } = await import('./smime/certificate');
  const info = await describeCertificate(der);
  const email = fromEmail ?? info.emailAddresses[0];
  if (email) await keepTrustedCertificate(der, email);
  useSmimeTrustStore.getState().save({
    kind: 'signer',
    fingerprint: info.fingerprint,
    subject: info.subject,
    issuer: info.issuer,
    notBefore: info.notBefore,
    notAfter: info.notAfter,
    emails: info.emailAddresses,
    addedAt: new Date().toISOString(),
  });
  keysChanged();
}

/** Stop trusting an issuer or signer certificate of the member's. */
export function removeTrusted(view: Pick<TrustedView, 'kind' | 'fingerprint' | 'builtIn'>): void {
  if (view.builtIn) return;
  useSmimeTrustStore.getState().remove(view.kind, view.fingerprint);
  if (view.kind === 'signer') distrustCertificate(view.fingerprint);
  keysChanged();
}
