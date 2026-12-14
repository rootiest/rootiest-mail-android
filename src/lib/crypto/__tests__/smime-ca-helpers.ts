// Throwaway certificate authorities, intermediates and mail certificates for
// the S/MIME trust tests, made with pkijs. A port of the webmail Encryption
// plugin's test/smime/helpers/test-certificates.mjs. Keys are ECDSA (P-256
// unless asked) and exist only in memory; every name is fake (example.org,
// .example) or a Rootiest domain on a certificate no real key signed.
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { smimeSignOpaque } from '../smime/cms';

const EC: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' };
export const P384: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-384' };
const DAY = 86_400_000;
const EMAIL_PROTECTION = '1.3.6.1.5.5.7.3.4';
const KEY_USAGE = ['digitalSignature', 'contentCommitment', 'keyEncipherment', 'dataEncipherment', 'keyAgreement',
  'keyCertSign', 'cRLSign', 'encipherOnly', 'decipherOnly'];

let serial = 1000;
const engine = () => new pkijs.CryptoEngine({ name: 'test', crypto: globalThis.crypto });

export interface Made {
  key: CryptoKeyPair;
  cert: pkijs.Certificate;
  der: Uint8Array;
  algorithm: EcKeyGenParams;
}

function name(cn: string, email?: string): pkijs.AttributeTypeAndValue[] {
  const rdn = [new pkijs.AttributeTypeAndValue({ type: '2.5.4.3', value: new asn1js.Utf8String({ value: cn }) })];
  if (email) rdn.push(new pkijs.AttributeTypeAndValue({ type: '1.2.840.113549.1.9.1', value: new asn1js.IA5String({ value: email }) }));
  return rdn;
}

function keyUsage(bits: string[]): pkijs.Extension {
  let value = 0;
  let last = 0;
  for (const bit of bits) {
    const i = KEY_USAGE.indexOf(bit);
    value |= 1 << (15 - i);
    last = Math.max(last, i);
  }
  const bytes = last >= 8 ? [value >> 8, value & 0xff] : [value >> 8];
  const bitString = new asn1js.BitString({ valueHex: new Uint8Array(bytes).buffer, unusedBits: bytes.length * 8 - (last + 1) });
  return new pkijs.Extension({ extnID: '2.5.29.15', critical: true, extnValue: bitString.toBER(false) });
}

function basicConstraints(ca: boolean, pathLen?: number): pkijs.Extension {
  const bc = new pkijs.BasicConstraints(pathLen === undefined ? { cA: ca } : { cA: ca, pathLenConstraint: pathLen });
  return new pkijs.Extension({ extnID: '2.5.29.19', critical: true, extnValue: bc.toSchema().toBER(false) });
}

async function make({ subject, issuer, publicKey, signingKey, extensions, notBefore, notAfter }: {
  subject: pkijs.AttributeTypeAndValue[];
  issuer?: Made;
  publicKey: CryptoKey;
  signingKey: CryptoKey;
  extensions: pkijs.Extension[];
  notBefore?: Date;
  notAfter?: Date;
}): Promise<{ cert: pkijs.Certificate; der: Uint8Array }> {
  const cert = new pkijs.Certificate();
  cert.version = 2;
  cert.serialNumber = new asn1js.Integer({ value: serial++ });
  cert.subject.typesAndValues.push(...subject);
  cert.issuer.typesAndValues.push(...(issuer ? issuer.cert.subject.typesAndValues : subject));
  cert.notBefore.value = notBefore ?? new Date(Date.now() - DAY);
  cert.notAfter.value = notAfter ?? new Date(Date.now() + 30 * DAY);
  cert.extensions = extensions;
  await cert.subjectPublicKeyInfo.importKey(publicKey, engine());
  await cert.sign(signingKey, 'SHA-256', engine());
  const der = new Uint8Array(cert.toSchema(true).toBER(false));
  return { cert: pkijs.Certificate.fromBER(der), der };
}

/** A subtree: a string is an rfc822Name, ['dns', name] a dNSName, a pkijs.GeneralName as it is. */
export function subtree(base: string | [string, string] | pkijs.GeneralName, extra: { minimum?: number; maximum?: number } = {}): pkijs.GeneralSubtree {
  return new pkijs.GeneralSubtree({
    base: base instanceof pkijs.GeneralName ? base
      : Array.isArray(base) ? new pkijs.GeneralName({ type: 2, value: base[1] }) : new pkijs.GeneralName({ type: 1, value: base }),
    ...extra,
  });
}

/** Name constraints permitting and excluding the given subtrees (see subtree). */
export function constraints({ permit = [], exclude = [] }: { permit?: Array<string | [string, string]>; exclude?: Array<string | [string, string]> }): pkijs.NameConstraints {
  return new pkijs.NameConstraints({
    ...(permit.length ? { permittedSubtrees: permit.map((b) => subtree(b)) } : {}),
    ...(exclude.length ? { excludedSubtrees: exclude.map((b) => subtree(b)) } : {}),
  });
}

