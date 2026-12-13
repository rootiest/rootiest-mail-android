// Whose S/MIME signature counts as verified. Port of the webmail Encryption
// plugin's src/smime/trust.js, name constraint checks included.
//
// The app trusts issuers (the Rootiest S/MIME Root in the Rootiest build, as
// the webmail gets it from its admin setting, and the certificates the
// member adds under Settings > Encryption > Trusted issuers) and single
// signer certificates kept by fingerprint (ones the member trusted from a
// signed message, and certificates they imported by hand).
//
// A signer is verified when the signature is intact and the certificate in
// its dates (cms.ts checks both), and all of this holds:
//  - a path leads from the signer certificate to a trusted issuer, each link
//    with a valid signature, in its dates, a CA flag and certificate signing
//    allowed, or the certificate itself is a trusted signer certificate;
//  - every CA on that path with name constraints, the trusted issuer
//    included, has them in forms the app checks (rfc822Name and dNSName
//    subtrees, permitted or excluded, minimum 0 and no maximum:
//    name-constraints.ts), and every certificate below it (the signer's, and
//    intermediates that are not self-issued) keeps to them. A CA with any
//    other form of name constraint can't vouch;
//  - key usage allows signing and extended key usage allows mail, where
//    present;
//  - the mail signature is not made with SHA-1 or MD5 (nor is any
//    certificate below the trusted issuer);
//  - the mail's From address is one of the addresses the certificate names;
//  - no key on the path (the signer's included) is shorter than RSA 2048
//    bits or an elliptic curve of 256 bits.
// Revocation is not checked: nothing here goes to the network.

import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';
import { classifyCapabilities, issuerCapabilities, parseCertificateDer } from './certificate';
import { smimeEngine } from './engine';
import { constrainedNames, namesWithin } from './name-constraints';

// Digest algorithms: MD2, MD4, MD5, SHA-1.
const WEAK_DIGESTS = new Set(['1.2.840.113549.2.2', '1.2.840.113549.2.4', '1.2.840.113549.2.5', '1.3.14.3.2.26']);
// Signature algorithms with one of those built in: md2/md4/md5/sha1WithRSAEncryption,
// ecdsa-with-SHA1, dsa-with-sha1.
const WEAK_SIGNATURES = new Set([
  '1.2.840.113549.1.1.2', '1.2.840.113549.1.1.3', '1.2.840.113549.1.1.4', '1.2.840.113549.1.1.5',
  '1.2.840.10045.4.1', '1.2.840.10040.4.3', '1.3.14.3.2.29',
]);
const RSA_PSS = '1.2.840.113549.1.1.10';

/**
 * Whether a signature algorithm hashes with SHA-1 or MD5: one of the fixed
 * ones, or RSA-PSS whose hash or mask generation hash is (RFC 4055 makes
 * both SHA-1 when left out).
 */
export function weakSignatureAlgorithm(algorithm: pkijs.AlgorithmIdentifier | undefined): boolean {
  if (!algorithm) return false;
  if (WEAK_SIGNATURES.has(algorithm.algorithmId)) return true;
  if (algorithm.algorithmId !== RSA_PSS) return false;
  try {
    const params = algorithm.algorithmParams instanceof asn1js.Sequence
      ? new pkijs.RSASSAPSSParams({ schema: algorithm.algorithmParams })
      : new pkijs.RSASSAPSSParams();
    const mgfHash = new pkijs.AlgorithmIdentifier({ schema: params.maskGenAlgorithm.algorithmParams });
    return WEAK_DIGESTS.has(params.hashAlgorithm.algorithmId) || WEAK_DIGESTS.has(mgfHash.algorithmId);
  } catch {
    return true;
  }
}

// Elliptic curves by their size in bits: NIST P-192, P-224, P-256, P-384, P-521, secp256k1,
// brainpoolP160r1 to P512r1.
const CURVE_BITS: Record<string, number> = {
  '1.2.840.10045.3.1.1': 192, '1.3.132.0.33': 224, '1.2.840.10045.3.1.7': 256, '1.3.132.0.34': 384, '1.3.132.0.35': 521,
  '1.3.132.0.10': 256, '1.3.36.3.3.2.8.1.1.1': 160, '1.3.36.3.3.2.8.1.1.3': 192, '1.3.36.3.3.2.8.1.1.5': 224,
  '1.3.36.3.3.2.8.1.1.7': 256, '1.3.36.3.3.2.8.1.1.9': 320, '1.3.36.3.3.2.8.1.1.11': 384, '1.3.36.3.3.2.8.1.1.13': 512,
};
const MIN_RSA_BITS = 2048;
const MIN_CURVE_BITS = 256;

