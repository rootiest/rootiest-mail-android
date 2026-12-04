// Encrypted messages in lists: a label in place of the preview.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../api/jmap-client', () => ({ jmapClient: { accountId: 'acc-1', request: vi.fn() } }));

import { EMAIL_LIST_PROPERTIES } from '../../api/email';
import { isEncryptedEmail, LIST_CONTENT_TYPE_PROPERTY } from '../encrypted-preview';
import { cleanPreview } from '../preview-text';

const ARMOR = '-----BEGIN PGP MESSAGE-----\nComment: Rootiest encrypted draft\n\nwV4D';
const typed = (type: string, preview = '') => ({ preview, [LIST_CONTENT_TYPE_PROPERTY]: type });

describe('isEncryptedEmail', () => {
  it('knows a PGP body by its preview, as an encrypted draft has it', () => {
    expect(isEncryptedEmail({ preview: ARMOR })).toBe(true);
    expect(isEncryptedEmail({ preview: `\r\n ${ARMOR}` })).toBe(true);
  });

  it('knows PGP/MIME and encrypted S/MIME by their type', () => {
    expect(isEncryptedEmail(typed(' multipart/encrypted;\r\n\tprotocol="application/pgp-encrypted"'))).toBe(true);
    expect(isEncryptedEmail(typed(' application/pkcs7-mime; smime-type=enveloped-data; name=smime.p7m'))).toBe(true);
    expect(isEncryptedEmail({ headers: [{ name: 'Content-Type', value: 'multipart/encrypted; boundary=x' }] })).toBe(true);
  });

  it('leaves other mail alone, also signed mail and mail about PGP', () => {
    expect(isEncryptedEmail(typed(' text/plain', 'Paste the -----BEGIN PGP MESSAGE----- block'))).toBe(false);
    expect(isEncryptedEmail(typed(' multipart/signed; protocol="application/pgp-signature"', 'Hi'))).toBe(false);
    expect(isEncryptedEmail(typed(' application/pkcs7-mime; smime-type=signed-data'))).toBe(false);
    expect(isEncryptedEmail({ preview: '-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512' })).toBe(false);
    expect(isEncryptedEmail({})).toBe(false);
  });
});

describe('the lists', () => {
  it('ask for the type and never show the PGP block', () => {
    expect(EMAIL_LIST_PROPERTIES).toContain(LIST_CONTENT_TYPE_PROPERTY);
    expect(cleanPreview(ARMOR)).toBe('');
    const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
    expect(read('api/unified-inbox.ts')).toMatch(/const EMAIL_LIST_PROPERTIES = \[[^\]]*LIST_CONTENT_TYPE_PROPERTY/);
    for (const file of ['screens/EmailListScreen.tsx', 'screens/UnifiedInboxScreen.tsx', 'components/email/ThreadMessageCard.tsx', 'components/contacts/ContactActivity.tsx']) {
      expect(read(file), file).toContain('<EncryptedPreview ');
    }
  });
});
