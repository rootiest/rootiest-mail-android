// The account encryption check at the top of Settings › Encryption (#95):
// the same rows, statuses and overall colour as the webmail's check
// (rootiest-encryption-plugin src/ui/components/settings/AccountState.tsx).
import { describe, expect, it } from 'vitest';
import { encryptionCheckRows, overallCheckTone, type CheckInput } from '../encryption-check';

const t = (_key: string, fallback: string) => fallback;

const base: CheckInput = {
  hasPgp: true,
  autoEncrypt: true,
  smimeCount: 0,
  smimeValid: 0,
  managed: false,
  storedMail: 'off',
  encryptAllDrafts: false,
  calendar: false,
};

const rows = (over: Partial<CheckInput>) => encryptionCheckRows({ ...base, ...over }, t);
const row = (over: Partial<CheckInput>, id: string) => rows(over).find((r) => r.id === id)!;

describe('encryption check', () => {
  it('has the webmail\'s five rows in its order, each over a fixed text', () => {
    const list = rows({});
    expect(list.map((r) => r.id)).toEqual(['openpgp', 'smime', 'atRest', 'drafts', 'calendar']);
    expect(list.map((r) => r.label)).toEqual(['OpenPGP encryption', 'S/MIME encryption', 'Encryption at rest', 'Drafts encryption', 'Calendar encryption']);
    for (const r of list) expect(r.about.length).toBeGreaterThan(80);
  });

  it('has only the OpenPGP and S/MIME rows with a managed key, as the webmail', () => {
    expect(rows({ managed: true, storedMail: 'on', encryptAllDrafts: true, calendar: true }).map((r) => r.id)).toEqual(['openpgp', 'smime']);
    expect(overallCheckTone(rows({ managed: true }), false)).toBe('ok');
  });

  it('reads OpenPGP and S/MIME as the webmail does', () => {
    expect(row({}, 'openpgp')).toMatchObject({ tone: 'ok' });
    expect(row({ autoEncrypt: false }, 'openpgp')).toMatchObject({ tone: 'warn', status: expect.stringContaining('Turn on Encrypt automatically') });
    expect(row({ hasPgp: false }, 'openpgp').tone).toBe('warn');
    expect(row({ hasPgp: false, smimeCount: 1, smimeValid: 1 }, 'openpgp')).toMatchObject({ tone: 'muted', status: 'Not set up. Optional while you use S/MIME.' });
    expect(row({}, 'smime')).toMatchObject({ tone: 'muted', status: 'Not set up. Optional while you use OpenPGP.' });
    expect(row({ smimeCount: 1 }, 'smime').tone).toBe('warn');
    expect(row({ smimeCount: 2, smimeValid: 1 }, 'smime').tone).toBe('ok');
    expect(row({ hasPgp: false }, 'smime').tone).toBe('warn');
  });

  it('reads stored mail, drafts and calendar as optional', () => {
    expect(row({ storedMail: 'on' }, 'atRest').tone).toBe('ok');
    expect(row({ storedMail: 'other' }, 'atRest').tone).toBe('ok');
    expect(row({ storedMail: 'outdated' }, 'atRest').tone).toBe('warn');
    expect(row({ storedMail: 'expired' }, 'atRest')).toMatchObject({ tone: 'warn', status: expect.stringContaining('Unlock your key') });
    expect(row({ storedMail: 'expired', storedMailImported: true }, 'atRest')).toMatchObject({ tone: 'warn', status: expect.stringContaining('Choose another key') });
    expect(row({ storedMail: null }, 'atRest').status).toBe('Checking…');
    expect(row({ storedMail: 'unavailable' }, 'atRest').status).toBe('Not offered for this account.');
    expect(row({ encryptAllDrafts: true }, 'drafts').tone).toBe('ok');
    expect(row({}, 'drafts')).toMatchObject({ tone: 'muted', status: 'Off.' });
    expect(row({ calendar: true }, 'calendar').tone).toBe('ok');
    expect(row({ hasPgp: false }, 'calendar').status).toBe('Needs an OpenPGP key. Set one up under OpenPGP.');
    expect(row({ calendar: 'unavailable' }, 'calendar').status).toBe('Not offered for this account.');
  });

  it('is green once OpenPGP or S/MIME is set up, amber for a stored-mail fault', () => {
    expect(overallCheckTone(rows({}), false)).toBe('ok');
    expect(overallCheckTone(rows({ autoEncrypt: false }), false)).toBe('warn');
    expect(overallCheckTone(rows({ autoEncrypt: false, smimeCount: 1, smimeValid: 1 }), false)).toBe('ok');
    expect(overallCheckTone(rows({ storedMail: 'outdated' }), false)).toBe('warn');
    expect(overallCheckTone(rows({}), true)).toBe('muted');
  });
});
