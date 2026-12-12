// Iterated hashing for the PKCS#12 key derivation (RFC 7292 Appendix B).
// The integrity check of a .p12 hashes the same digest again and again,
// often hundreds of thousands of times. pkijs does it with one call to
// @noble/hashes per round, which allocates a hasher and two arrays each
// time; under Hermes (no JIT) a file made with 600,000 rounds then blocks
// the JS thread for a long time. After the first round the input is always
// one digest, a single padded block, so SHA-1 and SHA-256 run here as one
// compression per round over buffers that are reused, and the loop pauses
// now and then so the screen keeps drawing.
import { sha1 } from '@noble/hashes/sha1';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2';

export type Pkcs12Hash = 'SHA-1' | 'SHA-256' | 'SHA-384' | 'SHA-512';

const K256 = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function wordsOf(bytes: Uint8Array, out: Int32Array): void {
  for (let i = 0; i < out.length; i++) {
    const o = i * 4;
    out[i] = (bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3];
  }
}

function bytesOf(words: Int32Array, out: Uint8Array): void {
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const o = i * 4;
    out[o] = w >>> 24;
    out[o + 1] = (w >>> 16) & 0xff;
    out[o + 2] = (w >>> 8) & 0xff;
    out[o + 3] = w & 0xff;
  }
}

/** SHA-256 applied `rounds` more times to a 32-byte digest. */
function repeatSha256(digest: Uint8Array, rounds: number): Uint8Array {
  const h = new Int32Array(8);
  wordsOf(digest, h);
  const w = new Int32Array(64);
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < 8; i++) w[i] = h[i];
    w[8] = 0x80000000;
    for (let i = 9; i < 15; i++) w[i] = 0;
    w[15] = 256;
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = 0x6a09e667, b = 0xbb67ae85 | 0, c = 0x3c6ef372, d = 0xa54ff53a | 0;
    let e = 0x510e527f, f = 0x9b05688c | 0, g = 0x1f83d9ab, k = 0x5be0cd19;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (k + S1 + ch + K256[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (a + 0x6a09e667) | 0; h[1] = (b + 0xbb67ae85) | 0;
    h[2] = (c + 0x3c6ef372) | 0; h[3] = (d + 0xa54ff53a) | 0;
    h[4] = (e + 0x510e527f) | 0; h[5] = (f + 0x9b05688c) | 0;
    h[6] = (g + 0x1f83d9ab) | 0; h[7] = (k + 0x5be0cd19) | 0;
  }
  const out = new Uint8Array(32);
  bytesOf(h, out);
  return out;
}

/** SHA-1 applied `rounds` more times to a 20-byte digest. */
function repeatSha1(digest: Uint8Array, rounds: number): Uint8Array {
  const h = new Int32Array(5);
  wordsOf(digest, h);
  const w = new Int32Array(80);
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < 5; i++) w[i] = h[i];
    w[5] = 0x80000000;
    for (let i = 6; i < 15; i++) w[i] = 0;
    w[15] = 160;
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = 0x67452301, b = 0xefcdab89 | 0, c = 0x98badcfe | 0, d = 0x10325476, e = 0xc3d2e1f0 | 0;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc | 0; }
      else { f = b ^ c ^ d; k = 0xca62c1d6 | 0; }
      const t = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = t;
    }
    h[0] = (a + 0x67452301) | 0; h[1] = (b + 0xefcdab89) | 0;
    h[2] = (c + 0x98badcfe) | 0; h[3] = (d + 0x10325476) | 0;
    h[4] = (e + 0xc3d2e1f0) | 0;
  }
  const out = new Uint8Array(20);
  bytesOf(h, out);
  return out;
}

// Rounds between pauses: short enough that the screen keeps drawing while a
// file with many rounds is checked.
const CHUNK = 20_000;
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * hash(hash(...hash(input))), `count` times in all (count >= 1), pausing
 * for the event loop every CHUNK rounds.
 */
