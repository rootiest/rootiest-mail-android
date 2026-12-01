/**
 * Sends your public key to your domain's Web Key Service, or asks it to take
 * the key down (lib/crypto/key-publishing.ts). The message goes out from the
 * address the key is for, which is what proves the key is yours, and leaves
 * no copy in Sent: it's made in Drafts and the submission destroys it once
 * the server took it, as phishing-report.ts does.
 */

import { jmapClient } from './jmap-client';
import { requireMethodResult } from './jmap-result';
import { CAPABILITIES } from './types';
import type { Identity, Mailbox } from './types';
import { getMailboxes } from './email';
import { uploadBytes } from './blob';

const SUBMISSION_USING = [CAPABILITIES.CORE, CAPABILITIES.MAIL, CAPABILITIES.SUBMISSION];

/** The subject that asks the service to take the key down. */
export const REMOVE_SUBJECT = 'remove';

export interface KeySubmission {
  /** The identity of the address the key is for. */
  identity: Identity;
  /** The domain's submission address. */
  to: string;
  /** The armored public key to publish; absent to ask for removal. */
  publicKeyArmored?: string;
  /** Test hook. */
  mailboxes?: Mailbox[];
}

/** The file name the key is attached as: the address, as GnuPG and Thunderbird name exported keys. */
export function keyFileName(email: string): string {
  return `${email.replace(/[^A-Za-z0-9@._+-]/g, '_')}.asc`;
}

/** Sends the submission; resolves once the server took it, throws when nothing went out. */
export async function sendKeySubmission(sub: KeySubmission): Promise<void> {
  const { identity, to, publicKeyArmored } = sub;
  if (publicKeyArmored && /BEGIN PGP PRIVATE KEY/.test(publicKeyArmored)) {
    throw new Error('Only a public key can be published');
  }
  const accountId = jmapClient.accountId;
  const drafts = (sub.mailboxes ?? await getMailboxes()).find((m) => m.role === 'drafts');
  if (!drafts) throw new Error('Could not find a Drafts folder on the server');

  const attachments = [];
  if (publicKeyArmored) {
    const { blobId } = await uploadBytes(new TextEncoder().encode(publicKeyArmored), 'application/pgp-keys', accountId);
    attachments.push({ blobId, type: 'application/pgp-keys', name: keyFileName(identity.email), disposition: 'attachment' });
  }
  const text = publicKeyArmored
    ? `Please publish the attached public key for ${identity.email}.\n`
    : `Please remove the published key for ${identity.email}.\n`;

  const res = await jmapClient.request([
    ['Email/set', {
      accountId,
      create: {
        key: {
          mailboxIds: { [drafts.originalId ?? drafts.id]: true },
          keywords: { $draft: true, $seen: true },
          from: [{ ...(identity.name ? { name: identity.name } : {}), email: identity.email }],
          to: [{ email: to }],
          subject: publicKeyArmored ? 'Publish my key' : REMOVE_SUBJECT,
          bodyValues: { text: { value: text } },
          textBody: [{ partId: 'text', type: 'text/plain' }],
          ...(attachments.length ? { attachments } : {}),
        },
      },
    }, '0'],
    ['EmailSubmission/set', {
      accountId,
      create: {
        sub: {
          emailId: '#key',
          identityId: identity.id,
          envelope: { mailFrom: { email: identity.email }, rcptTo: [{ email: to }] },
        },
      },
      onSuccessDestroyEmail: ['#sub'],
    }, '1'],
  ], SUBMISSION_USING);

  const created = requireMethodResult(res, '0');
  const notCreated = (created.notCreated as Record<string, { type?: string; description?: string }> | undefined)?.key;
  if (notCreated) throw new Error(notCreated.description || notCreated.type || 'The message could not be made');
  const submission = res.methodResponses.find(([name, , callId]) => callId === '1' && name === 'EmailSubmission/set');
  const subBody = submission?.[1] as { created?: Record<string, unknown>; notCreated?: Record<string, { type?: string; description?: string }> } | undefined;
  if (!subBody?.created?.sub) {
    const err = subBody?.notCreated?.sub;
    const draftId = (created.created as Record<string, { id?: string }> | undefined)?.key?.id;
    if (draftId) {
      await jmapClient.request([['Email/set', { accountId, destroy: [draftId] }, '0']]).catch(() => undefined);
    }
    throw new Error(err?.description || err?.type || 'The message was not sent');
  }
}