/**
 * Whether the certificate's key is too short: RSA under 2048 bits, an
 * elliptic curve under 256 bits, or a curve or algorithm not known here
 * (Ed25519 and Ed448 are fine).
 */
export function weakKey(cert: pkijs.Certificate): boolean {
  const spki = cert.subjectPublicKeyInfo;
  const algorithm = spki.algorithm.algorithmId;
  if (algorithm === '1.2.840.113549.1.1.1' || algorithm === RSA_PSS) {
    try {
      const rsa = asn1js.fromBER(spki.subjectPublicKey.valueBlock.valueHexView).result as asn1js.Sequence;
      let modulus = new Uint8Array((rsa.valueBlock.value[0] as asn1js.Integer).valueBlock.valueHexView);
      let start = 0;
      while (start < modulus.length - 1 && modulus[start] === 0) start++;
      modulus = modulus.subarray(start);
      const bits = (modulus.length - 1) * 8 + (32 - Math.clz32(modulus[0]));
      return bits < MIN_RSA_BITS;
    } catch {
      return true;
    }
  }
  if (algorithm === '1.2.840.10045.2.1') {
    const params = spki.algorithm.algorithmParams;
    const curve = params instanceof asn1js.ObjectIdentifier ? params.valueBlock.toString() : '';
    return !((CURVE_BITS[curve] ?? 0) >= MIN_CURVE_BITS);
  }
  return !(algorithm === '1.3.101.112' || algorithm === '1.3.101.113');
}

// Extensions a path may mark critical: the ones read here, the policy ones
// (no policy is required, so they restrict nothing), and name constraints
// (checked in pathToAnchor; a CA whose constraints can't be checked,
// critical or not, can't issue: issuerCapabilities).
const KNOWN_CRITICAL = new Set([
  '2.5.29.14', '2.5.29.15', '2.5.29.17', '2.5.29.18', '2.5.29.19', '2.5.29.30', '2.5.29.32', '2.5.29.35',
  '2.5.29.36', '2.5.29.37', '2.5.29.54',
]);
// Bounds on the path search. A message can carry many certificates, made so
// that each verifies as the issuer of the others; the search checks a
// signature once for a group of certificates with the same subject, issuer
// name and key, remembers which certificates led nowhere, and stops at these.
// Reaching one reads "not verified" with the reason.
export const MAX_PATH = 8; // certificates in a path, the signer's and the trusted issuer's included
export const MAX_CHECKS = 64; // signature checks for one certificate's path
export const MAX_POOL = 32; // certificates of a message the search looks at (the first ones)

/** Why a signer is not verified, as the banner words it. */
export const REASONS = ['issuer', 'self', 'constraints', 'limit', 'usage', 'digest', 'weakKey', 'from'] as const;
export type TrustReason = typeof REASONS[number];

export interface SmimeTrust {
  anchors: pkijs.Certificate[];
  /** SHA-256 fingerprints (computeFingerprint), lower case. */
  pinned: Set<string>;
}

/** What a verification trusts, as stored: issuer certificate DERs and pinned fingerprints. */
export interface SmimeTrustInput {
  issuers?: Uint8Array[];
  pinned?: string[];
}

/** The trust a verification works with. */
export function makeTrust({ issuers = [], pinned = [] }: SmimeTrustInput = {}): SmimeTrust {
  const anchors: pkijs.Certificate[] = [];
  for (const der of issuers) {
    try {
      anchors.push(parseCertificateDer(der));
    } catch {
      // not a certificate: skipped
    }
  }
  return { anchors, pinned: new Set(pinned.map((fp) => String(fp).toLowerCase())) };
}

const sameCert = (a: pkijs.Certificate, b: pkijs.Certificate): boolean => {
  const x = new Uint8Array(a.tbsView);
  const y = new Uint8Array(b.tbsView);
  if (x.length !== y.length || x.length === 0) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
};

const withinDates = (cert: pkijs.Certificate, now: Date) => !(cert.notBefore.value > now) && !(cert.notAfter.value < now);

const unknownCritical = (cert: pkijs.Certificate) => (cert.extensions ?? []).some((e) => e.critical && !KNOWN_CRITICAL.has(e.extnID));

const selfIssued = (cert: pkijs.Certificate) => cert.subject.isEqual(cert.issuer);

const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

// Certificates with the same subject, issuer name and key: as an issuer they
// verify the same signatures, so one signature check serves the whole group.
const linkKey = (cert: pkijs.Certificate) => [
  hex(cert.subject.toSchema().toBER(false)),
  hex(cert.issuer.toSchema().toBER(false)),
  hex(cert.subjectPublicKeyInfo.toSchema().toBER(false)),
].join('|');

