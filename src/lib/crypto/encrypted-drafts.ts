// The encrypted draft format the app and the webmail's Encryption plugin
// share (rootiest-wks docs/encrypted-drafts.md, rootiest/rootiest-wks#18):
// the draft's one text/plain body is an armored OpenPGP message marked
// `Comment: Rootiest encrypted draft`, holding a JSON payload with the bodies
// and the clear names of the attachments; each attachment is a part named
// `<32 hex>.pgp` holding a binary OpenPGP message of the file. Everything is
// encrypted to the member's own key and not signed, so saving needs no
// unlocked key. The test vectors are in __tests__/fixtures/encrypted-drafts/.
//
// Only the format lives here; what one composer has encrypted is in
// draft-sealer.ts.

import type * as OpenPgp from 'openpgp';
import { loadOpenPgp } from './openpgp-module';
import { randomBytes } from '../random';


// ╭──────────────────────────────────────────────────────────╮
// │                        The format                        │
// ╰──────────────────────────────────────────────────────────╯

/** The armor comment that marks an encrypted draft. */
export const DRAFT_MARKER = 'Rootiest encrypted draft';
export const PAYLOAD_TYPE = 'rootiest-draft';
export const PAYLOAD_VERSION = 1;
/** The type of every attachment part. */
export const PART_TYPE = 'application/octet-stream';

const PART_NAME = /^[0-9a-f]{32}\.pgp$/;
const ARMOR_BEGIN = '-----BEGIN PGP MESSAGE-----';
const ARMOR_END = '-----END PGP MESSAGE-----';
const WRITE_CONFIG = { showComment: true, commentString: DRAFT_MARKER };

export interface DraftAttachmentEntry {
  /** The name of the draft part that holds it. */
  part: string;
  name: string;
  type: string;
  /** Size in bytes, before encryption. */
  size: number;
  disposition: 'attachment' | 'inline';
  /** Content-ID without angle brackets, for an inline image. */
  cid?: string;
}

export interface DraftPayload {
  type: typeof PAYLOAD_TYPE;
  version: number;
  text: string;
  html?: string;
  attachments: DraftAttachmentEntry[];
}

/** Why an encrypted draft can't be opened. */
export class DraftFormatError extends Error {
  constructor(public reason: 'newer-version' | 'not-a-payload' | 'no-key', message: string) {
    super(message);
    this.name = 'DraftFormatError';
  }
}

/** Is `text` (a draft's text body) an encrypted draft? Reads only the armor headers. */
export function isEncryptedDraftBody(text: string | null | undefined): boolean {
  if (typeof text !== 'string') return false;
  const body = text.trim();
  if (!body.startsWith(ARMOR_BEGIN) || !body.endsWith(ARMOR_END)) return false;
  if (body.indexOf(ARMOR_BEGIN, 1) !== -1) return false;
  for (const line of body.split(/\r?\n/).slice(1)) {
    const header = line.trim();
    if (!header) break;
    if (header === `Comment: ${DRAFT_MARKER}`) return true;
  }
  return false;
}

/** A new attachment part name: 128 random bits as hex, then `.pgp`. */
export function newPartName(): string {
  return `${Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('')}.pgp`;
}

export function isPartName(name: string | null | undefined): boolean {
  return typeof name === 'string' && PART_NAME.test(name);
}

/**
 * The payload from decrypted bytes. Throws DraftFormatError for anything
 * that isn't a version 1 payload: a newer version is left to a newer client.
 */
export function parseDraftPayload(bytes: Uint8Array): DraftPayload {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new DraftFormatError('not-a-payload', 'This encrypted draft can\'t be read.');
  }
  const o = value as Record<string, unknown>;
  if (!o || typeof o !== 'object' || Array.isArray(o) || o.type !== PAYLOAD_TYPE || !Number.isInteger(o.version)) {
    throw new DraftFormatError('not-a-payload', 'This encrypted draft can\'t be read.');
  }
  if ((o.version as number) > PAYLOAD_VERSION) {
    throw new DraftFormatError('newer-version', 'This draft was saved by a newer version of the app or the webmail. Update it to open the draft.');
  }
  if (o.version !== PAYLOAD_VERSION || typeof o.text !== 'string' || (o.html !== undefined && typeof o.html !== 'string') || !Array.isArray(o.attachments)) {
    throw new DraftFormatError('not-a-payload', 'This encrypted draft can\'t be read.');
  }
  const attachments: DraftAttachmentEntry[] = [];
  for (const raw of o.attachments as unknown[]) {
    const a = raw as Record<string, unknown>;
    if (!a || typeof a !== 'object' || typeof a.part !== 'string' || typeof a.name !== 'string' || typeof a.type !== 'string') {
      throw new DraftFormatError('not-a-payload', 'This encrypted draft can\'t be read.');
    }
    attachments.push({
      part: a.part,
      name: a.name,
      type: a.type,
      size: typeof a.size === 'number' ? a.size : 0,
      disposition: a.disposition === 'inline' ? 'inline' : 'attachment',
      ...(typeof a.cid === 'string' && a.cid ? { cid: a.cid } : {}),
    });
  }
  return {
    type: PAYLOAD_TYPE,
    version: PAYLOAD_VERSION,
    text: o.text as string,
    ...(typeof o.html === 'string' ? { html: o.html } : {}),
    attachments,
  };
}

