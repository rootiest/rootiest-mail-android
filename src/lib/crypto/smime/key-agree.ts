// ECDH mail (RFC 5753): the content key from a KeyAgreeRecipientInfo,
// ephemeral-static, with the ANSI X9.63 KDF and AES key wrap. A port of the
// webmail Encryption plugin's src/smime/key-agree.js, so mail to an EC
// certificate (a Rootiest certificate is P-384) opens here as it does there.
//
// Not pkijs' own path: its ECC-CMS-SharedInfo always carries an entityUInfo,
// empty without a UKM, so the key it derives doesn't match mail from
// OpenSSL. The AES key unwrap is WebCrypto's AES-KW (react-native-quick-
// crypto in the app, Node's in the tests).

import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { concatBytes, toArrayBuffer, webCrypto } from '../provider';
import { UnsupportedAlgorithmError } from './engine';

const OID_EC_PUBLIC_KEY = '1.2.840.10045.2.1';

// dhSinglePass-stdDH and -cofactorDH. The NIST curves have cofactor 1, so they're the same.
const KDF_HASHES: Record<string, string> = {
  '1.3.133.16.840.63.0.2': 'SHA-1',
  '1.3.132.1.11.1': 'SHA-256',
  '1.3.132.1.11.2': 'SHA-384',
  '1.3.132.1.11.3': 'SHA-512',
  '1.3.133.16.840.63.0.3': 'SHA-1',
  '1.3.132.1.14.1': 'SHA-256',
  '1.3.132.1.14.2': 'SHA-384',
  '1.3.132.1.14.3': 'SHA-512',
};
const WRAP_BITS: Record<string, number> = {
  '2.16.840.1.101.3.4.1.5': 128,
  '2.16.840.1.101.3.4.1.25': 192,
  '2.16.840.1.101.3.4.1.45': 256,
};
const CURVES: Record<string, { name: string; bits: number }> = {
  '1.2.840.10045.3.1.7': { name: 'P-256', bits: 256 },
  '1.3.132.0.34': { name: 'P-384', bits: 384 },
  '1.3.132.0.35': { name: 'P-521', bits: 528 }, // 521 bits, in whole bytes
};

/** The KeyAgreeRecipientInfo of a RecipientInfo, or null. */
export function keyAgreeInfo(ri: pkijs.RecipientInfo): pkijs.KeyAgreeRecipientInfo | null {
  return ri.variant === 2 && ri.value instanceof pkijs.KeyAgreeRecipientInfo ? ri.value : null;
}

/**
 * The recipient entry's identifier as a KeyTransRecipientInfo's would be:
 * an IssuerAndSerialNumber, or the subject key identifier's OCTET STRING.
 */
export function keyAgreeRid(encryptedKey: pkijs.RecipientEncryptedKey): pkijs.IssuerAndSerialNumber | asn1js.OctetString | null {
  const { variant, value } = encryptedKey.rid;
  if (variant === 1 && value instanceof pkijs.IssuerAndSerialNumber) return value;
  if (variant === 2 && value instanceof pkijs.RecipientKeyIdentifier) return value.subjectKeyIdentifier;
  return null;
}

/** The curve of an EC certificate's key, or undefined for any other key. */
export function certificateCurve(cert: pkijs.Certificate): string | undefined {
  const params = cert.subjectPublicKeyInfo.algorithm.algorithmParams as asn1js.ObjectIdentifier | undefined;
  return CURVES[params?.valueBlock?.toString() ?? '']?.name;
}

// The sender's one-time key as a SubjectPublicKeyInfo. Senders leave the curve out, as
// RFC 5753 allows: it's the recipient certificate's. A key that names another one can't
// agree with this certificate.
function originatorSpki(kari: pkijs.KeyAgreeRecipientInfo, curveOid: string): ArrayBuffer {
  if (kari.originator.variant !== 3) throw new UnsupportedAlgorithmError('static ECDH');
  const originator = kari.originator.value as pkijs.OriginatorPublicKey;
  const named = originator.algorithm.algorithmParams;
  if (named instanceof asn1js.ObjectIdentifier && named.valueBlock.toString() !== curveOid) {
    throw new Error('ECDH key on another curve than the certificate');
  }
  const algorithm = new pkijs.AlgorithmIdentifier({
    algorithmId: OID_EC_PUBLIC_KEY,
    algorithmParams: new asn1js.ObjectIdentifier({ value: curveOid }),
  });
  return new asn1js.Sequence({
    value: [algorithm.toSchema(), new asn1js.BitString({ valueHex: toArrayBuffer(originator.publicKey.valueBlock.valueHexView) })],
  }).toBER(false);
}