type Group = pkijs.Certificate[];

// The certificates grouped by subject, issuer name and key, each group in the
// order given, repeats of the same certificate dropped. The members of a group
// can still differ in who signed them, their dates and their extensions, so
// each member is tried as a link of its own.
function groupLinks(certs: pkijs.Certificate[]): Group[] {
  const groups = new Map<string, Group>();
  for (const cert of certs) {
    const key = linkKey(cert);
    if (!groups.has(key)) groups.set(key, []);
    const members = groups.get(key)!;
    if (!members.some((m) => sameCert(m, cert))) members.push(cert);
  }
  return [...groups.values()];
}

interface DeadEnd {
  below: number;
  depth: number;
  names: Set<string>;
}

interface Search {
  anchors: Group[];
  pool: Group[];
  now: Date;
  checks: number;
  signatures: Map<pkijs.Certificate, Map<Group, boolean>>;
  exhausted: boolean;
  cuts: number;
  deadEnds: Map<pkijs.Certificate, DeadEnd[]>;
  problems: Set<TrustReason>;
  names: Map<pkijs.Certificate, Set<string>>;
}

// A member that led nowhere at some pathLen count and path length leads
// nowhere at any larger ones either (fewer options), nor with more names below
// it for name constraints to check, so it isn't tried there again. When
// MAX_PATH played no part in its failure, the path length doesn't matter.
function deadEnd(search: Search, cert: pkijs.Certificate, below: number, depth: number, names: Set<string>): boolean {
  return (search.deadEnds.get(cert) ?? []).some((d) => d.below <= below && d.depth <= depth
    && [...d.names].every((n) => names.has(n)));
}

function namesOf(search: Search, cert: pkijs.Certificate): Set<string> {
  if (!search.names.has(cert)) search.names.set(cert, constrainedNames(cert));
  return search.names.get(cert)!;
}

// Whether `cert` is signed by the key of `group`, checked at most once per
// verification. Undefined when the checks are used up.
async function signedBy(search: Search, cert: pkijs.Certificate, group: Group): Promise<boolean | undefined> {
  if (!search.signatures.has(cert)) search.signatures.set(cert, new Map());
  const known = search.signatures.get(cert)!;
  if (known.has(group)) return known.get(group);
  if (search.checks >= MAX_CHECKS) return undefined;
  search.checks++;
  let signed = false;
  try {
    signed = await cert.verify(group[0], smimeEngine());
  } catch {
    signed = false;
  }
  known.set(group, signed);
  return signed;
}

/**
 * The trusted issuer a path from `cert` ends at, or null. `path` is the path
 * so far, from the signer to `cert`. `below` counts the certificates under
 * `cert` that use up a pathLenConstraint (not self-issued ones, RFC 5280
 * 6.1.4). `names` are the names in `path` that name constraints of `cert`'s
 * issuers apply to: the signer's, and those of the certificates in it that
 * are not self-issued (RFC 5280 6.1.3).
 */
async function pathToAnchor(cert: pkijs.Certificate, path: pkijs.Certificate[], below: number, names: Set<string>, search: Search): Promise<pkijs.Certificate | null> {
  if (path.length >= MAX_PATH) {
    search.problems.add('limit');
    search.cuts++;
    return null;
  }
  const candidates: Array<[Group, boolean]> = [...search.anchors.map((g): [Group, boolean] => [g, true]), ...search.pool.map((g): [Group, boolean] => [g, false])];
  for (const [group, isAnchor] of candidates) {
    if (!cert.issuer.isEqual(group[0].subject)) continue;
    for (const issuer of group) {
      if (path.some((p) => sameCert(p, issuer))) continue;
      const next = below + (selfIssued(issuer) ? 0 : 1);
      // The names below the issuer's issuers, the issuer's own added unless self-issued.
      const nextNames = selfIssued(issuer) ? names : new Set([...names, ...namesOf(search, issuer)]);
      if (!isAnchor && deadEnd(search, issuer, next, path.length + 1, nextNames)) continue;
      // A CA whose name constraints the certificates below it break, or that
      // can't be checked, is checked like the others, so the banner can say
      // it was the one in the way, and then not used.
      const { isCa, pathLength, constrained, nameConstraints } = issuerCapabilities(issuer);
      if (!isCa || !withinDates(issuer, search.now) || unknownCritical(issuer)) continue;
      if (pathLength !== undefined && below > pathLength) continue;
      const signed = await signedBy(search, cert, group);
      if (signed === undefined) {
        search.problems.add('limit');
        search.exhausted = true;
        return null;
      }
      if (!signed) break;
      if (constrained && !namesWithin(nameConstraints, names)) {
        search.problems.add('constraints');
        continue;
      }
      if (weakSignatureAlgorithm(cert.signatureAlgorithm)) {
        search.problems.add('digest');
        break;
      }
      if (weakKey(issuer)) {
        search.problems.add('weakKey');
        break;
      }
      if (isAnchor) return issuer;
      const cutsBefore = search.cuts;
      const found = await pathToAnchor(issuer, [...path, issuer], next, nextNames, search);
      if (found) return found;
      if (search.exhausted) return null;
      if (!search.deadEnds.has(issuer)) search.deadEnds.set(issuer, []);
      search.deadEnds.get(issuer)!.push({ below: next, depth: search.cuts > cutsBefore ? path.length + 1 : 0, names: nextNames });
    }
  }
  return null;
}