export async function iteratedHash(algorithm: Pkcs12Hash, input: Uint8Array, count: number): Promise<Uint8Array> {
  if (count < 1) return input.slice();
  if (algorithm === 'SHA-1' || algorithm === 'SHA-256') {
    const repeat = algorithm === 'SHA-1' ? repeatSha1 : repeatSha256;
    let digest = algorithm === 'SHA-1' ? sha1(input) : sha256(input);
    for (let left = count - 1; left > 0; left -= CHUNK) {
      digest = repeat(digest, Math.min(CHUNK, left));
      if (left > CHUNK) await pause();
    }
    return digest;
  }
  const md = algorithm === 'SHA-384' ? sha384 : sha512;
  let a = input;
  for (let i = 0; i < count; i++) {
    a = md(a);
    if (i % CHUNK === CHUNK - 1) await pause();
  }
  return a;
}

const SIZES: Record<Pkcs12Hash, { u: number; v: number }> = {
  'SHA-1': { u: 20, v: 64 },
  'SHA-256': { u: 32, v: 64 },
  'SHA-384': { u: 48, v: 128 },
  'SHA-512': { u: 64, v: 128 },
};

export function pkcs12HashOf(name: string): Pkcs12Hash {
  const upper = name.toUpperCase();
  if (upper === 'SHA-1' || upper === 'SHA-256' || upper === 'SHA-384' || upper === 'SHA-512') return upper;
  throw new Error('Unsupported hashing algorithm');
}

/**
 * The integrity (MAC) key of a .p12, RFC 7292 Appendix B with ID 3: the
 * same result as pkijs' makePKCS12B2Key, including its handling of a
 * password that isn't valid UTF-8.
 */
export async function pkcs12MacKey(algorithm: Pkcs12Hash, keyBits: number, password: ArrayBuffer, salt: ArrayBuffer, iterations: number): Promise<ArrayBuffer> {
  const { u, v } = SIZES[algorithm];
  const original = new Uint8Array(password);
  let decoded = new TextDecoder().decode(original);
  const reencoded = new TextEncoder().encode(decoded);
  if (reencoded.some((byte, i) => byte !== original[i])) {
    decoded = String.fromCharCode(...original);
  }
  const bmp = new Uint8Array(decoded.length * 2 + 2);
  const view = new DataView(bmp.buffer);
  for (let i = 0; i < decoded.length; i++) view.setUint16(i * 2, decoded.charCodeAt(i), false);
  const saltBytes = new Uint8Array(salt);
  const S = new Uint8Array(v * Math.ceil(saltBytes.length / v));
  for (let i = 0; i < S.length; i++) S[i] = saltBytes[i % saltBytes.length];
  const P = new Uint8Array(v * Math.ceil(bmp.length / v));
  for (let i = 0; i < P.length; i++) P[i] = bmp[i % bmp.length];
  let I = new Uint8Array(S.length + P.length);
  I.set(S);
  I.set(P, S.length);
  const keyBytes = keyBits >> 3;
  const c = Math.ceil(keyBytes / u);
  const result = new Uint8Array(c * u);
  for (let i = 0; i < c; i++) {
    const start = new Uint8Array(v + I.length);
    start.fill(3, 0, v);
    start.set(I, v);
    const A = await iteratedHash(algorithm, start, iterations);
    result.set(A, i * u);
    if (i + 1 < c) {
      const B = new Uint8Array(v);
      for (let j = 0; j < v; j++) B[j] = A[j % A.length];
      const next = new Uint8Array(I.length);
      for (let j = 0; j < I.length; j += v) {
        let x = 0x1ff;
        for (let l = v - 1; l >= 0; l--) {
          x >>= 8;
          x += B[l] + I[j + l];
          next[j + l] = x & 0xff;
        }
      }
      I = next;
    }
  }
  return result.slice(0, keyBytes).buffer;
}
