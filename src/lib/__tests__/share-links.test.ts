import { describe, it, expect } from 'vitest';
import {
  canShareFilesByLink,
  formatShareBytes,
  formatShareExpiryDate,
  parseShareMaxDownloads,
  shareDisplayTitle,
  shareErrorMessage,
  validateOptionalSharePassword,
  validateRequiredSharePassword,
  validateShareFiles,
  type ShareCandidateNode,
} from '../share-links';
import { SHARE_ERROR_CODES, ShareLinksServerError } from '../../api/share-links-server';
import type { TranslateFn } from '../../stores/locale-store';

const t: TranslateFn = (_key, fallback, params) => {
  let out = fallback ?? _key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return out;
};

const ownFile = (id = 'f1'): ShareCandidateNode => ({
  id,
  nodeType: 'file',
  blobId: `blob-${id}`,
  isShared: false,
});

const ownFolder = (id = 'd1'): ShareCandidateNode => ({
  id,
  nodeType: 'directory',
  blobId: null,
  isShared: false,
});

const legacyFolder = (id = 'd2'): ShareCandidateNode => ({
  id,
  blobId: null,
  isShared: false,
});

const ownSymlink = (id = 's1'): ShareCandidateNode => ({
  id,
  nodeType: 'symlink',
  blobId: null,
  isShared: false,
});

const sharedAccountFile = (id = 'acc-2:f9', isShared = true): ShareCandidateNode => ({
  id,
  nodeType: 'file',
  blobId: 'blob-shared',
  isShared,
});

describe('canShareFilesByLink visibility rule', () => {
  it('shows for a single own file when available', () => {
    expect(canShareFilesByLink([ownFile()], true)).toBe(true);
  });

  it('hides for folders and symlinks', () => {
    expect(canShareFilesByLink([ownFolder()], true)).toBe(false);
    expect(canShareFilesByLink([legacyFolder()], true)).toBe(false);
    expect(canShareFilesByLink([ownSymlink()], true)).toBe(false);
  });

  it('hides for files from a shared account', () => {
    expect(canShareFilesByLink([sharedAccountFile('acc-2:f1', true)], true)).toBe(false);
    expect(canShareFilesByLink([sharedAccountFile('acc-2:f1', false)], true)).toBe(false);
  });

  it('hides for trashed items and empty selections', () => {
    expect(canShareFilesByLink([{ ...ownFile(), trash: { batchId: 'b1' } }], true)).toBe(false);
    expect(canShareFilesByLink([], true)).toBe(false);
  });

  it('shows for several own files, and hides if any selected item is ineligible', () => {
    expect(canShareFilesByLink([ownFile('f1'), ownFile('f2')], true)).toBe(true);
    expect(canShareFilesByLink([ownFile('f1'), ownFolder()], true)).toBe(false);
    expect(canShareFilesByLink([ownFile('f1'), sharedAccountFile()], true)).toBe(false);
  });

  it('hides in other flavors or non-Rootiest accounts (available = false)', () => {
    expect(canShareFilesByLink([ownFile()], false)).toBe(false);
    expect(canShareFilesByLink([ownFile('f1'), ownFile('f2')], false)).toBe(false);
  });
});

describe('formatting', () => {
  it('formats byte sizes with SI units matching server limits', () => {
    expect(formatShareBytes(0)).toBe('0 B');
    expect(formatShareBytes(-5)).toBe('0 B');
    expect(formatShareBytes(Number.NaN)).toBe('0 B');
    expect(formatShareBytes(512)).toBe('512 B');
    expect(formatShareBytes(1500)).toBe('1.5 KB');
    expect(formatShareBytes(250_000_000)).toBe('250 MB');
    expect(formatShareBytes(5_000_000_000)).toBe('5 GB');
  });

  it('formats expiry dates and falls back cleanly on invalid strings', () => {
    const formatted = formatShareExpiryDate('2027-01-15T12:00:00Z', 'en');
    expect(formatted).toContain('2027');
    expect(formatted).toContain('15');
    expect(formatShareExpiryDate('not-a-date', 'en')).toBe('not-a-date');
  });

  it('derives display title from title or file names', () => {
    expect(shareDisplayTitle({ title: '  My Bundle ', files: [{ name: 'a.txt', size: 1 }] })).toBe('My Bundle');
    expect(
      shareDisplayTitle({
        title: '   ',
        files: [
          { name: 'a.txt', size: 1 },
          { name: 'b.pdf', size: 2 },
        ],
      }),
    ).toBe('a.txt, b.pdf');
  });
});

