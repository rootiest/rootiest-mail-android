// S/MIME trusted issuers (#95, rootiest/rootiest-infra#342): a signer is
// verified when a path leads from its certificate to a trusted issuer, or the
// certificate itself is trusted, and name constraints on every CA above it
// hold. The cases port the webmail Encryption plugin's
// test/smime/name-constraint-checks.test.mjs and name-constraints.test.mjs.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pkijs from 'pkijs';

const secure = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  setItemAsync: vi.fn(async (k: string, v: string) => { secure.set(k, v); }),
  getItemAsync: vi.fn(async (k: string) => secure.get(k) ?? null),
  deleteItemAsync: vi.fn(async (k: string) => { secure.delete(k); }),
}));

import { useNodeCrypto } from './helpers';
import { P384, constraints, directoryName, makeCa, makeLeaf, pem, signedCms, subtree, type Made } from './smime-ca-helpers';
import { smimeVerifyOpaque } from '../smime/cms';
import { makeTrust } from '../smime/trust';
import { issuerCapabilities, parseCertificateDer, pemCertificates } from '../smime/certificate';
import { constrainedNames, namesWithin, readNameConstraints } from '../smime/name-constraints';
import { ROOTIEST_SMIME_ROOT_FINGERPRINT, ROOTIEST_SMIME_ROOT_PEM } from '../smime/builtin-issuers';
import {
  addTrustedIssuers, builtInIssuers, readIssuerFile, removeTrusted, smimeTrustInput, trustedList, trustSignerCertificate, IssuerRefusedError,
} from '../smime-trusted';
import { importCertificate } from '../keyring';
import { openSecureMessage, type SecureKeyAccess } from '../secure-message';
import { canTrustSigner, secureBannerRows } from '../banner-rows';
import { useSmimeTrustStore } from '../../../stores/smime-trust-store';
import { useCryptoKeysStore } from '../../../stores/crypto-keys-store';

const MESSAGE = new TextEncoder().encode('Content-Type: text/plain\r\n\r\nSee you at noon.\r\n');
const DAY = 86_400_000;
const ROOTIEST = ['rootiest.org', 'rootiest.fyi', 'rootiest.me', 'rootiest.dev', 'rootiest.com'];

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(() => {
  useSmimeTrustStore.setState({ trusted: [] });
  useCryptoKeysStore.setState({ keys: [] });
});

/** A root with critical name constraints. */
const constrainedRoot = (cn: string, spec: Parameters<typeof constraints>[0], options: Parameters<typeof makeCa>[1] = {}) =>
  makeCa(cn, { nameConstraints: constraints(spec), nameConstraintsCritical: true, ...options });

async function verify({ leaf, chain = [], from, anchors = [], pinned = [] }: { leaf: Made; chain?: Made[]; from: string; anchors?: Made[]; pinned?: string[] }) {
  const { status } = await smimeVerifyOpaque(await signedCms(MESSAGE, leaf, chain), from, { trust: makeTrust({ issuers: anchors.map((a) => a.der), pinned }) });
  return { verified: status.signerVerified, reasons: status.trustReasons };
}

