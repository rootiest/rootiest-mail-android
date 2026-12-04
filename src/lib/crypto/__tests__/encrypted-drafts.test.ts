// Encrypted drafts (rootiest-wks docs/encrypted-drafts.md, #18). The
// fixtures are that repository's test vectors
// (tests/vectors/encrypted-drafts/), written by openpgp 6.3.2 and checked
// there with GnuPG; the webmail's plugin tests the same files. The keys are
// the key backup vectors'.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import {
  DRAFT_MARKER,
  decryptDraftAttachment,
  decryptDraftBody,
  encryptDraftAttachment,
  encryptDraftBody,
  encryptionKeyIds,
  isEncryptedDraftBody,
  isEncryptedFor,
  isPartName,
  sessionKeyIdOf,
} from '../encrypted-drafts';
import { DraftSealer, openEncryptedDraft, type SealerIo } from '../draft-sealer';
import { initialDraftPartBlobState, liveBlobId, matchDraftParts, rebaseDraftPartBlobs, repointDraftPart } from '../../draft-part-blobs';
import type { OutgoingEmail } from '../../../api/email';
import type { Attachment } from '../../../api/types';

/** The composer's draft param, as far as opening one reads it. */
type DraftLike = { id?: string; textBody?: string; htmlBody?: string; attachments?: Attachment[] };

const DRAFTS = path.join(__dirname, 'fixtures', 'encrypted-drafts');
const BACKUPS = path.join(__dirname, 'fixtures', 'key-backup');
const draftFile = (name: string) => readFileSync(path.join(DRAFTS, name));

interface DraftVector {
  name: string;
  key: string;
  encrypted_to: string[];
  subject: string;
  body: string;
  payload: { type: string; version: number; text: string; html?: string; attachments: Array<{ part: string; name: string; type: string; size: number; disposition: string; cid?: string }> };
  parts: Array<{ part: string; file: string; sha256: string; size: number }>;
}
const vectors = JSON.parse(draftFile('vectors.json').toString()) as {
  marker: string;
  drafts: DraftVector[];
  refused: Array<{ file: string; key: string; reason: string }>;
};
const backups = JSON.parse(readFileSync(path.join(BACKUPS, 'vectors.json'), 'utf-8')).backups as Array<{ file: string; phrase: string }>;
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function keysOf(file: string): Promise<openpgp.PrivateKey[]> {
  const { phrase } = backups.find((b) => b.file === file)!;
  const keys = await openpgp.readPrivateKeys({ armoredKeys: readFileSync(path.join(BACKUPS, file), 'utf-8') });
  return Promise.all(keys.map((privateKey) => openpgp.decryptKey({ privateKey, passphrase: phrase })));
}

let alice: openpgp.PrivateKey;
let alicePublic: string;
let aliceIds: string[];

beforeAll(async () => {
  [alice] = await keysOf('one-key.asc');
  alicePublic = alice.toPublic().armor();
  aliceIds = await encryptionKeyIds(alicePublic);
});

describe('the shared vectors', () => {
  it('names the marker the app writes', () => {
    expect(vectors.marker).toBe(DRAFT_MARKER);
  });

  it('opens every draft to its payload, and its parts to their files', async () => {
    for (const draft of vectors.drafts) {
      const keys = await keysOf(draft.key);
      const body = draftFile(draft.body).toString();
      expect(isEncryptedDraftBody(body)).toBe(true);
      expect(await decryptDraftBody(body, keys)).toEqual(draft.payload);
      for (const part of draft.parts) {
        const sealed = new Uint8Array(draftFile(part.file));
        expect(isPartName(part.part)).toBe(true);
        expect(sessionKeyIdOf(sealed)).toBe(draft.encrypted_to[0]);
        const content = await decryptDraftAttachment(sealed, keys);
        expect(content.length).toBe(part.size);
        expect(sha256(content)).toBe(part.sha256);
      }
    }
  });

  it('refuses the refused bodies, each for its reason', async () => {
    for (const body of vectors.refused) {
      const text = draftFile(body.file).toString();
      if (body.reason === 'no-marker') {
        expect(isEncryptedDraftBody(text)).toBe(false);
        continue;
      }
      await expect(decryptDraftBody(text, await keysOf(body.key))).rejects.toMatchObject({ reason: body.reason });
    }
  });

  it('opens the html vector for the composer, with its inline image and Unicode name', async () => {
    const vector = vectors.drafts.find((d) => d.name === 'html-attachments')!;
    const draft: DraftLike = {
      id: 'v1',
      textBody: draftFile(vector.body).toString(),
      attachments: vector.parts.map((p, i) => ({ blobId: `part-${i}`, name: p.part, type: 'application/octet-stream', size: 999 })),
    };
    const opened = await openEncryptedDraft(draft, [alice]);
    expect(opened.missing).toBe(0);
    expect(opened.draft.textBody).toBe(vector.payload.text);
    expect(opened.draft.htmlBody).toBe(vector.payload.html);
    expect(opened.draft.attachments!.map((a) => [a.name, a.type, a.size, a.disposition, a.cid])).toEqual([
      ['Rapport annuel – 2026 (é).txt', 'text/plain', 70, 'attachment', undefined],
      ['chart.png', 'image/png', 70, 'inline', 'chart@rootiest'],
    ]);
    expect(opened.sealed.get('part-0')).toEqual({ part: vector.parts[0].part, sealedSize: 999, clearSize: 70 });
  });
});

