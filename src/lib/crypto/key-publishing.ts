// Publishing your own PGP key in your domain's Web Key Directory, through its
// Web Key Service (WKS, draft-koch-openpgp-webkey-service): a domain that
// takes submissions publishes a `submission-address` file next to its keys,
// and you email your public key there from the address it's for. The service
// publishes it and replies. `remove` as the subject, with no key, takes it down
// again (Rootiest's service, rootiest-wks; other services may not offer it).
//
// The mail itself goes out through api/key-submission.ts. This module finds
// where to send it and checks what the directory publishes now.

import { lookupWkd, type WkdOptions } from './wkd';
import { inspectKey } from './pgp';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';

/** A domain's submission address, remembered for the session; a domain without one is asked again after an hour. */
const SUBMISSION_MISS_MS = 60 * 60 * 1000;
const submissionCache = new Map<string, { address: string | null; until: number }>();

function domainOf(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  const domain = email.slice(at + 1).trim().toLowerCase();
  return /^[a-z0-9.-]+$/.test(domain) && domain.includes('.') ? domain : null;
}

/** The advanced and direct URLs of a domain's submission-address file, in the order to try them. */
export function submissionAddressUrls(domain: string): string[] {
  return [
    `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/submission-address`,
    `https://${domain}/.well-known/openpgpkey/submission-address`,
  ];
}

/** The first line of a submission-address file, when it is an address. */
export function parseSubmissionAddress(text: string): string | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return /^[^\s@<>]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(line) ? line.toLowerCase() : null;
}

async function fetchText(url: string, opts: WkdOptions): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(url, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Where `email`'s domain takes key submissions; null when it doesn't (or can't be reached). */
export async function submissionAddressFor(email: string, opts: WkdOptions = {}, now = Date.now()): Promise<string | null> {
  const domain = domainOf(email);
  if (!domain) return null;
  const cached = submissionCache.get(domain);
  if (cached && cached.until > now) return cached.address;
  let address: string | null = null;
  for (const url of submissionAddressUrls(domain)) {
    const text = await fetchText(url, opts);
    address = text ? parseSubmissionAddress(text) : null;
    if (address) break;
  }
  submissionCache.set(domain, { address, until: address ? Infinity : now + SUBMISSION_MISS_MS });
  return address;
}

/** Forget remembered submission addresses (tests). */
export function clearSubmissionAddresses(): void {
  submissionCache.clear();
}

/** The addresses of `record` you can send from: its user IDs' addresses that are one of your identities. */
export function ownAddressesOf(record: Pick<PgpKeyRecord, 'emails'>, identityEmails: string[]): string[] {
  const mine = new Set(identityEmails.map((e) => e.trim().toLowerCase()));
  return [...new Set(record.emails.map((e) => e.trim().toLowerCase()))].filter((e) => mine.has(e));
}

export interface PublishTarget {
  email: string;
  submissionAddress: string;
}

/** Where each of `record`'s own addresses would be published: those whose domain takes submissions. */
export async function publishTargets(record: Pick<PgpKeyRecord, 'emails'>, identityEmails: string[], opts: WkdOptions = {}): Promise<PublishTarget[]> {
  const found = await Promise.all(ownAddressesOf(record, identityEmails).map(async (email) => {
    const submissionAddress = await submissionAddressFor(email, opts);
    return submissionAddress ? { email, submissionAddress } : null;
  }));
  return found.filter((t): t is PublishTarget => !!t);
}

/** What the directory publishes for an address: this key, another one, or nothing. */
export type PublishedState = 'this' | 'other' | 'none';

/**
 * What `email`'s Web Key Directory publishes now, compared with the key whose
 * fingerprint is `fingerprint`. `none` also when the directory can't be
 * reached: lookupWkd doesn't tell the two apart.
 */
export async function publishedState(email: string, fingerprint: string, opts: WkdOptions = {}): Promise<PublishedState> {
  const found = await lookupWkd(email, opts);
  if (!found.length) return 'none';
  const want = fingerprint.toLowerCase();
  for (const armored of found) {
    try {
      if ((await inspectKey(armored)).fingerprint.toLowerCase() === want) return 'this';
    } catch {
      // a key openpgp can't read isn't this one
    }
  }
  return 'other';
}

/** An address's row in the publish sheet: what its key directory publishes, or what is under way. */
export type PublishRowState = PublishedState | 'checking' | 'sending' | 'sent';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

/** Done checking: every address has an answer (or a send under way finished). */
const settled = (state: PublishRowState | undefined) => state === 'this' || state === 'other' || state === 'none' || state === 'sent';

/**
 * One line for a key's addresses, as the webmail's "Publish your key" has it:
 * "3 addresses published", "1 of 4 addresses published" or "Not published.",
 * with those that have a different key and those just sent.
 */
export function publishSummary(rows: Array<PublishRowState | undefined>, t: Translate): string {
  if (!rows.every(settled)) return t('encryption.publish_state_checking', 'Checking…');
  const count = (s: PublishRowState) => rows.filter((r) => r === s).length;
  const published = count('this');
  const total = rows.length;
  const parts = [
    published === 0 ? t('encryption.publish_state_none', 'Not published.')
      : published === total ? t('encryption.publish_summary_all', '{count, plural, one {# address published} other {# addresses published}}', { count: total })
        : t('encryption.publish_summary_some', '{published} of {total} addresses published', { published, total }),
  ];
  if (count('other')) parts.push(t('encryption.publish_summary_other', 'a different key for {count}', { count: count('other') }));
  if (count('sent')) parts.push(t('encryption.publish_summary_sent', '{count} sent', { count: count('sent') }));
  return parts.join(' · ');
}

/** Whether the addresses open by themselves once checked: none has the key published, or one has a different key. */
export function publishNeedsAttention(rows: Array<PublishRowState | undefined>): boolean {
  if (!rows.length || !rows.every(settled)) return false;
  return rows.some((r) => r === 'other') || !rows.some((r) => r === 'this' || r === 'sent');
}