describe('the Rootiest S/MIME Root', () => {
  it('ships as the built-in issuer with the published fingerprint', async () => {
    const der = pemCertificates(ROOTIEST_SMIME_ROOT_PEM);
    expect(der).toHaveLength(1);
    const digest = Buffer.from(await globalThis.crypto.subtle.digest('SHA-256', der[0].slice())).toString('hex');
    expect(digest).toBe('6b852e76232a07b4a9596be69d6ba1b44ce92f9d277071edb17b9a1f67c0f7bf');
    expect(ROOTIEST_SMIME_ROOT_FINGERPRINT.replace(/:/g, '')).toBe(digest);
    expect(builtInIssuers(true)).toEqual(der);
    expect(builtInIssuers(false)).toEqual([]);
  });

  it('is a CA whose constraints permit the Rootiest domains only, which the app checks', () => {
    const cert = parseCertificateDer(builtInIssuers(true)[0]);
    const caps = issuerCapabilities(cert);
    expect(caps).toMatchObject({ isCa: true, canIssue: true, constrained: true, uncheckable: false, pathLength: 1 });
    expect(caps.nameConstraints?.permitted[1].sort()).toEqual([...ROOTIEST].sort());
    expect(caps.nameConstraints?.excluded[1]).toEqual([]);
  });

  it('is trusted in the Rootiest build, listed and not removable', async () => {
    expect(smimeTrustInput({ builtIn: true }).issuers).toEqual(builtInIssuers(true));
    expect(smimeTrustInput({ builtIn: false }).issuers).toEqual([]);
    const [root] = await trustedList([], true);
    expect(root).toMatchObject({ kind: 'issuer', builtIn: true, subject: 'O=Rootiest, CN=Rootiest S/MIME Root', fingerprint: ROOTIEST_SMIME_ROOT_FINGERPRINT });
    expect(root.permitted.sort()).toEqual([...ROOTIEST].sort());
    removeTrusted(root);
    expect((await trustedList([], true))).toHaveLength(1);
  });

  it('vouches for nobody through a look-alike intermediate another key signed', async () => {
    // Same subject as the real root, but no real key: the signature on the intermediate does not verify.
    const fake = await makeCa('Rootiest S/MIME Root', { algorithm: P384 });
    fake.cert.subject.typesAndValues.splice(0, fake.cert.subject.typesAndValues.length, ...parseCertificateDer(builtInIssuers(true)[0]).subject.typesAndValues);
    const sub = await makeCa('Rootiest S/MIME Intermediate', { issuer: fake, nameConstraints: constraints({ permit: ROOTIEST }), algorithm: P384, pathLen: 0 });
    const leaf = await makeLeaf(sub, { emails: ['a@rootiest.org'] });
    const { status } = await smimeVerifyOpaque(await signedCms(MESSAGE, leaf, [sub]), 'a@rootiest.org', { trust: makeTrust(smimeTrustInput({ builtIn: true })) });
    expect(status).toMatchObject({ signatureValid: true, signerVerified: false, trustReasons: ['issuer'] });
  });
});

