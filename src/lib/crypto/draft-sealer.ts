// What one composer has encrypted of its draft (rootiest/rootiest-wks#18,
// format in encrypted-drafts.ts).
//
// A draft is saved encrypted while the message will be (Encrypt on with
// PGP, a key of the member's own for the From address, and a recipient with
// a key: with "Encrypt automatically" that is every recipient), once this
// composer saved an encrypted version or opened one (it never goes back to
// plain), and always with "Encrypt all drafts and attachments".
//
// Each attachment entry of the composer keeps the blob it was added with: an
// upload, or a part of the reopened draft. One that is not encrypted yet is
// read, encrypted and uploaded at the next save; the composer then points
// the entry at that copy (lib/draft-part-blobs), and after the save at the
// part of the new version, which `moved` follows. Sending decrypts them.

import type * as OpenPgp from 'openpgp';
import type { OutgoingAttachment, OutgoingEmail } from '../../api/email';
import {
  PART_TYPE,
  decryptDraftAttachment,
  decryptDraftBody,
  encryptDraftAttachment,
  encryptDraftBody,
  isEncryptedFor,
  newPartName,
  type DraftAttachmentEntry,
} from './encrypted-drafts';

/** The key drafts are encrypted to, and every own key's encryption subkey IDs. */
export interface SealerKeys {
  publicKey: string;
  ownKeyIds: string[];
}

export interface SealerIo {
  fetch(blobId: string): Promise<Uint8Array>;
  upload(bytes: Uint8Array, name: string, type: string): Promise<string>;
}

/** A blob known to be encrypted to the member. */
export interface SealedPart {
  /** The part name it keeps while it is in the draft. */
  part: string;
  /** Its size encrypted: the size of the draft part. */
  sealedSize: number;
  /** Its size before encryption, when known. */
  clearSize?: number;
}

export class DraftSealer {
  /** This composer saves encrypted drafts (sticky). */
  encrypted: boolean;
  private sealed = new Map<string, SealedPart>();
  private replaced = new Map<string, string>();
  private work = new Map<string, Promise<string>>();

  /** `opened`: the parts of an encrypted draft this composer was opened with. */
  constructor(opened?: Map<string, SealedPart>) {
    this.encrypted = !!opened;
    for (const [blobId, part] of opened ?? []) this.sealed.set(blobId, part);
  }

  /** Is `blobId` an attachment encrypted to the member (as far as this composer knows)? */
  isSealed(blobId: string): boolean {
    return this.sealed.has(blobId) || this.replaced.has(blobId);
  }

  /** Does `outgoing` carry attachments that must be decrypted to send it? */
  hasSealed(outgoing: Pick<OutgoingEmail, 'attachments'>): boolean {
    return (outgoing.attachments ?? []).some((a) => this.isSealed(a.blobId));
  }

  private sealedBlobFor(blobId: string, keys: SealerKeys, io: SealerIo): Promise<string> {
    const replacement = this.replaced.get(blobId);
    if (replacement) return Promise.resolve(replacement);
    if (this.sealed.has(blobId)) return Promise.resolve(blobId);
    const running = this.work.get(blobId);
    if (running) return running;
    const job = (async () => {
      const bytes = await io.fetch(blobId);
      if (isEncryptedFor(bytes, keys.ownKeyIds)) {
        this.sealed.set(blobId, { part: newPartName(), sealedSize: bytes.length });
        return blobId;
      }
      const part = newPartName();
      const sealed = await encryptDraftAttachment(bytes, keys.publicKey);
      const uploaded = await io.upload(sealed, part, PART_TYPE);
      this.sealed.set(uploaded, { part, sealedSize: sealed.length, clearSize: bytes.length });
      this.replaced.set(blobId, uploaded);
      return uploaded;
    })();
    this.work.set(blobId, job);
    job.then(() => this.work.delete(blobId), () => this.work.delete(blobId));
    return job;
  }

  /**
   * The draft as it is saved encrypted, and for each attachment encrypted
   * now, the blob it had → its encrypted copy.
   */
  async seal(outgoing: OutgoingEmail, keys: SealerKeys, io: SealerIo): Promise<{ outgoing: OutgoingEmail; replacements: Map<string, string> }> {
    this.encrypted = true;
    const attachments = outgoing.attachments ?? [];
    const blobIds = await Promise.all(attachments.map((a) => this.sealedBlobFor(a.blobId, keys, io)));
    const replacements = new Map<string, string>();
    const entries: DraftAttachmentEntry[] = [];
    const parts: OutgoingAttachment[] = [];
    attachments.forEach((a, i) => {
      const sealed = this.sealed.get(blobIds[i])!;
      if (blobIds[i] !== a.blobId) replacements.set(a.blobId, blobIds[i]);
      const inline = a.disposition === 'inline' && !!a.cid;
      entries.push({
        part: sealed.part,
        name: a.name || 'attachment',
        type: a.type || 'application/octet-stream',
        size: sealed.clearSize ?? a.size ?? 0,
        disposition: inline ? 'inline' : 'attachment',
        ...(inline ? { cid: a.cid } : {}),
      });
      parts.push({ blobId: blobIds[i], name: sealed.part, type: PART_TYPE, size: sealed.sealedSize, disposition: 'attachment' });
    });
    const html = outgoing.htmlBody || undefined;
    const body = await encryptDraftBody({ text: outgoing.textBody ?? '', ...(html !== undefined ? { html } : {}), attachments: entries }, keys.publicKey);
    return { outgoing: { ...outgoing, textBody: body, htmlBody: undefined, attachments: parts }, replacements };
  }

