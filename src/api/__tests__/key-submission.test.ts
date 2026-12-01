import { describe, it, expect, vi, beforeEach } from 'vitest';

// Publishing your key by mail (rootiest-infra #235): the key goes from the
// address it's for to the domain's key service, with no copy in Sent.

vi.mock('../jmap-client', () => ({
  jmapClient: { accountId: 'own', request: vi.fn() },
}));
vi.mock('../blob', () => ({ uploadBytes: vi.fn(async () => ({ blobId: 'key-blob' })) }));
vi.mock('../email', () => ({ getMailboxes: vi.fn() }));

import { jmapClient } from '../jmap-client';
import { uploadBytes } from '../blob';
import { keyFileName, sendKeySubmission, REMOVE_SUBJECT } from '../key-submission';
import type { Identity, Mailbox } from '../types';

const request = jmapClient.request as ReturnType<typeof vi.fn>;
const identity = { id: 'i-zoe', name: 'Zoe', email: 'zoe@example.org', mayDelete: true } as Identity;
const mailboxes = [{ id: 'drafts', name: 'Drafts', role: 'drafts' }] as Mailbox[];
const PUBLIC = '-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nxjMEZ\n-----END PGP PUBLIC KEY BLOCK-----\n';

function serverTakes(sub: Record<string, unknown> = { created: { sub: { id: 's1' } } }) {
  request.mockImplementation(async (calls: [string, Record<string, any>, string][]) => ({
    methodResponses: calls.flatMap(([name, , id]): unknown[][] => {
      if (name === 'EmailSubmission/set') return [['EmailSubmission/set', sub, id]];
      if (name === 'Email/set') return [['Email/set', { created: { key: { id: 'k1' } } }, id]];
      return [];
    }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  serverTakes();
});

describe('sendKeySubmission', () => {
  it('sends the key as an attachment from the address, and keeps no copy', async () => {
    await sendKeySubmission({ identity, to: 'keys@example.org', publicKeyArmored: PUBLIC, mailboxes });
    expect(uploadBytes).toHaveBeenCalledWith(new TextEncoder().encode(PUBLIC), 'application/pgp-keys', 'own');
    const [calls] = request.mock.calls[0];
    const email = calls[0][1].create.key;
    expect(email.from).toEqual([{ name: 'Zoe', email: 'zoe@example.org' }]);
    expect(email.to).toEqual([{ email: 'keys@example.org' }]);
    expect(email.subject).not.toBe(REMOVE_SUBJECT);
    expect(email.mailboxIds).toEqual({ drafts: true });
    expect(email.attachments).toEqual([{ blobId: 'key-blob', type: 'application/pgp-keys', name: 'zoe@example.org.asc', disposition: 'attachment' }]);
    const submission = calls[1][1];
    expect(submission.create.sub).toEqual({
      emailId: '#key', identityId: 'i-zoe',
      envelope: { mailFrom: { email: 'zoe@example.org' }, rcptTo: [{ email: 'keys@example.org' }] },
    });
    expect(submission.onSuccessDestroyEmail).toEqual(['#sub']);
  });

  it('asks for removal with the subject and no key', async () => {
    await sendKeySubmission({ identity, to: 'keys@example.org', mailboxes });
    expect(uploadBytes).not.toHaveBeenCalled();
    const email = request.mock.calls[0][0][0][1].create.key;
    expect(email.subject).toBe(REMOVE_SUBJECT);
    expect(email.attachments).toBeUndefined();
  });

  it('never sends a private key', async () => {
    await expect(sendKeySubmission({
      identity, to: 'keys@example.org', mailboxes, publicKeyArmored: '-----BEGIN PGP PRIVATE KEY BLOCK-----\n',
    })).rejects.toThrow(/public key/);
    expect(request).not.toHaveBeenCalled();
  });

  it('removes the draft and throws when the server refuses to send', async () => {
    serverTakes({ notCreated: { sub: { type: 'forbiddenMailFrom', description: 'Not your address' } } });
    await expect(sendKeySubmission({ identity, to: 'keys@example.org', publicKeyArmored: PUBLIC, mailboxes })).rejects.toThrow('Not your address');
    expect(request).toHaveBeenLastCalledWith([['Email/set', { accountId: 'own', destroy: ['k1'] }, '0']]);
  });

  it('names the key file after the address', () => {
    expect(keyFileName('zoe+x@example.org')).toBe('zoe+x@example.org.asc');
    expect(keyFileName('a b/c@example.org')).toBe('a_b_c@example.org.asc');
  });
});
