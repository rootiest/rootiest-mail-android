// The tabs of Settings › Encryption, and which of them holds each setting
// that settings search finds (SETTINGS_SEARCH_PATHS.encryption): a tapped
// result opens its tab, as a row in a closed tab can't be shown.

export type EncryptionTabId = 'openpgp' | 'smime' | 'contacts' | 'writing' | 'device';

/** In the order they are shown: the webmail's tabs, then the app's own. */
export const ENCRYPTION_TABS: EncryptionTabId[] = ['openpgp', 'smime', 'contacts', 'writing', 'device'];

/** Each tab's settings, by the translation key and English text of their labels. */
export const ENCRYPTION_TAB_SETTINGS: Record<EncryptionTabId, Array<[key: string, fallback: string]>> = {
  openpgp: [
    ['encryption.pgp_keys_title', 'Your OpenPGP keys'],
    ['encryption.keymode_title', 'How your key is kept'],
    ['encryption.backup_title', 'Key backup'],
  ],
  smime: [
    ['encryption.rootiest_cert.title', 'Rootiest certificate'],
    ['encryption.own_title', 'Your keys'],
    ['encryption.recipient_certs_title', 'Recipient certificates'],
    ['encryption.issuers_title', 'Trusted issuers'],
  ],
  contacts: [
    ['encryption.recipient_keys_title', 'Recipient public keys'],
    ['encryption.find_key', 'Find a key on keys.openpgp.org'],
  ],
  writing: [
    ['encryption.writing_title', 'When you write'],
    ['encryption.stored_title', 'Stored mail'],
    ['encryption.drafts_title', 'Drafts'],
    ['encryption.calendar_title', 'Calendar'],
  ],
  device: [
    ['encryption.unlock_mode', 'Unlock your keys'],
    ['encryption.check_title', 'Check encryption support'],
  ],
};

/** The tab with the setting labelled `label`; null for one above the tabs, or none. */
export function encryptionTabFor(label: string | undefined, t: (key: string, fallback: string) => string): EncryptionTabId | null {
  if (!label) return null;
  return ENCRYPTION_TABS.find((id) => ENCRYPTION_TAB_SETTINGS[id].some(([key, fallback]) => t(key, fallback).trim() === label.trim())) ?? null;
}
