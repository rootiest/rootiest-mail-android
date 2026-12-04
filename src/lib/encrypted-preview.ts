// Lists say that a message is encrypted in place of its preview: the server
// has none for PGP/MIME and S/MIME, and for a body that is one PGP block (an
// encrypted draft) its preview is the start of that block.

import type { Email } from '../api/types';

/** The list fetch asks for the Content-Type header: list rows have no `bodyStructure`. */
export const LIST_CONTENT_TYPE_PROPERTY = 'header:Content-Type';

const ARMORED = /^\s*-----BEGIN PGP MESSAGE-----/;

/** Whether `preview` is the start of a PGP block, not text to read. */
export function isArmoredPreview(preview: string | null | undefined): boolean {
  return !!preview && ARMORED.test(preview);
}

function contentTypeOf(email: Pick<Email, 'headers'>): string {
  const listed = (email as { [LIST_CONTENT_TYPE_PROPERTY]?: unknown })[LIST_CONTENT_TYPE_PROPERTY];
  if (typeof listed === 'string') return listed;
  return email.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
}

/** Whether a message, as a list or the reader holds it, is encrypted. */
export function isEncryptedEmail(email: Pick<Email, 'headers' | 'preview'>): boolean {
  if (isArmoredPreview(email.preview)) return true;
  const type = contentTypeOf(email).trim().toLowerCase();
  if (type.startsWith('multipart/encrypted')) return true;
  // The same type also carries signed S/MIME, which is not encrypted.
  return /^application\/(x-)?pkcs7-mime\b/.test(type) && /smime-type\s*=\s*"?(authenveloped|enveloped)-data/.test(type);
}
