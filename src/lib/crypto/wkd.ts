// Recipient PGP key lookup in a Web Key Directory (WKD,
// draft-koch-openpgp-webkey-service): the address's own domain publishes the
// key at a well-known HTTPS URL, so the domain vouches for it. Proton
// publishes WKD for its addresses, and many other providers and domains do too.
// keys.openpgp.org (keyserver.ts) only has keys their owners uploaded there.

import { keysForAddress } from './pgp';

/** z-base-32 (RFC 6189), the encoding WKD uses for the local-part hash. */
const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

export function zbase32(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ZBASE32[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ZBASE32[(buffer << (5 - bits)) & 31];
  return out;
}

/** SHA-1 in plain JS: WKD needs it for a 20-byte hash, and the native WebCrypto may not offer it. */
export function sha1(data: Uint8Array): Uint8Array {
  const ml = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(ml / 0x100000000));
  view.setUint32(padded.length - 4, ml >>> 0);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (x << 1) | (x >>> 31);
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999]
        : i < 40 ? [b ^ c ^ d, 0x6ed9eba1]
          : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
            : [b ^ c ^ d, 0xca62c1d6];
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = temp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => ov.setUint32(i * 4, h));
  return out;
}

/** The WKD hash of an address's local part: z-base-32 of the SHA-1 of the lower-cased local part. */
export function wkdHash(localPart: string): string {
  return zbase32(sha1(new TextEncoder().encode(localPart.toLowerCase())));
}

/** The advanced and direct WKD URLs for an address, in the order to try them; null when it isn't an address. */
export function wkdUrls(email: string): { advanced: string; direct: string } | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(domain) || !domain.includes('.')) return null;
  const hash = wkdHash(local);
  const l = encodeURIComponent(local);
  return {
    advanced: `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`,
    direct: `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`,
  };
}

export interface WkdOptions {
  fetchImpl?: typeof fetch;
  /** Per request. A domain without WKD often just doesn't answer on openpgpkey.<domain>. */
  timeoutMs?: number;
}

async function fetchKeyBytes(url: string, opts: WkdOptions): Promise<Uint8Array | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { signal: controller.signal, headers: { Accept: 'application/octet-stream' } });
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.length ? bytes : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The key(s) the address's domain publishes for it, armored, each cut down to
 * that address's user ID and only if it can still encrypt. [] when the
 * domain publishes none (or can't be reached): the advanced URL is tried
 * first, then the direct one, as the draft says.
 */
export async function lookupWkd(email: string, opts: WkdOptions = {}): Promise<string[]> {
  const address = email.trim().toLowerCase();
  const urls = wkdUrls(address);
  if (!urls) return [];
  for (const url of [urls.advanced, urls.direct]) {
    const bytes = await fetchKeyBytes(url, opts);
    if (!bytes) continue;
    const keys = await keysForAddress(bytes, address).catch(() => [] as string[]);
    if (keys.length) return keys;
  }
  return [];
}