/** The payload as it is written: the format's fields only, in its order. */
export function serializeDraftPayload(payload: Omit<DraftPayload, 'type' | 'version'>): string {
  return JSON.stringify({
    type: PAYLOAD_TYPE,
    version: PAYLOAD_VERSION,
    text: payload.text,
    ...(payload.html !== undefined ? { html: payload.html } : {}),
    attachments: payload.attachments.map((a) => ({
      part: a.part,
      name: a.name,
      type: a.type,
      size: a.size,
      disposition: a.disposition,
      ...(a.disposition === 'inline' && a.cid ? { cid: a.cid } : {}),
    })),
  });
}

// ╭──────────────────────────────────────────────────────────╮
// │                  Encrypting, decrypting                  │
// ╰──────────────────────────────────────────────────────────╯

async function publicKeyOf(armored: string): Promise<OpenPgp.PublicKey> {
  const openpgp = await loadOpenPgp();
  const key = await openpgp.readKey({ armoredKey: armored });
  return key.isPrivate() ? (key as OpenPgp.PrivateKey).toPublic() : key;
}

/** The draft's text body: the payload encrypted to `publicKey`, armored, with the marker. */
export async function encryptDraftBody(payload: Omit<DraftPayload, 'type' | 'version'>, publicKey: string): Promise<string> {
  const openpgp = await loadOpenPgp();
  return openpgp.encrypt({
    message: await openpgp.createMessage({ binary: new TextEncoder().encode(serializeDraftPayload(payload)), format: 'binary' }),
    encryptionKeys: await publicKeyOf(publicKey),
    format: 'armored',
    config: WRITE_CONFIG,
  });
}

/** An attachment part's content: `bytes` encrypted to `publicKey`, binary. */
export async function encryptDraftAttachment(bytes: Uint8Array, publicKey: string): Promise<Uint8Array> {
  const openpgp = await loadOpenPgp();
  return openpgp.encrypt({
    message: await openpgp.createMessage({ binary: bytes, format: 'binary' }),
    encryptionKeys: await publicKeyOf(publicKey),
    format: 'binary',
    config: WRITE_CONFIG,
  }) as Promise<Uint8Array>;
}

async function decryptWith(message: OpenPgp.Message<OpenPgp.MaybeStream<Uint8Array>>, keys: OpenPgp.PrivateKey[]): Promise<Uint8Array> {
  const openpgp = await loadOpenPgp();
  if (keys.length === 0) throw new DraftFormatError('no-key', 'Unlock your key to open this draft.');
  try {
    const { data } = await openpgp.decrypt({ message, decryptionKeys: keys, format: 'binary' });
    return data as Uint8Array;
  } catch {
    throw new DraftFormatError('no-key', 'None of your keys opens this draft.');
  }
}

/** Decrypt and check a draft's text body with the member's unlocked keys. */
export async function decryptDraftBody(armored: string, keys: OpenPgp.PrivateKey[]): Promise<DraftPayload> {
  const openpgp = await loadOpenPgp();
  if (!isEncryptedDraftBody(armored)) throw new DraftFormatError('not-a-payload', 'This is not an encrypted draft.');
  const message = await openpgp.readMessage({ armoredMessage: armored.trim() });
  return parseDraftPayload(await decryptWith(message, keys));
}

/** Decrypt an attachment part's content. */
export async function decryptDraftAttachment(bytes: Uint8Array, keys: OpenPgp.PrivateKey[]): Promise<Uint8Array> {
  const openpgp = await loadOpenPgp();
  return decryptWith(await openpgp.readMessage({ binaryMessage: bytes }), keys);
}

// ╭──────────────────────────────────────────────────────────╮
// │                Recognising an encrypted part             │
// ╰──────────────────────────────────────────────────────────╯

/** The encryption subkey IDs (16 upper-case hex digits) of an armored key. */
export async function encryptionKeyIds(armored: string): Promise<string[]> {
  const openpgp = await loadOpenPgp();
  const key = await openpgp.readKey({ armoredKey: armored });
  const ids = key.getSubkeys().map((s) => s.getKeyID().toHex().toUpperCase());
  return ids.length ? ids : [key.getKeyID().toHex().toUpperCase()];
}

/**
 * The key ID of the first packet when `bytes` start with a version 3
 * public-key encrypted session key packet (an OpenPGP message for that
 * key), or null. Reads a dozen bytes.
 */
export function sessionKeyIdOf(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  const first = bytes[0];
  let tag: number;
  let offset: number;
  if ((first & 0xc0) === 0xc0) {
    // New format: tag in the low six bits, then a one-, two- or five-octet length.
    tag = first & 0x3f;
    const l = bytes[1];
    offset = l < 192 ? 2 : l < 224 ? 3 : l === 255 ? 6 : -1;
  } else if ((first & 0xc0) === 0x80) {
    // Old format: tag in bits 2-5, the length type in the low two bits.
    tag = (first >> 2) & 0x0f;
    const lengthType = first & 0x03;
    offset = lengthType === 0 ? 2 : lengthType === 1 ? 3 : lengthType === 2 ? 5 : -1;
  } else {
    return null;
  }
  if (tag !== 1 || offset < 0 || bytes.length < offset + 9 || bytes[offset] !== 3) return null;
  return Array.from(bytes.subarray(offset + 1, offset + 9), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Is `bytes` an OpenPGP message for one of `keyIds` (an attachment already encrypted)? */
export function isEncryptedFor(bytes: Uint8Array, keyIds: string[]): boolean {
  const id = sessionKeyIdOf(bytes);
  return !!id && keyIds.includes(id);
}
