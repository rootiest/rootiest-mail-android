// Display helpers for keys and certificates (#58).
import type { CryptoKeyRecord } from '../../stores/crypto-keys-store';

/** Fingerprint in groups of four, upper case (the plugin's fmtFp). */
export function formatFingerprint(fp: string): string {
  const hex = fp.replace(/[^0-9a-f]/gi, '').toUpperCase();
  return hex.replace(/(.{4})/g, '$1 ').trim();
}

/** Short form for lists: the last 16 hex digits. */
export function shortFingerprint(fp: string): string {
  const hex = fp.replace(/[^0-9a-f]/gi, '').toUpperCase();
  return formatFingerprint(hex.slice(-16));
}

/** "Name <email>" or the first address, for prompts and rows. */
export function keyLabel(record: CryptoKeyRecord): string {
  if (record.kind === 'pgp') return record.userIDs[0] || record.emails[0] || shortFingerprint(record.fingerprint);
  const cn = /(?:^|, )CN=([^,]+)/.exec(record.subject)?.[1];
  const email = record.emails[0];
  if (cn && email && !cn.includes(email)) return `${cn} <${email}>`;
  return email || cn || shortFingerprint(record.fingerprint);
}

/**
 * A key's or certificate's name in the Settings › Encryption lists, as the
 * webmail names them: its first address and "+N" for the rest (a member key
 * or a Rootiest certificate can carry twenty), else the name it has.
 */
export function shortKeyName(record: CryptoKeyRecord): { name: string; more: number; addresses: string[] } {
  const addresses = record.emails.filter(Boolean);
  if (!addresses.length) return { name: keyLabel(record), more: 0, addresses };
  return { name: addresses[0], more: addresses.length - 1, addresses };
}

/** ISO date to YYYY-MM-DD. */
export function shortDate(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '';
}
