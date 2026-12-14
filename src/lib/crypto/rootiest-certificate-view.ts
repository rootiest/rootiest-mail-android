// What Settings > Encryption > Rootiest certificate shows
// (components/settings/RootiestCertificateSection.tsx), apart from React:
// the address picker's choices, the DNS lines, the error messages and which
// controls a state offers. The webmail's Encryption plugin has the same in
// its src/rootiest/ui/RootiestCertificate.tsx, and its wording.

import { SmimeCertError, type MemberCertificates } from '../../api/smime-cert-server';
import { certificateAddressList, MAX_ADDRESSES, renewalDue, sortAddresses, type RootiestCertificate } from './rootiest-certificate';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

const PUBLISHED = new Set(['created', 'updated', 'unchanged']);

// ── The address picker ──────────────────────────────────────────────

export interface Picking {
  mode: 'get' | 'change';
  /** The addresses ticked, in the picker's order. */
  chosen: string[];
  /** More addresses than a certificate holds: the first 20 were ticked, and the picker says why. */
  capped: boolean;
}

/** What the picker starts with: every address, or the first 20 when there are more. */
export function defaultChoice(available: string[]): string[] {
  return sortAddresses(available).slice(0, MAX_ADDRESSES);
}

/** The picker for a first certificate: everything ticked, or the first 20 with the reason shown. */
export function startGetPicking(available: string[]): Picking {
  return { mode: 'get', chosen: defaultChoice(available), capped: available.length > MAX_ADDRESSES };
}

/** The picker for "Change addresses": the current certificate's addresses that are still available. */
export function startChangePicking(current: RootiestCertificate | undefined, available: string[]): Picking {
  const open = new Set(available.map((a) => a.toLowerCase()));
  return { mode: 'change', chosen: sortAddresses(certificateAddressList(current).filter((a) => open.has(a))), capped: false };
}

/** Tick or untick `address`. Never more than 20: one past that is not ticked. */
export function toggleAddress(available: string[], chosen: string[], address: string, on: boolean): string[] {
  const picked = new Set(chosen);
  if (on && picked.size >= MAX_ADDRESSES) return chosen;
  if (on) picked.add(address); else picked.delete(address);
  return sortAddresses(available).filter((a) => picked.has(a));
}

/** "Select all": every address, or the first 20 when there are more. */
export function selectAll(available: string[]): string[] {
  return defaultChoice(available);
}

/** "Select none". */
export function selectNone(): string[] {
  return [];
}

/** Whether the picker's confirm button works: at least one address, at most 20. */
export function canConfirm(chosen: string[]): boolean {
  return chosen.length > 0 && chosen.length <= MAX_ADDRESSES;
}

/** Whether an address the member hasn't ticked can be ticked now. */
export function canTick(chosen: string[], address: string): boolean {
  return chosen.includes(address) || chosen.length < MAX_ADDRESSES;
}

/** After the service refused some addresses (bad_address): the choice without them. */
export function withoutRefused(chosen: string[], err: unknown): string[] {
  const e = err as { code?: string; addresses?: unknown };
  const refused: string[] = e?.code === 'bad_address' && Array.isArray(e.addresses) ? (e.addresses as string[]) : [];
  return refused.length ? chosen.filter((a) => !refused.includes(a)) : chosen;
}

// ── What the section offers ─────────────────────────────────────────

export interface SectionState {
  /** The current certificate's addresses, in the order chosen: the first shows, with "+N" for the rest. */
  addresses: string[];
  expired: boolean;
  /** Show "Get a Rootiest certificate" (no certificate) or "Get a new certificate" (expired, or the key is elsewhere). */
  get: 'get' | 'get_new' | null;
  /** "Change addresses": a current certificate and more than one address to choose from. */
  change: boolean;
  /** "Publish again": a DNS record of the certificate's own addresses failed. */
  publishAgain: boolean;
  /** More than one address to choose from: getting a certificate opens the picker. */
  canPick: boolean;
  /** A member's own key, due for renewal: it renews on the next unlock. */
  renewOnUnlock: boolean;
  /** The service has a certificate whose key isn't on this device (a member's own key, made elsewhere). */
  keyElsewhere: boolean;
  /** A member's own key: say it lives on this device only. */
  deviceOnly: boolean;
  /** A managed member's certificate: say who keeps its key. */
  managedNote: boolean;
}