/** A directoryName general name (O=<org>): a form of name constraint not checked. */
export function directoryName(org: string): pkijs.GeneralName {
  return new pkijs.GeneralName({
    type: 4,
    value: new pkijs.RelativeDistinguishedNames({ typesAndValues: [new pkijs.AttributeTypeAndValue({ type: '2.5.4.10', value: new asn1js.Utf8String({ value: org }) })] }),
  });
}

/**
 * A certificate authority, self-signed unless `issuer` signs it. `ca: false`
 * leaves the CA flag out; `nameConstraints` adds the extension (critical with
 * `nameConstraintsCritical`). `selfIssued` takes the issuer's subject (a key
 * rollover). `emails` adds rfc822Name alternative names.
 */
export async function makeCa(cn: string, {
  issuer, ca = true, pathLen, keyUsage: bits = ['keyCertSign', 'cRLSign'], notBefore, notAfter, nameConstraints,
  nameConstraintsCritical = true, algorithm = EC, key, selfIssued = false, emails = [],
}: {
  issuer?: Made; ca?: boolean; pathLen?: number; keyUsage?: string[] | null; notBefore?: Date; notAfter?: Date;
  nameConstraints?: pkijs.NameConstraints; nameConstraintsCritical?: boolean; algorithm?: EcKeyGenParams; key?: CryptoKeyPair;
  selfIssued?: boolean; emails?: string[];
} = {}): Promise<Made> {
  const keys = key ?? await globalThis.crypto.subtle.generateKey(algorithm, false, ['sign', 'verify']) as CryptoKeyPair;
  const extensions = [basicConstraints(ca, pathLen), ...(bits ? [keyUsage(bits)] : [])];
  if (nameConstraints) {
    extensions.push(new pkijs.Extension({ extnID: '2.5.29.30', critical: nameConstraintsCritical, extnValue: nameConstraints.toSchema().toBER(false) }));
  }
  if (emails.length) {
    extensions.push(new pkijs.Extension({
      extnID: '2.5.29.17',
      extnValue: new pkijs.GeneralNames({ names: emails.map((value) => new pkijs.GeneralName({ type: 1, value })) }).toSchema().toBER(false),
    }));
  }
  const made = await make({
    subject: selfIssued && issuer ? issuer.cert.subject.typesAndValues : name(cn),
    issuer,
    publicKey: keys.publicKey,
    signingKey: issuer ? issuer.key.privateKey : keys.privateKey,
    extensions,
    notBefore,
    notAfter,
  });
  return { key: keys, algorithm, ...made };
}

/**
 * A mail certificate issued by `issuer` (self-signed without one), for
 * `emails` in its alternative names and `subjectEmail` in its subject.
 * `eku` null leaves extended key usage out; `dnsNames` adds dNSName names.
 * `publicKey` certifies a key made elsewhere (the returned pair then has
 * no private key).
 */
export async function makeLeaf(issuer: Made | null, {
  cn = 'Mail user', emails = [], subjectEmail, keyUsage: bits = ['digitalSignature', 'keyAgreement'], eku = [EMAIL_PROTECTION],
  notBefore, notAfter, dnsNames = [], publicKey,
}: {
  cn?: string; emails?: string[]; subjectEmail?: string; keyUsage?: string[] | null; eku?: string[] | null;
  notBefore?: Date; notAfter?: Date; dnsNames?: string[]; publicKey?: CryptoKey;
} = {}): Promise<Made> {
  const keys = publicKey
    ? { publicKey, privateKey: undefined as unknown as CryptoKey }
    : await globalThis.crypto.subtle.generateKey(EC, true, ['sign', 'verify']) as CryptoKeyPair;
  const extensions = [basicConstraints(false)];
  if (bits) extensions.push(keyUsage(bits));
  if (eku) extensions.push(new pkijs.Extension({ extnID: '2.5.29.37', extnValue: new pkijs.ExtKeyUsage({ keyPurposes: eku }).toSchema().toBER(false) }));
  if (emails.length || dnsNames.length) {
    const names = [...emails.map((value) => ({ type: 1 as const, value })), ...dnsNames.map((value) => ({ type: 2 as const, value }))];
    extensions.push(new pkijs.Extension({
      extnID: '2.5.29.17',
      extnValue: new pkijs.GeneralNames({ names: names.map((n) => new pkijs.GeneralName(n)) }).toSchema().toBER(false),
    }));
  }
  const made = await make({
    subject: name(cn, subjectEmail),
    issuer: issuer ?? undefined,
    publicKey: keys.publicKey,
    signingKey: issuer ? issuer.key.privateKey : keys.privateKey,
    extensions,
    notBefore,
    notAfter,
  });
  return { key: keys, algorithm: EC, ...made };
}

/** Opaque CMS SignedData over `content`, signed by `leaf` (the app's own signing), carrying `chain` as well. */
export async function signedCms(content: Uint8Array, leaf: Made, chain: Made[] = []): Promise<Uint8Array> {
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey('pkcs8', leaf.key.privateKey));
  return smimeSignOpaque(content, { pkcs8, certificate: leaf.der, chain: chain.map((c) => c.der), algorithm: 'ECDSA-P256' });
}

/** A certificate as PEM text. */
export function pem(der: Uint8Array): string {
  const b64 = Buffer.from(der).toString('base64').match(/.{1,64}/g)!.join('\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}