export interface Vouched {
  via?: 'issuer' | 'signer';
  anchor?: pkijs.Certificate;
  reasons: TrustReason[];
}

/**
 * Who vouches for `cert`: { via: 'signer' } when its fingerprint is a trusted
 * signer certificate, { via: 'issuer', anchor } when a path from it leads to
 * a trusted issuer (`pool`: other certificates that may be intermediates),
 * else { reasons } with 'self' or 'issuer', and 'constraints', 'limit',
 * 'digest' or 'weakKey' for what stopped a path. Of `pool` only the first
 * MAX_POOL certificates are used.
 */
export async function vouchedFor(
  cert: pkijs.Certificate,
  { fingerprint, pool = [], trust, now = new Date() }: { fingerprint: string; pool?: unknown[]; trust?: SmimeTrust; now?: Date },
): Promise<Vouched> {
  if (trust && trust.pinned.has(String(fingerprint).toLowerCase())) return { via: 'signer', reasons: [] };
  const others: pkijs.Certificate[] = [];
  for (const c of pool) {
    if (c instanceof pkijs.Certificate && c.tbsView && !sameCert(c, cert) && !others.some((o) => sameCert(o, c))) others.push(c);
  }
  const search: Search = {
    anchors: groupLinks(trust ? trust.anchors : []),
    pool: groupLinks(others.slice(0, MAX_POOL)),
    now,
    checks: 0,
    signatures: new Map(),
    exhausted: false,
    cuts: 0,
    deadEnds: new Map(),
    problems: new Set(),
    names: new Map(),
  };
  // The signer's names are checked even if it is self-issued (RFC 5280 6.1.3).
  const anchor = search.anchors.length && !unknownCritical(cert)
    ? await pathToAnchor(cert, [cert], 0, namesOf(search, cert), search) : null;
  if (anchor) return { via: 'issuer', anchor, reasons: [] };
  if (others.length > MAX_POOL) search.problems.add('limit');
  return { reasons: [selfIssued(cert) ? 'self' : 'issuer', ...search.problems] };
}

export interface SignerVerdict {
  verified: boolean;
  via?: 'issuer' | 'signer';
  /** The trusted issuer's certificate, for the banner. */
  anchor?: pkijs.Certificate;
  reasons: TrustReason[];
}

/**
 * Whether the signer of `signedData` (signer 0, whose certificate is
 * `signerCert`) is verified. `fingerprint` is the signer certificate's,
 * `addresses` all addresses it names (lower case).
 */
export async function evaluateSigner({ signedData, signerCert, fingerprint, addresses, fromEmail, trust, now = new Date() }: {
  signedData: pkijs.SignedData;
  signerCert: pkijs.Certificate;
  fingerprint: string;
  addresses: string[];
  fromEmail?: string;
  trust?: SmimeTrust;
  now?: Date;
}): Promise<SignerVerdict> {
  const vouched = await vouchedFor(signerCert, { fingerprint, pool: signedData.certificates ?? [], trust, now });
  const reasons = new Set<TrustReason>(vouched.reasons);
  const { via, anchor } = vouched;

  if (!classifyCapabilities(signerCert).canSign) reasons.add('usage');
  if (weakKey(signerCert)) reasons.add('weakKey');

  const signerInfo = signedData.signerInfos?.[0];
  if (WEAK_DIGESTS.has(signerInfo?.digestAlgorithm?.algorithmId)
    || weakSignatureAlgorithm(signerInfo?.signatureAlgorithm)) reasons.add('digest');

  const from = String(fromEmail ?? '').trim().toLowerCase();
  if (!from || !addresses.includes(from)) reasons.add('from');

  return {
    verified: !!via && reasons.size === 0,
    via,
    anchor,
    reasons: REASONS.filter((r) => reasons.has(r)),
  };
}