/** The controls and notes for what the service answered and the certificate on this device. */
export function sectionState(
  found: MemberCertificates,
  managed: boolean,
  current: RootiestCertificate | undefined,
  { picking = false, now = Date.now() }: { picking?: boolean; now?: number } = {},
): SectionState {
  const available = found.available;
  const canPick = !!available && available.length > 1;
  const expired = !!current && Date.parse(current.notAfter) < now;
  const addresses = current ? certificateAddressList(current) : [];
  const keyElsewhere = !current && !managed && found.certificates.length > 0;
  const failed = !!current && addresses.some((a) => current.rootiest.smimea?.[a] === 'failed');
  return {
    addresses,
    expired,
    get: picking || (current && !expired) ? null : (current || keyElsewhere ? 'get_new' : 'get'),
    change: !picking && !!current && !expired && canPick,
    publishAgain: !picking && failed,
    canPick,
    renewOnUnlock: !!current && !current.rootiest.managed && !expired && renewalDue(current, now),
    keyElsewhere,
    deviceOnly: !!current && !current.rootiest.managed,
    managedNote: !!current && current.rootiest.managed,
  };
}

// ── Text ────────────────────────────────────────────────────────────

/** "a@x +2": the first address, and how many more. */
export function addressSummary(addresses: string[]): { first: string; more: number } {
  return { first: addresses[0] ?? '', more: Math.max(0, addresses.length - 1) };
}

/**
 * One line for every address's SMIMEA outcome: how many were published,
 * how many wait for their domain's DNS, how many failed, and how many
 * addresses left off the certificate had their records removed.
 */
export function dnsSummary(t: Translate, smimea: Record<string, string>, addresses: string[]): string {
  const outcomes = addresses.map((a) => smimea[a]).filter(Boolean);
  const removed = Object.entries(smimea).filter(([a, o]) => o === 'removed' && !addresses.includes(a)).length;
  const total = outcomes.length;
  const published = outcomes.filter((o) => PUBLISHED.has(o)).length;
  const noZone = outcomes.filter((o) => o === 'no_zone').length;
  const failed = outcomes.filter((o) => o === 'failed').length;
  const parts = [published === total
    ? t('encryption.rootiest_cert.dns_summary_all', '{count, plural, one {# address published, so other mail apps can find it} other {# addresses published, so other mail apps can find them}}', { count: total })
    : t('encryption.rootiest_cert.dns_summary_some', '{published} of {total} addresses published', { published, total })];
  if (noZone) parts.push(t('encryption.rootiest_cert.dns_summary_no_zone', '{count, plural, one {# waits for its domain\'s DNS} other {# wait for their domain\'s DNS}}', { count: noZone }));
  if (failed) parts.push(t('encryption.rootiest_cert.dns_summary_failed', '{count, plural, one {# couldn\'t be published just now} other {# couldn\'t be published just now}}', { count: failed }));
  if (removed) parts.push(t('encryption.rootiest_cert.dns_summary_removed', '{count, plural, one {# removed, as it\'s no longer on your certificate} other {# removed, as they\'re no longer on your certificate}}', { count: removed }));
  return parts.join('; ');
}

