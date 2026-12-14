// A stand-in for rootiest-wks' member certificates (docs/api.md, "Member
// certificates"), answering the app's fetch to /api/v1/smime-cert. It keeps
// what the real service checks: a challenge is the member's, lasts until it
// is used and is used up by the first issue that names it; the signature
// over its message verifies with the key sent (raw r || s or DER, base64);
// only EC P-256 and P-384 keys; the chosen addresses are among `available`,
// one to twenty. Certificates come from a throwaway members CA under a
// throwaway root (smime-ca-helpers.ts); a managed member's key is made here
// and handed back under the managed phrase (PKCS #8, PBES2), as the service
// does. Nothing here is a real key.
import * as nodeCrypto from 'node:crypto';
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { constraints, makeCa, makeLeaf, P384, pem, type Made } from './smime-ca-helpers';

const DAY = 86_400_000;
const ROOTIEST = ['rootiest.org', 'rootiest.fyi', 'rootiest.me', 'rootiest.dev', 'rootiest.com'];
const CURVES: Record<string, { name: string; hash: string; size: number }> = {
  '1.2.840.10045.3.1.7': { name: 'P-256', hash: 'SHA-256', size: 32 },
  '1.3.132.0.34': { name: 'P-384', hash: 'SHA-384', size: 48 },
};

export interface HeldCert {
  der: Uint8Array;
  serial: string;
  issued: string;
  notAfter: string;
  addresses: string[];
  managed: boolean;
  encryptedKey?: string;
}

export interface FakeRelay {
  root: Made;
  ca: Made;
  /** Every address the member may certify, in identity order. */
  available: string[] | undefined;
  /** The member's key is managed. */
  managed: boolean;
  /** The managed phrase a managed key comes under. */
  phrase: string;
  /** How long a new certificate lasts. */
  lifetimeMs: number;
  /** Answer every action with this error (status, code), e.g. [503, 'not_configured']. */
  failWith: [number, string] | null;
  /** Refuse the next issue's challenge once, as after a restart (bad_challenge). */
  forgetNextChallenge: boolean;
  /** The encodings of the signatures that verified, in order. */
  encodings: Array<'raw' | 'der'>;
  /** The certificates issued, oldest first. */
  issued: HeldCert[];
  /** The bodies the app sent, in order. */
  requests: Array<Record<string, unknown>>;
  fetch: typeof fetch;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** DER ECDSA-Sig-Value to WebCrypto's r || s, each `size` bytes. */
function derToRaw(der: Uint8Array, size: number): Uint8Array | null {
  const parsed = asn1js.fromBER(der.slice().buffer);
  if (parsed.offset === -1 || !(parsed.result instanceof asn1js.Sequence)) return null;
  const [r, s] = parsed.result.valueBlock.value;
  if (!(r instanceof asn1js.Integer) || !(s instanceof asn1js.Integer)) return null;
  const out = new Uint8Array(size * 2);
  for (const [i, int] of [r, s].entries()) {
    let bytes = new Uint8Array(int.valueBlock.valueHexView);
    while (bytes.length > size && bytes[0] === 0) bytes = bytes.subarray(1);
    if (bytes.length > size) return null;
    out.set(bytes, i * size + (size - bytes.length));
  }
  return out;
}

const b64 = (s: string) => new Uint8Array(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));