async function x963Kdf(hash: string, secret: Uint8Array, sharedInfo: Uint8Array, bytes: number): Promise<Uint8Array> {
  const blocks: Uint8Array[] = [];
  let have = 0;
  for (let counter = 1; have < bytes; counter++) {
    const counterBytes = new Uint8Array([counter >>> 24, (counter >>> 16) & 0xff, (counter >>> 8) & 0xff, counter & 0xff]);
    const block = new Uint8Array(await webCrypto().subtle.digest(hash, toArrayBuffer(concatBytes(secret, counterBytes, sharedInfo))));
    blocks.push(block);
    have += block.byteLength;
  }
  return concatBytes(...blocks).slice(0, bytes);
}

function sharedInfo(wrapOid: string, wrapBits: number, ukm: asn1js.OctetString | undefined, withNullParams: boolean): Uint8Array {
  const length = new DataView(new ArrayBuffer(4));
  length.setUint32(0, wrapBits);
  return new Uint8Array(new pkijs.ECCCMSSharedInfo({
    keyInfo: new pkijs.AlgorithmIdentifier({
      algorithmId: wrapOid,
      ...(withNullParams ? { algorithmParams: new asn1js.Null() } : {}),
    }),
    ...(ukm ? { entityUInfo: ukm } : {}),
    suppPubInfo: new asn1js.OctetString({ valueHex: length.buffer }),
  }).toSchema().toBER(false));
}

/** RFC 3394 key unwrap with WebCrypto's AES-KW; the content key's raw bytes. */
async function aesKeyUnwrap(kek: Uint8Array, wrapped: Uint8Array): Promise<Uint8Array> {
  const subtle = webCrypto().subtle;
  const key = await subtle.importKey('raw', toArrayBuffer(kek), { name: 'AES-KW' }, false, ['unwrapKey']);
  // HMAC takes a key of any length (AES-128/192/256, or 3DES's 24 bytes), so it carries the bytes out.
  const unwrapped = await subtle.unwrapKey('raw', toArrayBuffer(wrapped), key, { name: 'AES-KW' }, { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
  return new Uint8Array(await subtle.exportKey('raw', unwrapped));
}

async function unwrap(hash: string, secret: Uint8Array, info: Uint8Array, wrapBits: number, wrapped: Uint8Array): Promise<Uint8Array> {
  return aesKeyUnwrap(await x963Kdf(hash, secret, info, wrapBits / 8), wrapped);
}

/**
 * The content key of an ECDH recipient entry, with the recipient's PKCS#8
 * private key and parsed certificate.
 */
export async function unwrapKeyAgree(
  kari: pkijs.KeyAgreeRecipientInfo,
  encryptedKey: pkijs.RecipientEncryptedKey,
  pkcs8: Uint8Array,
  certificate: pkijs.Certificate,
): Promise<Uint8Array> {
  const { algorithmId, algorithmParams } = kari.keyEncryptionAlgorithm;
  const hash = KDF_HASHES[algorithmId];
  if (!hash) throw new UnsupportedAlgorithmError(`ECDH ${algorithmId}`);
  const wrapOid = new pkijs.AlgorithmIdentifier({ schema: algorithmParams }).algorithmId;
  const wrapBits = WRAP_BITS[wrapOid];
  if (!wrapBits) throw new UnsupportedAlgorithmError(`ECDH with key wrap ${wrapOid}`);
  const curveOid = (certificate.subjectPublicKeyInfo.algorithm.algorithmParams as asn1js.ObjectIdentifier | undefined)?.valueBlock?.toString() ?? '';
  const curve = CURVES[curveOid];
  if (!curve) throw new UnsupportedAlgorithmError(`ECDH on curve ${curveOid}`);

  const subtle = webCrypto().subtle;
  // Refuses a point off the curve.
  const peer = await subtle.importKey('spki', originatorSpki(kari, curveOid), { name: 'ECDH', namedCurve: curve.name }, false, []);
  const privateKey = await subtle.importKey('pkcs8', toArrayBuffer(pkcs8), { name: 'ECDH', namedCurve: curve.name }, false, ['deriveBits']);
  const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: peer } as EcdhKeyDeriveParams, privateKey, curve.bits));

  const wrapped = new Uint8Array(encryptedKey.encryptedKey.valueBlock.valueHexView);
  // RFC 5753 has no parameters here, and some senders write NULL.
  try {
    return await unwrap(hash, secret, sharedInfo(wrapOid, wrapBits, kari.ukm, false), wrapBits, wrapped);
  } catch {
    return unwrap(hash, secret, sharedInfo(wrapOid, wrapBits, kari.ukm, true), wrapBits, wrapped);
  } finally {
    secret.fill(0);
  }
}