/** The line for one address's SMIMEA outcome; `onCertificate` false for an address the certificate left out. */
export function dnsLine(t: Translate, address: string, outcome: string, onCertificate = true): { tone: 'muted' | 'warning'; text: string } {
  const domain = address.split('@')[1] ?? address;
  if (outcome === 'removed') return { tone: 'muted', text: t('encryption.rootiest_cert.dns_removed', '{address}: removed, as it\'s no longer on your certificate', { address }) };
  if (!onCertificate && outcome === 'failed') {
    return { tone: 'warning', text: t('encryption.rootiest_cert.dns_remove_failed', '{address}: its old record couldn\'t be removed just now. It\'s tried again with your next certificate.', { address }) };
  }
  if (PUBLISHED.has(outcome)) return { tone: 'muted', text: t('encryption.rootiest_cert.dns_published', '{address}: published, so other mail apps can find it', { address }) };
  if (outcome === 'no_zone') {
    return { tone: 'muted', text: t('encryption.rootiest_cert.dns_no_zone', '{address}: not published, because the DNS for {domain} isn\'t published yet. Your certificate still works: people get it from mail you sign.', { address, domain }) };
  }
  if (outcome === 'failed') return { tone: 'warning', text: t('encryption.rootiest_cert.dns_failed', '{address}: couldn\'t be published just now', { address }) };
  return { tone: 'muted', text: t('encryption.rootiest_cert.dns_off', '{address}: not published', { address }) };
}

/** Every DNS line of `current`: its own addresses, then those it left out (their records taken down). */
export function dnsLines(t: Translate, current: RootiestCertificate): Array<{ address: string; tone: 'muted' | 'warning'; text: string }> {
  const smimea = current.rootiest.smimea || {};
  const addresses = certificateAddressList(current);
  return [
    ...addresses.filter((a) => smimea[a]).map((a) => ({ address: a, ...dnsLine(t, a, smimea[a]) })),
    ...Object.keys(smimea).filter((a) => !addresses.includes(a)).map((a) => ({ address: a, ...dnsLine(t, a, smimea[a], false) })),
  ];
}

/** What to tell the member when getting, changing or publishing a certificate failed. */
export function certificateErrorText(t: Translate, err: unknown, failed: 'get' | 'publish' = 'get'): string {
  const code = err instanceof SmimeCertError ? err.code : (err as { code?: string })?.code;
  switch (code) {
    case 'rate_limited': return t('encryption.rootiest_cert.rate_limited', 'You\'ve asked for several certificates today. Try again tomorrow.');
    case 'no_addresses': return t('encryption.rootiest_cert.no_addresses', 'None of your addresses is at a Rootiest domain, so there\'s nothing to put in a certificate.');
    case 'bad_address': {
      const refused = Array.isArray((err as { addresses?: unknown })?.addresses) ? (err as { addresses: string[] }).addresses : [];
      return refused.length
        ? t('encryption.rootiest_cert.bad_address', 'These addresses can\'t go on your certificate: {addresses}. Choose again.', { addresses: refused.join(', ') })
        : t('encryption.rootiest_cert.bad_address_none', 'Some of those addresses can\'t go on your certificate. Choose again.');
    }
    case 'no_addresses_chosen': return t('encryption.rootiest_cert.no_addresses_chosen', 'Choose at least one address.');
    case 'too_many_addresses': return t('encryption.rootiest_cert.too_many_addresses', 'A certificate holds up to {max} addresses. Choose fewer.', { max: MAX_ADDRESSES });
    case 'bad_challenge': return t('encryption.rootiest_cert.bad_challenge', 'The certificate service didn\'t accept the request in time. Try again.');
    case 'key_type': return t('encryption.rootiest_cert.key_type', 'The certificate service can\'t certify this kind of key.');
    case 'bad_passphrase': return t('encryption.wrong_passphrase', 'That passphrase is not right.');
    case 'unauthorized': return t('encryption.rootiest_cert.signed_out', 'The certificate service didn\'t accept your sign-in. Sign in again, then try once more.');
    case 'unavailable':
    case 'unreachable': return t('encryption.rootiest_cert.unavailable', 'The certificate service can\'t be reached right now. Try again in a few minutes.');
    default: {
      const error = code || (err instanceof Error ? err.message : String(err));
      return failed === 'publish'
        ? t('encryption.rootiest_cert.publish_failed', 'Publishing didn\'t work ({error}). Try again later.', { error })
        : t('encryption.rootiest_cert.failed', 'The certificate couldn\'t be made ({error}). Try again later.', { error });
    }
  }
}