describe('writing', () => {
  it('writes the marker and the format, encrypted to the key only and unsigned', async () => {
    const armored = await encryptDraftBody({ text: 'Hi', attachments: [] }, alicePublic);
    expect(armored).toMatch(/^-----BEGIN PGP MESSAGE-----\nComment: Rootiest encrypted draft\n/);
    const message = await openpgp.readMessage({ armoredMessage: armored });
    expect(message.getEncryptionKeyIDs().map((id) => id.toHex().toUpperCase())).toEqual(aliceIds);
    const { signatures, data } = await openpgp.decrypt({ message, decryptionKeys: alice, format: 'binary' });
    expect(signatures).toHaveLength(0);
    expect(JSON.parse(new TextDecoder().decode(data as Uint8Array))).toEqual({ type: 'rootiest-draft', version: 1, text: 'Hi', attachments: [] });

    const sealed = await encryptDraftAttachment(new Uint8Array([7, 8]), alicePublic);
    expect(isEncryptedFor(sealed, aliceIds)).toBe(true);
    expect(isEncryptedFor(new TextEncoder().encode('just a text file, not encrypted'), aliceIds)).toBe(false);
  });
});

describe('a composer\'s draft', () => {
  const REPORT = new TextEncoder().encode('quarterly numbers');

  function server() {
    const blobs = new Map<string, Uint8Array>();
    const uploads: Array<{ id: string; name: string; type: string }> = [];
    const io: SealerIo = {
      fetch: async (id) => {
        const b = blobs.get(id);
        if (!b) throw new Error(`blobNotFound ${id}`);
        return b;
      },
      upload: async (bytes, name, type) => {
        const id = `upload-${uploads.length + 1}`;
        blobs.set(id, bytes);
        uploads.push({ id, name, type });
        return id;
      },
    };
    return { blobs, uploads, io };
  }

  const outgoingWith = (attachments: OutgoingEmail['attachments']): OutgoingEmail => ({
    from: [{ email: 'alice@rootiest.org' }],
    to: [{ name: 'Bob', email: 'bob@rootiest.me' }],
    subject: 'Report',
    textBody: 'Hi Bob',
    htmlBody: '<div><p>Hi Bob</p></div>',
    attachments,
    keywords: ['$label:x'],
  });

  it('saves encrypted, encrypting a clear upload once, and follows it into each new version', async () => {
    const { blobs, uploads, io } = server();
    blobs.set('clear1', REPORT);
    const sealer = new DraftSealer();
    expect(sealer.encrypted).toBe(false);
    const keys = { publicKey: alicePublic, ownKeyIds: aliceIds };

    // The first save: the clear upload is encrypted and uploaded again.
    let parts = initialDraftPartBlobState();
    const first = outgoingWith([{ blobId: liveBlobId(parts, 'clear1'), name: 'report.txt', type: 'text/plain', size: REPORT.length, disposition: 'attachment' }]);
    const sealed = await sealer.seal(first, keys, io);
    expect(sealer.encrypted).toBe(true);
    expect(uploads).toHaveLength(1);
    const [part] = sealed.outgoing.attachments!;
    expect(isPartName(part.name)).toBe(true);
    expect(part.type).toBe('application/octet-stream');
    expect(part.size).toBe(blobs.get(part.blobId)!.length);
    expect(sealed.replacements.get('clear1')).toBe(part.blobId);
    expect(sealed.outgoing.htmlBody).toBeUndefined();
    expect(sealed.outgoing.subject).toBe('Report');
    expect(sealed.outgoing.to).toEqual(first.to);
    expect(sealed.outgoing.keywords).toEqual(['$label:x']);
    const payload = await decryptDraftBody(sealed.outgoing.textBody!, [alice]);
    expect(payload).toEqual({
      type: 'rootiest-draft', version: 1, text: 'Hi Bob', html: '<div><p>Hi Bob</p></div>',
      attachments: [{ part: part.name, name: 'report.txt', type: 'text/plain', size: REPORT.length, disposition: 'attachment' }],
    });

    // The server keeps it as a part of the new version.
    for (const [from, to] of sealed.replacements) parts = repointDraftPart(parts, from, to);
    blobs.set('v1-part', blobs.get(part.blobId)!);
    const fresh = [{ blobId: 'v1-part', name: part.name, size: part.size }];
    parts = rebaseDraftPartBlobs(parts, sealed.outgoing.attachments!, fresh);
    sealer.moved(matchDraftParts(sealed.outgoing.attachments!, fresh));
    expect(liveBlobId(parts, 'clear1')).toBe('v1-part');

    // The second save reuses that part, under the same name, without uploading.
    const second = await sealer.seal(outgoingWith([{ blobId: liveBlobId(parts, 'clear1'), name: 'report.txt', type: 'text/plain', size: REPORT.length }]), keys, io);
    expect(uploads).toHaveLength(1);
    expect(second.outgoing.attachments![0]).toMatchObject({ blobId: 'v1-part', name: part.name });
    expect(second.replacements.size).toBe(0);

    // A message that goes out unencrypted gets a clear copy.
    const unsealed = await sealer.unsealForSend(outgoingWith([{ blobId: 'v1-part', name: 'report.txt', type: 'text/plain' }]), io, aliceIds, [alice]);
    const sent = unsealed.attachments![0];
    expect(sent.name).toBe('report.txt');
    expect(blobs.get(sent.blobId)).toEqual(REPORT);
  });

  it('opens what it saved, and stays encrypted', async () => {
    const { blobs, io } = server();
    blobs.set('clear1', REPORT);
    const saved = await new DraftSealer().seal(outgoingWith([
      { blobId: 'clear1', name: 'report.txt', type: 'text/plain', size: REPORT.length },
    ]), { publicKey: alicePublic, ownKeyIds: aliceIds }, io);
    const part = saved.outgoing.attachments![0];
    blobs.set('p0', blobs.get(part.blobId)!);
    const opened = await openEncryptedDraft<DraftLike>({
      id: 'd1',
      textBody: saved.outgoing.textBody,
      attachments: [{ blobId: 'p0', name: part.name, type: part.type, size: part.size }],
    }, [alice]);
    expect(opened.draft.htmlBody).toBe('<div><p>Hi Bob</p></div>');
    expect(opened.draft.attachments![0]).toMatchObject({ blobId: 'p0', name: 'report.txt', size: REPORT.length });

    const reopened = new DraftSealer(opened.sealed);
    expect(reopened.encrypted).toBe(true);
    expect(reopened.isSealed('p0')).toBe(true);
    const resaved = await reopened.seal(outgoingWith([{ blobId: 'p0', name: 'report.txt', type: 'text/plain', size: REPORT.length }]), { publicKey: alicePublic, ownKeyIds: aliceIds }, io);
    expect(resaved.outgoing.attachments![0]).toMatchObject({ blobId: 'p0', name: part.name, size: part.size });
    expect(await reopened.clearBytes(blobs.get('p0')!, aliceIds, [alice])).toEqual(REPORT);
  });

  it('leaves attachments that are not encrypted as they are when sending', async () => {
    const { blobs, uploads, io } = server();
    blobs.set('plain', REPORT);
    const out = await new DraftSealer().unsealForSend(outgoingWith([{ blobId: 'plain', name: 'a.txt', type: 'text/plain' }]), io, aliceIds, [alice]);
    expect(out.attachments![0].blobId).toBe('plain');
    expect(uploads).toHaveLength(0);
  });

  it('refuses a draft without the key that opens it', async () => {
    const vector = vectors.drafts.find((d) => d.name === 'replaced-key')!;
    await expect(openEncryptedDraft({ textBody: draftFile(vector.body).toString() }, [alice])).rejects.toMatchObject({ reason: 'no-key' });
    const bob = await keysOf('replaced-key.asc');
    expect((await openEncryptedDraft({ textBody: draftFile(vector.body).toString() }, bob)).draft.textBody).toBe(vector.payload.text);
  });
});
