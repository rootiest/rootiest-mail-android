// X.509 name constraints (RFC 5280 4.2.1.10 and 6.1) for the S/MIME trust
// check (trust.ts), in the forms that matter for mail. Port of the webmail
// Encryption plugin's src/rootiest/name-constraints.js:
//
// - rfc822Name subtrees: a mailbox ("ann@rootiest.org", that address only),
//   a host ("rootiest.org", every address at exactly that host) or a domain
//   (".rootiest.org", every address at a host below it, not at the host);
// - dNSName subtrees: the name and every name below it ("rootiest.org"
//   matches "mail.rootiest.org"); with a leading dot, only names below it.
//
// Both permitted and excluded subtrees count. A name must match a permitted
// subtree of its own form when the CA permits any of that form, and no
// excluded one. The names checked are a certificate's rfc822Name and
// dNSName alternative names and the emailAddress attributes of its subject
// (as rfc822Name). Addresses and names compare in lower case.
//
// A CA whose constraints use any other form (directoryName, iPAddress, URI,
// otherName, x400Address, ediPartyName, registeredID), or a subtree with a
// minimum other than 0 or any maximum, can't be checked here: it vouches for
// nobody.

import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

const NAME_CONSTRAINTS = '2.5.29.30';
const SUBJECT_ALT_NAME = '2.5.29.17';
const EMAIL_ADDRESS = '1.2.840.113549.1.9.1';
const RFC822 = 1;
const DNS = 2;
type Form = typeof RFC822 | typeof DNS;
const PREFIX: Record<Form, string> = { [RFC822]: 'rfc822:', [DNS]: 'dns:' };
/** A name that could not be read: no constraint lets it through. */
export const UNREADABLE_NAME = 'unreadable';

export interface NameConstraints {
  /** False when the extension can't be read or uses a form, minimum or maximum not checked here. */
  checkable: boolean;
  /** Subtree bases in lower case, by form (1 rfc822Name, 2 dNSName). */
  permitted: Record<Form, string[]>;
  excluded: Record<Form, string[]>;
}

// Lower case, without one trailing dot (an absolute DNS name is the same name).
const normalHost = (host: string) => host.toLowerCase().replace(/\.$/, '');

function readSubtrees(subtrees: pkijs.GeneralSubtree[] | undefined, out: Record<Form, string[]>): boolean {
  for (const subtree of subtrees ?? []) {
    if (subtree.minimum !== 0 || 'maximum' in subtree) return false;
    const { type, value } = (subtree.base ?? {}) as { type?: number; value?: unknown };
    if ((type !== RFC822 && type !== DNS) || typeof value !== 'string') return false;
    const base = value.toLowerCase();
    out[type].push(type === RFC822 && base.includes('@') ? base : normalHost(base));
  }
  return true;
}

/**
 * The name constraints of a CA certificate: null without the extension.
 * `checkable` is false when the extension can't be read, appears more than
 * once, has no subtree at all, or uses a form or a minimum or maximum this
 * module doesn't check.
 */
export function readNameConstraints(cert: pkijs.Certificate): NameConstraints | null {
  const extensions = (cert.extensions ?? []).filter((e) => e.extnID === NAME_CONSTRAINTS);
  if (extensions.length === 0) return null;
  const permitted: Record<Form, string[]> = { [RFC822]: [], [DNS]: [] };
  const excluded: Record<Form, string[]> = { [RFC822]: [], [DNS]: [] };
  const refused: NameConstraints = { checkable: false, permitted, excluded };
  if (extensions.length > 1) return refused;
  let constraints: pkijs.NameConstraints;
  try {
    const asn1 = asn1js.fromBER(extensions[0].extnValue.valueBlock.valueHexView);
    if (asn1.offset === -1) return refused;
    constraints = new pkijs.NameConstraints({ schema: asn1.result });
  } catch {
    return refused;
  }
  const subtrees = (constraints.permittedSubtrees ?? []).length + (constraints.excludedSubtrees ?? []).length;
  if (subtrees === 0) return refused;
  if (!readSubtrees(constraints.permittedSubtrees, permitted) || !readSubtrees(constraints.excludedSubtrees, excluded)) return refused;
  return { checkable: true, permitted, excluded };
}

/**
 * The names of a certificate that name constraints apply to, as
 * "rfc822:<address>" and "dns:<name>" in lower case: rfc822Name and dNSName
 * entries of every subjectAltName extension, and emailAddress attributes of
 * the subject. UNREADABLE_NAME stands for an alternative name extension or a
 * value that can't be read.
 */
export function constrainedNames(cert: pkijs.Certificate): Set<string> {
  const names = new Set<string>();
  for (const tv of cert.subject?.typesAndValues ?? []) {
    if (tv.type !== EMAIL_ADDRESS) continue;
    const value = (tv.value?.valueBlock as { value?: unknown } | undefined)?.value;
    names.add(typeof value === 'string' ? PREFIX[RFC822] + value.toLowerCase() : UNREADABLE_NAME);
  }
  for (const ext of (cert.extensions ?? []).filter((e) => e.extnID === SUBJECT_ALT_NAME)) {
    let altNames: pkijs.GeneralName[];
    try {
      const asn1 = asn1js.fromBER(ext.extnValue.valueBlock.valueHexView);
      if (asn1.offset === -1) throw new Error('unreadable');
      altNames = new pkijs.GeneralNames({ schema: asn1.result }).names;
    } catch {
      names.add(UNREADABLE_NAME);
      continue;
    }
    for (const name of altNames) {
      if (name.type !== RFC822 && name.type !== DNS) continue;
      names.add(typeof name.value === 'string' ? PREFIX[name.type as Form] + name.value.toLowerCase() : UNREADABLE_NAME);
    }
  }
  return names;
}

function rfc822Matches(base: string, address: string): boolean {
  if (base.includes('@')) return address === base;
  const at = address.lastIndexOf('@');
  if (at < 0) return false;
  const host = normalHost(address.slice(at + 1));
  return base.startsWith('.') ? host.endsWith(base) : host === base;
}

function dnsMatches(base: string, name: string): boolean {
  const host = normalHost(name);
  if (base === '') return true;
  if (base.startsWith('.')) return host.endsWith(base);
  return host === base || host.endsWith(`.${base}`);
}

/**
 * Whether every name (constrainedNames keys) is within checkable
 * `constraints`: permitted by a subtree of its form when there are any of
 * that form, and excluded by none. An unreadable name is never within.
 */
export function namesWithin(constraints: NameConstraints | null | undefined, names: Iterable<string>): boolean {
  if (!constraints || !constraints.checkable) return false;
  for (const key of names) {
    let type: Form;
    let value: string;
    if (key.startsWith(PREFIX[RFC822])) [type, value] = [RFC822, key.slice(PREFIX[RFC822].length)];
    else if (key.startsWith(PREFIX[DNS])) [type, value] = [DNS, key.slice(PREFIX[DNS].length)];
    else return false;
    const matches = type === RFC822 ? rfc822Matches : dnsMatches;
    const permitted = constraints.permitted[type];
    if (permitted.length && !permitted.some((base) => matches(base, value))) return false;
    if (constraints.excluded[type].some((base) => matches(base, value))) return false;
  }
  return true;
}
