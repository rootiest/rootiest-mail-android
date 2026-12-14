// A private key as the key service hands out a managed one (rootiest-wks
// docs/api.md, "Member certificates"): PEM "ENCRYPTED PRIVATE KEY", PKCS #8
// with PBES2 (PBKDF2 and AES-CBC), the managed phrase as the password. A
// port of openEncryptedKey in the webmail plugin's src/rootiest/smime-
// certificate.js, on the app's WebCrypto.

import * as asn1js from 'asn1js';
import { toArrayBuffer, webCrypto } from '../provider';
import { pemToDer } from './certificate';

const OID_PBES2 = '1.2.840.113549.1.5.13';
const OID_PBKDF2 = '1.2.840.113549.1.5.12';
const PRF_HASH: Record<string, string> = {
  '1.2.840.113549.2.7': 'SHA-1',
  '1.2.840.113549.2.9': 'SHA-256',
  '1.2.840.113549.2.10': 'SHA-384',
  '1.2.840.113549.2.11': 'SHA-512',
};
const AES_CBC_BITS: Record<string, number> = { '2.16.840.1.101.3.4.1.2': 128, '2.16.840.1.101.3.4.1.42': 256 };
const MAX_ITERATIONS = 10_000_000;

/** The password doesn't open the key. */
export class EncryptedKeyPasswordError extends Error {
  constructor() {
    super('Incorrect passphrase');
    this.name = 'EncryptedKeyPasswordError';
  }
}

const oidOf = (node: unknown): string => (node instanceof asn1js.ObjectIdentifier ? node.valueBlock.toString() : '');
const childrenOf = (node: unknown): asn1js.AsnType[] => (node instanceof asn1js.Sequence ? node.valueBlock.value : []);

/** Whether `text` is a PEM encrypted private key. */
export function isEncryptedKeyPem(text: string): boolean {
  return /-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(text);
}

/**
 * The PKCS #8 bytes of an encrypted private key, opened with `password` as
 * UTF-8. Throws EncryptedKeyPasswordError when it doesn't open. Wipe the
 * result when done.
 */
export async function openEncryptedKey(pem: string, password: string): Promise<Uint8Array> {
  const parsed = asn1js.fromBER(toArrayBuffer(pemToDer(pem)));
  if (parsed.offset === -1) throw new Error('Not an encrypted private key');
  const [alg, data] = childrenOf(parsed.result);
  const [algOid, params] = childrenOf(alg);
  if (oidOf(algOid) !== OID_PBES2 || !(data instanceof asn1js.OctetString)) throw new Error('Not a PBES2 private key');
  const [kdf, scheme] = childrenOf(params);
  const [kdfOid, kdfParams] = childrenOf(kdf);
  if (oidOf(kdfOid) !== OID_PBKDF2) throw new Error('Not PBKDF2');
  const [saltNode, countNode, ...rest] = childrenOf(kdfParams);
  let hash = 'SHA-1';
  for (const node of rest) {
    if (!(node instanceof asn1js.Sequence)) continue; // keyLength
    hash = PRF_HASH[oidOf(childrenOf(node)[0])];
    if (!hash) throw new Error('Unsupported PBKDF2 hash');
  }
  const iterations = countNode instanceof asn1js.Integer ? countNode.valueBlock.valueDec : 0;
  if (!(saltNode instanceof asn1js.OctetString) || !(iterations > 0 && iterations <= MAX_ITERATIONS)) throw new Error('Bad PBKDF2 parameters');
  const [cipherOid, ivNode] = childrenOf(scheme);
  const bits = AES_CBC_BITS[oidOf(cipherOid)];
  if (!bits || !(ivNode instanceof asn1js.OctetString)) throw new Error('Unsupported cipher');

  const subtle = webCrypto().subtle;
  const base = await subtle.importKey('raw', toArrayBuffer(new TextEncoder().encode(password)), 'PBKDF2', false, ['deriveKey']);
  const key = await subtle.deriveKey(
    { name: 'PBKDF2', salt: toArrayBuffer(saltNode.valueBlock.valueHexView), iterations, hash },
    base, { name: 'AES-CBC', length: bits }, false, ['decrypt'],
  );
  try {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(ivNode.valueBlock.valueHexView) }, key, toArrayBuffer(data.valueBlock.valueHexView)));
  } catch {
    throw new EncryptedKeyPasswordError();
  }
}