  /** `blobId` is a copy of the encrypted `from` (moved to another account). */
  adopt(blobId: string, from: string): string {
    const info = this.sealed.get(from);
    if (info) this.sealed.set(blobId, info);
    return blobId;
  }

  /** After a save: encrypted blob sent → the part of the version just created. */
  moved(pairs: Map<string, string>): void {
    for (const [sent, next] of pairs) {
      const info = this.sealed.get(sent);
      if (info && next !== sent) this.sealed.set(next, info);
    }
  }

  /** The clear content of `bytes` (blob `blobId`): decrypted when it is encrypted to the member. */
  async clearBytes(bytes: Uint8Array, ownKeyIds: string[], decryptionKeys: OpenPgp.PrivateKey[]): Promise<Uint8Array> {
    if (!isEncryptedFor(bytes, ownKeyIds)) return bytes;
    return decryptDraftAttachment(bytes, decryptionKeys);
  }

  /**
   * `outgoing` with each attachment encrypted to the member replaced by a
   * clear copy, uploaded, for a message that goes out unencrypted. Every
   * attachment is read: one added to an encrypted draft elsewhere may not
   * be known here.
   */
  async unsealForSend(outgoing: OutgoingEmail, io: SealerIo, ownKeyIds: string[], decryptionKeys: OpenPgp.PrivateKey[]): Promise<OutgoingEmail> {
    const attachments = await Promise.all((outgoing.attachments ?? []).map(async (a) => {
      const bytes = await io.fetch(this.replaced.get(a.blobId) ?? a.blobId);
      if (!isEncryptedFor(bytes, ownKeyIds)) return a;
      const clear = await decryptDraftAttachment(bytes, decryptionKeys);
      return { ...a, blobId: await io.upload(clear, a.name || 'attachment', a.type || 'application/octet-stream'), size: clear.length };
    }));
    return { ...outgoing, attachments };
  }
}

/** The composer's draft param with an encrypted draft's content in the clear. */
export interface OpenedDraft<D> {
  draft: D;
  /** The draft's encrypted parts, by blob ID, for the composer's DraftSealer. */
  sealed: Map<string, SealedPart>;
  /** Attachments the payload lists whose part is missing from the draft. */
  missing: number;
}

/**
 * Open an encrypted draft for the composer (its `draft` route param): the
 * bodies and the attachments' clear names, types and sizes from the
 * payload, each attachment still pointing at its encrypted part. Parts the
 * payload doesn't list stay as they are.
 */
export async function openEncryptedDraft<
  D extends { textBody?: string; htmlBody?: string; attachments?: Array<{ blobId?: string; name?: string; type?: string; size?: number; cid?: string; disposition?: string }> },
>(draft: D, decryptionKeys: OpenPgp.PrivateKey[]): Promise<OpenedDraft<D>> {
  const payload = await decryptDraftBody(draft.textBody ?? '', decryptionKeys);
  const parts = new Map((draft.attachments ?? []).filter((p) => p.name).map((p) => [p.name as string, p]));
  const listed = new Set(payload.attachments.map((a) => a.part));
  const sealed = new Map<string, SealedPart>();
  let missing = 0;
  type Part = NonNullable<D['attachments']>[number];
  const attachments: Part[] = [];
  for (const entry of payload.attachments) {
    const p = parts.get(entry.part);
    if (!p?.blobId) {
      missing++;
      continue;
    }
    sealed.set(p.blobId, { part: entry.part, sealedSize: p.size ?? 0, clearSize: entry.size });
    attachments.push({ ...p, name: entry.name, type: entry.type, size: entry.size, disposition: entry.disposition, cid: entry.cid } as Part);
  }
  for (const p of draft.attachments ?? []) {
    if (!p.name || !listed.has(p.name)) attachments.push(p as Part);
  }
  return {
    draft: { ...draft, textBody: payload.text, htmlBody: payload.html, attachments },
    sealed,
    missing,
  };
}
