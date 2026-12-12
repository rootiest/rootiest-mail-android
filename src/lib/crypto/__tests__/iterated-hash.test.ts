// The fast iterated hash behind the .p12 integrity check matches
// @noble/hashes round for round, and the MAC key matches pkijs' own.
import { describe, expect, it } from 'vitest';
import * as nodeCrypto from 'node:crypto';
import * as pkijs from 'pkijs';
import { sha1 } from '@noble/hashes/sha1';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2';
import { iteratedHash, pkcs12MacKey, type Pkcs12Hash } from '../smime/iterated-hash';
import { resetSmimeEngine, smimeEngine } from '../smime/engine';

const NOBLE = { 'SHA-1': sha1, 'SHA-256': sha256, 'SHA-384': sha384, 'SHA-512': sha512 } as const;
const ALGS = Object.keys(NOBLE) as Pkcs12Hash[];
const bytes = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 7) & 0xff);

function slowly(alg: Pkcs12Hash, input: Uint8Array, count: number): Uint8Array {
  let a = input;
  for (let i = 0; i < count; i++) a = NOBLE[alg](a);
  return a;
}

describe('iteratedHash', () => {
  for (const alg of ALGS) {
    it(`matches ${alg} hashed again and again`, async () => {
      for (const count of [1, 2, 3, 64, 1000, 45_001]) {
        for (const len of [0, 1, 55, 64, 128, 200]) {
          expect(Buffer.from(await iteratedHash(alg, bytes(len, count), count)).toString('hex'))
            .toBe(Buffer.from(slowly(alg, bytes(len, count), count)).toString('hex'));
        }
      }
    });
  }
});

describe('the .p12 integrity check', () => {
  const base = new pkijs.CryptoEngine({ name: 'node', crypto: nodeCrypto.webcrypto as unknown as Crypto });
  const enc = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const passwords = [enc('fixture'), enc('pässwörd ✓'), enc(''), new Uint8Array([0xff, 0xfe, 0x41]).buffer];

  for (const alg of ALGS) {
    it(`accepts pkijs' own ${alg} MAC and refuses it with another password`, async () => {
      (globalThis as { crypto?: Crypto }).crypto ??= nodeCrypto.webcrypto as unknown as Crypto;
      resetSmimeEngine();
      const engine = smimeEngine();
      for (const password of passwords) {
        const params = { password, hashAlgorithm: alg, salt: bytes(16, 5).buffer as ArrayBuffer, iterationCount: 2048 };
        const content = bytes(300, 9).buffer as ArrayBuffer;
        const signature = await base.stampDataWithPassword({ ...params, contentToStamp: content });
        expect(await engine.verifyDataStampedWithPassword({ ...params, contentToVerify: content, signatureToVerify: signature })).toBe(true);
        expect(await engine.verifyDataStampedWithPassword({ ...params, password: enc('other'), contentToVerify: content, signatureToVerify: signature })).toBe(false);
      }
    });
  }

});