export async function makeFakeRelay(opts: { available?: string[]; managed?: boolean; lifetimeMs?: number } = {}): Promise<FakeRelay> {
  const root = await makeCa('Test Rootiest S/MIME Root', { algorithm: P384, nameConstraints: constraints({ permit: ROOTIEST }) });
  const ca = await makeCa('Test Rootiest S/MIME Members CA', { issuer: root, algorithm: P384, keyUsage: ['digitalSignature', 'keyCertSign', 'cRLSign'] });
  const challenges = new Set<string>();

  const relay: FakeRelay = {
    root,
    ca,
    available: opts.available ?? ['sam@rootiest.org', 'sam@rootiest.fyi'],
    managed: opts.managed ?? false,
    phrase: 'abandon ability able about above absent absorb abstract absurd abuse access accident',
    lifetimeMs: opts.lifetimeMs ?? 365 * DAY,
    failWith: null,
    forgetNextChallenge: false,
    encodings: [],
    issued: [],
    requests: [],
    fetch: (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      relay.requests.push(body);
      if (relay.failWith) return json(relay.failWith[0], { error: relay.failWith[1] });
      switch (body.action) {
        case 'challenge': {
          const nonce = Buffer.from(nodeCrypto.randomBytes(32)).toString('base64url');
          challenges.add(nonce);
          return json(200, { nonce, message: `rootiest-wks smime-cert v1:${nonce}`, expires: new Date(Date.now() + 300_000).toISOString() });
        }
        case 'issue': return issue(body);
        case 'get': return json(200, {
          certificates: valid().map((c) => ({
            certificate: pem(c.der), serial: c.serial, issued: c.issued, notAfter: c.notAfter, addresses: c.addresses, managed: c.managed,
            ...(c.encryptedKey ? { encryptedKey: c.encryptedKey } : {}),
          })),
          // Expired ones only with a key the service holds (rootiest-wks docs/api.md).
          expired: relay.issued.filter((c) => !valid().includes(c) && c.encryptedKey).reverse().map((c) => ({
            certificate: pem(c.der), serial: c.serial, issued: c.issued, notAfter: c.notAfter, addresses: c.addresses, managed: c.managed,
            encryptedKey: c.encryptedKey,
          })),
          chain: [pem(ca.der), pem(root.der)],
          managed: relay.managed,
          ...(relay.available ? { available: relay.available } : {}),
        });
        case 'publish': {
          const newest = valid()[0];
          if (!newest) return json(404, { error: 'none' });
          return json(200, { serial: newest.serial, smimea: Object.fromEntries(newest.addresses.map((a) => [a, 'updated'])) });
        }
        default: return json(400, { error: 'bad_action' });
      }
    }) as unknown as typeof fetch,
  };

  const valid = () => relay.issued.filter((c) => Date.parse(c.notAfter) > Date.now()).slice().reverse();

  async function issue(body: Record<string, unknown>): Promise<Response> {
    // The addresses: checked before the challenge, which a malformed choice doesn't use up.
    let addresses = relay.available ?? [];
    if ('addresses' in body) {
      if (!Array.isArray(body.addresses) || body.addresses.some((a) => typeof a !== 'string')) return json(400, { error: 'bad_json' });
      const chosen = [...new Set((body.addresses as string[]).map((a) => a.toLowerCase()))];
      if (!chosen.length) return json(400, { error: 'no_addresses_chosen' });
      if (chosen.length > 20) return json(422, { error: 'too_many_addresses' });
      const bad = chosen.filter((a) => !(relay.available ?? []).includes(a));
      if (bad.length) return json(422, { error: 'bad_address', addresses: bad });
      addresses = chosen;
    }
    if (!addresses.length) return json(422, { error: 'no_addresses' });
    addresses = addresses.slice(0, 20);

    let publicKey: CryptoKey;
    let encryptedKey: string | undefined;
    if (typeof body.publicKey === 'string') {
      if (typeof body.nonce !== 'string') return json(400, { error: 'no_challenge' });
      const spki = b64(body.publicKey);
      const info = new pkijs.PublicKeyInfo({ schema: asn1js.fromBER(spki.slice().buffer).result });
      const curve = CURVES[(info.algorithm.algorithmParams as asn1js.ObjectIdentifier | undefined)?.valueBlock?.toString() ?? ''];
      if (info.algorithm.algorithmId !== '1.2.840.10045.2.1' || !curve) return json(422, { error: 'key_type' });
      const known = challenges.delete(body.nonce);
      if (!known || relay.forgetNextChallenge) {
        relay.forgetNextChallenge = false;
        return json(403, { error: 'bad_challenge' });
      }
      const verifyKey = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve.name }, false, ['verify']);
      const signature = typeof body.signature === 'string' ? b64(body.signature) : new Uint8Array();
      const encoding = signature.length === curve.size * 2 ? 'raw' : 'der';
      const raw = encoding === 'raw' ? signature : derToRaw(signature, curve.size);
      const message = new TextEncoder().encode(`rootiest-wks smime-cert v1:${body.nonce}`);
      if (!raw || !(await crypto.subtle.verify({ name: 'ECDSA', hash: curve.hash }, verifyKey, raw.slice(), message))) {
        return json(403, { error: 'bad_signature' });
      }
      relay.encodings.push(encoding);
      publicKey = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve.name }, true, ['verify']);
    } else {
      if (!relay.managed) return json(400, { error: 'no_public_key' });
      const pair = await crypto.subtle.generateKey(P384, true, ['sign', 'verify']) as CryptoKeyPair;
      const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
      // PBES2: PBKDF2-HMAC-SHA256 and AES-256-CBC, as the service writes it.
      encryptedKey = nodeCrypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })
        .export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: relay.phrase }) as string;
      publicKey = pair.publicKey;
    }

    const now = Date.now();
    const notAfter = new Date(now + relay.lifetimeMs);
    const leaf = await makeLeaf(relay.ca, {
      cn: addresses[0], subjectEmail: addresses[0], emails: addresses, publicKey, notBefore: new Date(now - 300_000), notAfter,
    });
    const serial = Buffer.from(leaf.cert.serialNumber.valueBlock.valueHexView).toString('hex');
    const before = new Set(relay.issued.flatMap((c) => c.addresses));
    const smimea: Record<string, string> = Object.fromEntries(addresses.map((a) => [a, before.has(a) ? 'updated' : 'created']));
    for (const gone of before) if (!addresses.includes(gone)) smimea[gone] = 'removed';
    const held: HeldCert = {
      der: leaf.der, serial, issued: new Date(now).toISOString(), notAfter: leaf.cert.notAfter.value.toISOString(), addresses, managed: !!encryptedKey,
      ...(encryptedKey ? { encryptedKey } : {}),
    };
    relay.issued.push(held);
    return json(200, {
      certificate: pem(leaf.der), chain: [pem(ca.der), pem(root.der)], serial,
      notBefore: leaf.cert.notBefore.value.toISOString(), notAfter: held.notAfter, addresses, managed: held.managed, smimea,
    });
  }

  return relay;
}