describe('a chain to a trusted root', () => {
  it('verifies a member certificate under an intermediate, as the Rootiest CA is built', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ROOTIEST }, { algorithm: P384, pathLen: 1 });
    const sub = await makeCa('Rootiest S/MIME Intermediate', {
      issuer: root, nameConstraints: constraints({ permit: ROOTIEST }), algorithm: P384, pathLen: 0,
    });
    for (const address of ['a@rootiest.org', 'b@rootiest.fyi', 'c@rootiest.me', 'd@rootiest.dev', 'e@rootiest.com']) {
      const leaf = await makeLeaf(sub, { emails: [address] });
      expect(await verify({ leaf, chain: [sub], from: address, anchors: [root] }), address).toEqual({ verified: true, reasons: [] });
    }
    const leaf = await makeLeaf(sub, { emails: ['a@rootiest.org'] });
    const { status } = await smimeVerifyOpaque(await signedCms(MESSAGE, leaf, [sub]), 'A@Rootiest.org', { trust: makeTrust({ issuers: [root.der] }) });
    expect(status).toMatchObject({ signatureValid: true, signerVerified: true, trustedVia: 'issuer', trustAnchor: 'CN=Rootiest S/MIME Root', signerEmailMatch: true });
  });

  it('does not verify without the intermediate in the message, or another From', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ROOTIEST });
    const sub = await makeCa('Rootiest S/MIME Intermediate', { issuer: root, nameConstraints: constraints({ permit: ROOTIEST }) });
    const leaf = await makeLeaf(sub, { emails: ['a@rootiest.org'] });
    expect(await verify({ leaf, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer'] });
    expect(await verify({ leaf, chain: [sub], from: 'b@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['from'] });
  });

  it('does not verify through an expired intermediate', async () => {
    const root = await makeCa('Mail Root');
    const sub = await makeCa('Old Sub-CA', { issuer: root, notBefore: new Date(Date.now() - 60 * DAY), notAfter: new Date(Date.now() - DAY) });
    const leaf = await makeLeaf(sub, { emails: ['ann@example.org'] });
    expect(await verify({ leaf, chain: [sub], from: 'ann@example.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer'] });
    // The same under a current intermediate verifies.
    const current = await makeCa('Old Sub-CA', { issuer: root, key: sub.key });
    expect(await verify({ leaf, chain: [sub, current], from: 'ann@example.org', anchors: [root] })).toEqual({ verified: true, reasons: [] });
  });

  it('does not verify past an intermediate without the CA flag, or beyond a path length', async () => {
    const root = await makeCa('Mail Root', { pathLen: 0 });
    const sub = await makeCa('Sub-CA', { issuer: root });
    const leaf = await makeLeaf(sub, { emails: ['ann@example.org'] });
    expect(await verify({ leaf, chain: [sub], from: 'ann@example.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer'] });
    const open = await makeCa('Open Root');
    const notCa = await makeCa('Not a CA', { issuer: open, ca: false });
    const below = await makeLeaf(notCa, { emails: ['ann@example.org'] });
    expect(await verify({ leaf: below, chain: [notCa], from: 'ann@example.org', anchors: [open] })).toEqual({ verified: false, reasons: ['issuer'] });
  });

  it('does not verify a certificate not meant for mail signing', async () => {
    const root = await makeCa('Mail Root');
    const leaf = await makeLeaf(root, { emails: ['ann@example.org'], eku: ['1.3.6.1.5.5.7.3.1'] });
    expect(await verify({ leaf, from: 'ann@example.org', anchors: [root] })).toEqual({ verified: false, reasons: ['usage'] });
  });
});

describe('a self-signed certificate', () => {
  it('is not verified unless trusted as a signer', async () => {
    const leaf = await makeLeaf(null, { emails: ['ann@example.org'] });
    expect(await verify({ leaf, from: 'ann@example.org' })).toEqual({ verified: false, reasons: ['self'] });
    const root = await makeCa('Mail Root');
    expect(await verify({ leaf, from: 'ann@example.org', anchors: [root] })).toEqual({ verified: false, reasons: ['self'] });

    const fp = Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', leaf.der.slice())), (b) => b.toString(16).padStart(2, '0')).join(':');
    const { status } = await smimeVerifyOpaque(await signedCms(MESSAGE, leaf), 'ann@example.org', { trust: makeTrust({ pinned: [fp.toUpperCase()] }) });
    expect(status).toMatchObject({ signerVerified: true, trustedVia: 'signer', trustReasons: [] });
    // Trusted as a signer, it still has to be the sender's.
    expect(await verify({ leaf, from: 'bob@example.org', pinned: [fp] })).toEqual({ verified: false, reasons: ['from'] });
  });

  it('is trusted once the member trusts it from the banner, or imported it by hand', async () => {
    const leaf = await makeLeaf(null, { emails: ['ann@example.org'] });
    const access = (): SecureKeyAccess => ({
      pgpDecryptionKeys: () => [], pgpOwnKeys: () => [], pgpPublicKeys: () => [], smimeKeys: () => [],
      smimeTrust: () => smimeTrustInput({ builtIn: false }),
    });
    const raw = opaqueMessage(await signedCms(MESSAGE, leaf), 'ann@example.org');

    const before = await openSecureMessage(raw, 'ann@example.org', access());
    expect(before?.status).toMatchObject({ signature: 'valid', signerVerified: false, trustReasons: ['self'], signerEmails: ['ann@example.org'] });
    expect(canTrustSigner(before!.status)).toBe(true);
    const t = (_k: string, fallback: string, vars?: Record<string, string | number>) => fallback.replace(/\{(\w+)\}/g, (_, n: string) => String(vars?.[n] ?? ''));
    expect(secureBannerRows(before!.status, t).map((r) => [r.key, r.tone, r.text])).toEqual([
      ['sig', 'warn', 'Signature matches, signer not verified'],
      ['trust', 'warn', 'The certificate is self-signed, not issued by a known authority.'],
    ]);

    await trustSignerCertificate(before!.status.signerCertificate!);
    const after = await openSecureMessage(raw, 'ann@example.org', access());
    expect(after?.status).toMatchObject({ signerVerified: true, trustedVia: 'signer' });
    expect(canTrustSigner(after!.status)).toBe(false);
    expect(secureBannerRows(after!.status, t).map((r) => [r.key, r.tone, r.text])).toEqual([
      ['sig', 'ok', 'Valid signature (S/MIME) from ann@example.org'],
      ['trust', 'ok', 'You trust this certificate'],
    ]);
    const [view] = await trustedList(undefined, false);
    expect(view).toMatchObject({ kind: 'signer', emails: ['ann@example.org'], builtIn: false });
    removeTrusted(view);
    expect((await openSecureMessage(raw, 'ann@example.org', access()))?.status.signerVerified).toBe(false);

    // A certificate imported by hand under Other people's keys counts as trusted, as in the webmail.
    await importCertificate(new TextEncoder().encode(pem(leaf.der)));
    expect((await openSecureMessage(raw, 'ann@example.org', access()))?.status).toMatchObject({ signerVerified: true, trustedVia: 'signer' });
  });
});

describe('trusted issuers the member adds', () => {
  it('verify mail signed under them, and stop when removed', async () => {
    const root = await makeCa('Corp Root');
    const leaf = await makeLeaf(root, { emails: ['ann@corp.example'] });
    const raw = opaqueMessage(await signedCms(MESSAGE, leaf), 'ann@corp.example');
    const access: SecureKeyAccess = {
      pgpDecryptionKeys: () => [], pgpOwnKeys: () => [], pgpPublicKeys: () => [], smimeKeys: () => [],
      smimeTrust: () => smimeTrustInput({ builtIn: false }),
    };
    expect((await openSecureMessage(raw, 'ann@corp.example', access))?.status).toMatchObject({ signerVerified: false, trustReasons: ['issuer'] });

    const other = await makeCa('Other Root');
    const candidates = await readIssuerFile(new TextEncoder().encode(pem(root.der) + pem(leaf.der) + pem(other.der)));
    expect(candidates.map((c) => c.view.subject)).toEqual(['CN=Corp Root', 'CN=Other Root']);
    addTrustedIssuers(candidates);
    const status = (await openSecureMessage(raw, 'ann@corp.example', access))!.status;
    expect(status).toMatchObject({ signerVerified: true, trustedVia: 'issuer', trustAnchor: 'CN=Corp Root' });
    const t = (_k: string, fallback: string, vars?: Record<string, string | number>) => fallback.replace(/\{(\w+)\}/g, (_, n: string) => String(vars?.[n] ?? ''));
    expect(secureBannerRows(status, t).map((r) => r.text)).toEqual(['Valid signature (S/MIME) from ann@corp.example', 'Issued under Corp Root, a trusted issuer']);

    const listed = await trustedList(undefined, false);
    expect(listed.map((v) => v.subject)).toEqual(['CN=Corp Root', 'CN=Other Root']);
    removeTrusted(listed[0]);
    expect((await openSecureMessage(raw, 'ann@corp.example', access))?.status.signerVerified).toBe(false);
  });

  it('are read from DER too, and show their name constraints', async () => {
    const root = await constrainedRoot('Corp Root', { permit: ['corp.example', ['dns', 'corp.example']], exclude: ['ceo@corp.example'] });
    const [candidate] = await readIssuerFile(root.der);
    expect(candidate.view).toMatchObject({ subject: 'CN=Corp Root', permitted: ['corp.example', 'DNS:corp.example'], excluded: ['ceo@corp.example'] });
  });

  it('refuse a certificate that is not a CA, one with constraints the app can\'t check, and a file without a certificate', async () => {
    const root = await makeCa('Corp Root');
    const leaf = await makeLeaf(root, { emails: ['ann@corp.example'] });
    await expect(readIssuerFile(new TextEncoder().encode(pem(leaf.der)))).rejects.toMatchObject({ reason: 'notCa' });
    const odd = await makeCa('Odd Root', { nameConstraints: new pkijs.NameConstraints({ permittedSubtrees: [subtree(directoryName('Corp'))] }) });
    await expect(readIssuerFile(new TextEncoder().encode(pem(odd.der)))).rejects.toMatchObject({ reason: 'nameConstraints' });
    await expect(readIssuerFile(new TextEncoder().encode('hello'))).rejects.toBeInstanceOf(IssuerRefusedError);
    await expect(readIssuerFile(new TextEncoder().encode('hello'))).rejects.toMatchObject({ reason: 'unreadable' });
  });
});

describe('a trusted issuer with name constraints', () => {
  it('vouches for an address it permits', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ROOTIEST }, { algorithm: P384 });
    const leaf = await makeLeaf(root, { emails: ['a@rootiest.org'] });
    expect(await verify({ leaf, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: true, reasons: [] });
  });

  it('does not vouch for an address outside them, through an intermediate or directly', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ROOTIEST }, { algorithm: P384 });
    const sub = await makeCa('Rootiest S/MIME Intermediate', { issuer: root, nameConstraints: constraints({ permit: ROOTIEST }), algorithm: P384, pathLen: 0 });
    const outside = await makeLeaf(sub, { emails: ['a@rootiest.net'] });
    expect(await verify({ leaf: outside, chain: [sub], from: 'a@rootiest.net', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    const direct = await makeLeaf(root, { emails: ['ceo@victim.example'] });
    expect(await verify({ leaf: direct, from: 'ceo@victim.example', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    // An intermediate without constraints of its own is still held to the root's.
    const plain = await makeCa('Plain Sub-CA', { issuer: root });
    const below = await makeLeaf(plain, { emails: ['ceo@victim.example'] });
    expect(await verify({ leaf: below, chain: [plain], from: 'ceo@victim.example', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
  });

  it('does not vouch when the subject names an address outside them', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ['rootiest.org'] });
    const leaf = await makeLeaf(root, { emails: ['a@rootiest.org'], subjectEmail: 'a@example.com' });
    expect(await verify({ leaf, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    const inside = await makeLeaf(root, { emails: ['a@rootiest.org'], subjectEmail: 'A@Rootiest.org' });
    expect(await verify({ leaf: inside, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: true, reasons: [] });
  });

  it('does not vouch for a certificate with one address outside them among others inside', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ROOTIEST });
    const leaf = await makeLeaf(root, { emails: ['a@rootiest.org', 'a@rootiest.dev', 'ceo@victim.example'] });
    expect(await verify({ leaf, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
  });

  it('does not vouch for an excluded address, inside the permitted ones or with none permitted', async () => {
    const root = await constrainedRoot('Corp Root', { permit: ['corp.example'], exclude: ['ceo@corp.example'] });
    const ann = await makeLeaf(root, { emails: ['ann@corp.example'] });
    expect((await verify({ leaf: ann, from: 'ann@corp.example', anchors: [root] })).verified).toBe(true);
    const ceo = await makeLeaf(root, { emails: ['CEO@corp.example'] });
    expect(await verify({ leaf: ceo, from: 'ceo@corp.example', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });

    const open = await constrainedRoot('Open Root', { exclude: ['.gov.example', 'gov.example'] });
    const anyone = await makeLeaf(open, { emails: ['bob@shop.example'] });
    expect((await verify({ leaf: anyone, from: 'bob@shop.example', anchors: [open] })).verified).toBe(true);
    for (const address of ['pm@gov.example', 'pm@office.gov.example']) {
      const gov = await makeLeaf(open, { emails: [address] });
      expect(await verify({ leaf: gov, from: address, anchors: [open] }), address).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    }
  });

  it('reads a host as that host only, and a leading dot as the hosts below it only', async () => {
    const host = await constrainedRoot('Host Root', { permit: ['corp.example'] });
    const below = await constrainedRoot('Domain Root', { permit: ['.corp.example'] });
    const mailbox = await constrainedRoot('Mailbox Root', { permit: ['ann@corp.example'] });
    const cases: Array<[Made, string, boolean]> = [
      [host, 'ann@corp.example', true], [host, 'ann@mail.corp.example', false], [host, 'ann@xcorp.example', false],
      [below, 'ann@mail.corp.example', true], [below, 'ann@corp.example', false], [below, 'ann@xcorp.example', false],
      [mailbox, 'ann@corp.example', true], [mailbox, 'Ann@Corp.Example', true], [mailbox, 'bob@corp.example', false],
    ];
    for (const [root, address, verified] of cases) {
      const leaf = await makeLeaf(root, { emails: [address] });
      const result = await verify({ leaf, from: address, anchors: [root] });
      expect(result.verified, `${root.cert.subject.typesAndValues[0].value.valueBlock.value} ${address}`).toBe(verified);
    }
  });

  it('checks dNSName alternative names against dNSName constraints only', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ['rootiest.org', ['dns', 'rootiest.org']] });
    const inside = await makeLeaf(root, { emails: ['a@rootiest.org'], dnsNames: ['mail.rootiest.org'] });
    expect((await verify({ leaf: inside, from: 'a@rootiest.org', anchors: [root] })).verified).toBe(true);
    const outside = await makeLeaf(root, { emails: ['a@rootiest.org'], dnsNames: ['rootiest.org.evil.example'] });
    expect(await verify({ leaf: outside, from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    const mailOnly = await constrainedRoot('Mail Root', { permit: ['rootiest.org'] });
    const any = await makeLeaf(mailOnly, { emails: ['a@rootiest.org'], dnsNames: ['www.example.com'] });
    expect((await verify({ leaf: any, from: 'a@rootiest.org', anchors: [mailOnly] })).verified).toBe(true);
  });

  it('checks the intermediates below it, except self-issued ones', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ['rootiest.org'] });
    const stray = await makeCa('Stray Sub-CA', { issuer: root, keyUsage: null, emails: ['ca@example.com'] });
    const leaf = await makeLeaf(stray, { emails: ['a@rootiest.org'] });
    expect(await verify({ leaf, chain: [stray], from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    // A self-issued certificate (a key rollover, say) is not checked: RFC 5280 6.1.3.
    const rollover = await makeCa('', { issuer: root, selfIssued: true, keyUsage: null, emails: ['ca@example.com'] });
    const signer = await makeLeaf(rollover, { emails: ['a@rootiest.org'] });
    expect(await verify({ leaf: signer, chain: [rollover], from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: true, reasons: [] });
  });

  it('still refuses constraints it can\'t check: other name forms, a minimum or a maximum, critical or not', async () => {
    const forms = [
      new pkijs.NameConstraints({ permittedSubtrees: [subtree('rootiest.org'), subtree(directoryName('Rootiest'))] }),
      new pkijs.NameConstraints({ permittedSubtrees: [subtree('rootiest.org')], excludedSubtrees: [subtree(new pkijs.GeneralName({ type: 6, value: 'https://example.com' }))] }),
      new pkijs.NameConstraints({ permittedSubtrees: [subtree('rootiest.org', { minimum: 1 })] }),
      new pkijs.NameConstraints({ permittedSubtrees: [subtree('rootiest.org', { maximum: 2 })] }),
    ];
    for (const [i, nameConstraints] of forms.entries()) {
      for (const critical of [true, false]) {
        const root = await makeCa('Odd Root', { nameConstraints, nameConstraintsCritical: critical });
        expect(issuerCapabilities(root.cert), `form ${i}`).toMatchObject({ isCa: true, canIssue: false, constrained: true, uncheckable: true, nameConstraints: null });
        const leaf = await makeLeaf(root, { emails: ['a@rootiest.org'] });
        expect(await verify({ leaf, from: 'a@rootiest.org', anchors: [root] }), `form ${i} critical ${critical}`).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
      }
    }
  });
});

describe('an intermediate with name constraints under a trusted root without them', () => {
  it('vouches inside its constraints only, critical or not', async () => {
    for (const critical of [true, false]) {
      const root = await makeCa('Public Mail Root');
      const sub = await makeCa('Corp Sub-CA', { issuer: root, nameConstraints: constraints({ permit: ['corp.example'] }), nameConstraintsCritical: critical });
      const ann = await makeLeaf(sub, { emails: ['ann@corp.example'] });
      expect(await verify({ leaf: ann, chain: [sub], from: 'ann@corp.example', anchors: [root] })).toEqual({ verified: true, reasons: [] });
      const ceo = await makeLeaf(sub, { emails: ['ceo@victim.example'] });
      expect(await verify({ leaf: ceo, chain: [sub], from: 'ceo@victim.example', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
    }
  });

  it('with constraints it can\'t check, does not vouch inside them either', async () => {
    const root = await makeCa('Public Mail Root');
    const sub = await makeCa('Corp Sub-CA', { issuer: root, nameConstraints: new pkijs.NameConstraints({ permittedSubtrees: [subtree(directoryName('Corp'))] }) });
    const leaf = await makeLeaf(sub, { emails: ['ann@corp.example'] });
    expect(await verify({ leaf, chain: [sub], from: 'ann@corp.example', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
  });
});

describe('the path search with name constraints', () => {
  // Two copies of the same intermediate (same subject, issuer and key), the
  // first naming an address outside the root's constraints. The middle CA led
  // nowhere with that address below it; with the second copy it isn't below.
  it('tries a CA again that led nowhere only for names the next path doesn\'t have', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ['rootiest.org'] });
    const middle = await makeCa('Middle CA', { issuer: root, keyUsage: null });
    const key = await globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair;
    const stray = await makeCa('Issuing CA', { issuer: middle, key, keyUsage: null, emails: ['ca@example.com'] });
    const clean = await makeCa('Issuing CA', { issuer: middle, key, keyUsage: null });
    const leaf = await makeLeaf(clean, { emails: ['a@rootiest.org'] });
    expect(await verify({ leaf, chain: [stray, clean, middle], from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: true, reasons: [] });
    expect(await verify({ leaf, chain: [stray, middle], from: 'a@rootiest.org', anchors: [root] })).toEqual({ verified: false, reasons: ['issuer', 'constraints'] });
  });
});

describe('name constraint rules', () => {
  const rules = (permit: string[] = [], exclude: string[] = [], dnsPermit: string[] = [], dnsExclude: string[] = []) => ({
    checkable: true, permitted: { 1: permit, 2: dnsPermit }, excluded: { 1: exclude, 2: dnsExclude },
  });

  it('match mailboxes, hosts and domains in lower case', () => {
    expect(namesWithin(rules(['rootiest.org']), new Set(['rfc822:a@rootiest.org']))).toBe(true);
    expect(namesWithin(rules(['rootiest.org']), new Set(['rfc822:a@sub.rootiest.org']))).toBe(false);
    expect(namesWithin(rules(['.rootiest.org']), new Set(['rfc822:a@sub.rootiest.org']))).toBe(true);
    expect(namesWithin(rules(['.rootiest.org']), new Set(['rfc822:a@rootiest.org']))).toBe(false);
    expect(namesWithin(rules(['a@rootiest.org']), new Set(['rfc822:a@rootiest.org']))).toBe(true);
    expect(namesWithin(rules(['a@rootiest.org']), new Set(['rfc822:b@rootiest.org']))).toBe(false);
    expect(namesWithin(rules(['rootiest.org']), new Set(['rfc822:no-at-sign']))).toBe(false);
    expect(namesWithin(rules([], ['rootiest.org']), new Set(['rfc822:a@example.com']))).toBe(true);
  });

  it('match a dNSName constraint to the name and the names below it', () => {
    const dns = rules([], [], ['rootiest.org']);
    expect(namesWithin(dns, new Set(['dns:rootiest.org']))).toBe(true);
    expect(namesWithin(dns, new Set(['dns:mail.rootiest.org']))).toBe(true);
    expect(namesWithin(dns, new Set(['dns:evilrootiest.org']))).toBe(false);
    expect(namesWithin(rules([], [], [], ['bad.rootiest.org']), new Set(['dns:x.bad.rootiest.org']))).toBe(false);
  });

  it('let no unreadable name through, and nothing past uncheckable constraints', () => {
    expect(namesWithin(rules([], ['example.com']), new Set(['unreadable']))).toBe(false);
    expect(namesWithin({ checkable: false, permitted: { 1: [], 2: [] }, excluded: { 1: [], 2: [] } }, new Set())).toBe(false);
    expect(namesWithin(null, new Set())).toBe(false);
  });

  it('read the names of a certificate and the constraints of a CA', async () => {
    const root = await constrainedRoot('Rootiest S/MIME Root', { permit: ['Rootiest.org', ['dns', 'Rootiest.org']], exclude: ['x@rootiest.org'] });
    expect(readNameConstraints(root.cert)).toEqual(rules(['rootiest.org'], ['x@rootiest.org'], ['rootiest.org']));
    expect(readNameConstraints((await makeCa('Plain')).cert)).toBeNull();
    const leaf = await makeLeaf(root, { emails: ['A@rootiest.org'], subjectEmail: 'b@Rootiest.org', dnsNames: ['Mail.rootiest.org'] });
    expect([...constrainedNames(leaf.cert)].sort()).toEqual(['dns:mail.rootiest.org', 'rfc822:a@rootiest.org', 'rfc822:b@rootiest.org']);
  });
});

/** A whole message as a mail server stores it: one application/pkcs7-mime part around the CMS. */
function opaqueMessage(cms: Uint8Array, from: string): Uint8Array {
  const b64 = Buffer.from(cms).toString('base64').match(/.{1,76}/g)!.join('\r\n');
  return new TextEncoder().encode(`From: <${from}>\r\nMIME-Version: 1.0\r\nContent-Type: application/pkcs7-mime; smime-type=signed-data; name=smime.p7m\r\n`
    + `Content-Transfer-Encoding: base64\r\n\r\n${b64}\r\n`);
}
