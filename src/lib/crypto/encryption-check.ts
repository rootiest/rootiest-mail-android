// The account encryption check at the top of Settings › Encryption (#95), as
// the webmail's Encryption plugin has it above its tabs
// (src/ui/components/settings/AccountState.tsx): one row each for OpenPGP,
// S/MIME, encryption at rest, drafts and calendar events, each a short status
// that follows the state over a fixed text of what it does, what it costs and
// where to change it. With a managed key, which isn't offered stored mail,
// drafts or calendar encryption, only OpenPGP and S/MIME have rows. Kept free
// of React so it can be unit-tested.

import type { StoredMailState } from './stored-mail';

type Translate = (key: string, fallback: string, vars?: Record<string, string | number>) => string;

export type CheckTone = 'ok' | 'warn' | 'error' | 'muted';

export interface CheckRow {
  id: 'openpgp' | 'smime' | 'atRest' | 'drafts' | 'calendar';
  label: string;
  tone: CheckTone;
  status: string;
  about: string;
}

/**
 * What the check reads. `storedMail` is the server's stored-mail setting:
 * null while it is read, 'noKey' without a member key, 'unavailable' where the
 * server has no account settings to read it from. `calendar` is
 * 'unavailable' where the account has no key service for the calendar key.
 */
export interface CheckInput {
  hasPgp: boolean;
  autoEncrypt: boolean;
  smimeCount: number;
  smimeValid: number;
  managed: boolean;
  storedMail: StoredMailState | 'noKey' | 'unavailable' | null;
  /** Stored mail uses an imported key, which the app can't renew. */
  storedMailImported?: boolean;
  encryptAllDrafts: boolean;
  calendar: boolean | 'unavailable';
}