describe('validation', () => {
  it('validates file selection counts and ownership', () => {
    expect(validateShareFiles([], t)).toBe('Choose at least one file to share.');
    expect(validateShareFiles([sharedAccountFile()], t)).toBe(
      'You can only share your own files by link. Save a copy to your Files first.',
    );
    expect(validateShareFiles([ownFolder()], t)).toBe(
      "Folders can't be shared yet. Choose the files inside it.",
    );
    const fiftyOne = Array.from({ length: 51 }, (_, i) => ownFile(`f${i}`));
    expect(validateShareFiles(fiftyOne, t)).toBe('You can share up to 50 files in one link.');
    expect(validateShareFiles([ownFile('f1'), ownFile('f2')], t)).toBeNull();
  });

  it('validates optional and required passwords (4 to 200 chars)', () => {
    expect(validateOptionalSharePassword('', t)).toBeNull();
    expect(validateOptionalSharePassword('abc', t)).toBe('Password must be between 4 and 200 characters.');
    expect(validateOptionalSharePassword('abcd', t)).toBeNull();
    expect(validateOptionalSharePassword('x'.repeat(201), t)).toBe(
      'Password must be between 4 and 200 characters.',
    );

    expect(validateRequiredSharePassword('', t)).toBe('Enter a password between 4 and 200 characters.');
    expect(validateRequiredSharePassword('abc', t)).toBe('Enter a password between 4 and 200 characters.');
    expect(validateRequiredSharePassword('abcd', t)).toBeNull();
    expect(validateRequiredSharePassword('x'.repeat(201), t)).toBe(
      'Enter a password between 4 and 200 characters.',
    );
  });

  it('parses download limit (blank or whole number 1..10000)', () => {
    expect(parseShareMaxDownloads('', t)).toEqual({ valid: true });
    expect(parseShareMaxDownloads('   ', t)).toEqual({ valid: true });
    expect(parseShareMaxDownloads('1', t)).toEqual({ valid: true, value: 1 });
    expect(parseShareMaxDownloads('10000', t)).toEqual({ valid: true, value: 10000 });
    expect(parseShareMaxDownloads('0', t)).toEqual({
      valid: false,
      error: 'Download limit must be a whole number from 1 to 10,000.',
    });
    expect(parseShareMaxDownloads('10001', t)).toEqual({
      valid: false,
      error: 'Download limit must be a whole number from 1 to 10,000.',
    });
    expect(parseShareMaxDownloads('3.5', t)).toEqual({
      valid: false,
      error: 'Download limit must be a whole number from 1 to 10,000.',
    });
    expect(parseShareMaxDownloads('abc', t)).toEqual({
      valid: false,
      error: 'Download limit must be a whole number from 1 to 10,000.',
    });
  });

  it('maps every contract error code and fallback errors to friendly copy', () => {
    for (const code of SHARE_ERROR_CODES) {
      const msg = shareErrorMessage(new ShareLinksServerError(400, code), t);
      expect(msg.length).toBeGreaterThan(0);
      expect(msg).not.toBe("That didn't work. Please try again in a moment.");
    }
    expect(shareErrorMessage(new ShareLinksServerError(0, 'timeout'), t)).toBe(
      "That didn't work. Please try again in a moment.",
    );
    expect(shareErrorMessage(new Error('boom'), t)).toBe(
      "That didn't work. Please try again in a moment.",
    );
  });
});