export function encryptionCheckRows(input: CheckInput, t: Translate): CheckRow[] {
  const none = t('encryption.check.none', 'Not set up. You need OpenPGP or S/MIME to sign and encrypt mail.');
  const on = t('encryption.check.on', 'On.');
  const off = t('encryption.check.off', 'Off.');
  const notOffered = t('encryption.check.not_offered', 'Not offered for this account.');
  const smimeReady = input.smimeValid > 0;

  const openpgp: Pick<CheckRow, 'tone' | 'status'> = !input.hasPgp
    ? smimeReady
      ? { tone: 'muted', status: t('encryption.check.pgp_none_optional', 'Not set up. Optional while you use S/MIME.') }
      : { tone: 'warn', status: none }
    : input.autoEncrypt
    ? { tone: 'ok', status: t('encryption.check.pgp_ok', 'On: mail is encrypted automatically whenever every recipient has a key.') }
    : { tone: 'warn', status: t('encryption.check.pgp_warn', 'Set up, but mail is encrypted only when you choose to. Turn on Encrypt automatically.') };

  const smime: Pick<CheckRow, 'tone' | 'status'> = smimeReady
    ? { tone: 'ok', status: t('encryption.check.smime_ok', 'Set up: your certificate is valid.') }
    : input.smimeCount > 0
    ? { tone: 'warn', status: t('encryption.check.smime_expired', 'Your certificate has expired, so it can\'t sign or encrypt new mail. Import a renewed one.') }
    : input.hasPgp
    ? { tone: 'muted', status: t('encryption.check.smime_none_optional', 'Not set up. Optional while you use OpenPGP.') }
    : { tone: 'warn', status: none };

  const stored = input.storedMail;
  const atRest: Pick<CheckRow, 'tone' | 'status'> = stored === null
    ? { tone: 'muted', status: t('encryption.check.checking', 'Checking…') }
    : stored === 'on' || stored === 'other'
    ? { tone: 'ok', status: on }
    : stored === 'outdated'
    ? { tone: 'warn', status: t('encryption.check.at_rest_outdated', 'On, but with an older copy of your key. Update it under Stored mail, so new mail is encrypted with your current key.') }
    : stored === 'expired' && input.storedMailImported
    ? { tone: 'warn', status: t('encryption.check.at_rest_expired_own', 'On, but its key has expired, so new mail is stored unencrypted. Choose another key under Stored mail, or import a renewed copy.') }
    : stored === 'expired'
    ? { tone: 'warn', status: t('encryption.check.at_rest_expired', 'On, but your key has expired, so new mail is stored unencrypted. Unlock your key to renew it.') }
    : stored === 'unavailable'
    ? { tone: 'muted', status: notOffered }
    : { tone: 'muted', status: off };

  const calendar: Pick<CheckRow, 'tone' | 'status'> = !input.hasPgp
    ? { tone: 'muted', status: t('encryption.check.calendar_no_key', 'Needs an OpenPGP key. Set one up under OpenPGP.') }
    : input.calendar === 'unavailable'
    ? { tone: 'muted', status: notOffered }
    : input.calendar
    ? { tone: 'ok', status: on }
    : { tone: 'muted', status: off };

  const rows: CheckRow[] = [
    {
      id: 'openpgp',
      label: t('encryption.check.openpgp', 'OpenPGP encryption'),
      ...openpgp,
      about: t('encryption.check.pgp_about', 'Signs and encrypts mail with your OpenPGP key, and is the key that encrypts your stored mail, drafts and calendar events. Mail apps without OpenPGP, such as Outlook and Gmail, can\'t read encrypted mail and show your signature as an attachment. Set up a key under OpenPGP; Encrypt automatically is under When to encrypt.'),
    },
    {
      id: 'smime',
      label: t('encryption.check.smime', 'S/MIME encryption'),
      ...smime,
      about: t('encryption.check.smime_about', 'Signs and encrypts mail with a certificate, the kind Outlook, Apple Mail and Gmail have built in. It can\'t encrypt your stored mail, drafts or calendar events, and people who only use OpenPGP can\'t read mail encrypted with it. Import a certificate under S/MIME.'),
    },
    {
      id: 'atRest',
      label: t('encryption.check.at_rest', 'Encryption at rest'),
      ...atRest,
      about: t('encryption.check.at_rest_about', 'Encrypts new mail with your key when it is stored, including mail that arrives unencrypted, so the server can\'t read it. Other mail apps can\'t read that mail either, and search and notification previews can\'t look inside it. Change it under Stored mail, in When to encrypt.'),
    },
    {
      id: 'drafts',
      label: t('encryption.check.drafts', 'Drafts encryption'),
      ...(input.encryptAllDrafts ? { tone: 'ok' as const, status: on } : { tone: 'muted' as const, status: off }),
      about: t('encryption.check.drafts_about', 'Saves every draft, and every file you attach, encrypted with your key. Drafts of mail that goes out encrypted are always saved encrypted. Other mail apps can\'t open encrypted drafts, and search can\'t look inside them. Change it under Drafts, in When to encrypt.'),
    },
    {
      id: 'calendar',
      label: t('encryption.check.calendar', 'Calendar encryption'),
      ...calendar,
      about: t('encryption.check.calendar_about', 'Encrypts your calendar events with your OpenPGP key, so the server can\'t read them. Other calendar apps can\'t read them either, and an event with a reminder keeps its title and time readable so the reminder can be sent. Change it under Calendar, in When to encrypt.'),
    },
  ];
  return input.managed ? rows.filter((r) => r.id === 'openpgp' || r.id === 'smime') : rows;
}

/**
 * The check's overall colour, as the webmail's overallTone: green once
 * OpenPGP or S/MIME is set up; stored mail, drafts and calendar are optional,
 * so only a fault in them (stored mail with an old or expired key) turns it
 * amber. Muted while anything is still being read.
 */
export function overallCheckTone(rows: CheckRow[], checking: boolean): CheckTone {
  if (checking) return 'muted';
  const tone = (id: CheckRow['id']) => rows.find((r) => r.id === id)?.tone ?? 'muted';
  if (rows.some((r) => r.tone === 'error')) return 'error';
  if (tone('openpgp') !== 'ok' && tone('smime') !== 'ok') return 'warn';
  if (tone('atRest') === 'warn') return 'warn';
  return 'ok';
}
