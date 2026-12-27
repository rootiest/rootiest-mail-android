// Pure rules, formatting, validation, and error wording for "Share by link",
// matching the webmail plugin (rootiest-share, webmail-plugin/).

import { isCrossAccountId, isFolder, isSymlink } from '../api/files';
import {
  ShareLinksServerError,
  type ExpiryDays,
  type ShareLink,
} from '../api/share-links-server';
import type { FileNode } from '../api/types';
import type { TranslateFn } from '../stores/locale-store';
import { intlLocale } from './intl-locale';

export const EXPIRY_DAY_OPTIONS: readonly ExpiryDays[] = [1, 7, 30, 90];
export const DEFAULT_EXPIRY_DAYS: ExpiryDays = 30;
export const MAX_SHARE_FILES = 50;
export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 200;
export const MIN_MAX_DOWNLOADS = 1;
export const MAX_MAX_DOWNLOADS = 10_000;

export type ShareCandidateNode = Pick<FileNode, 'id' | 'nodeType' | 'blobId' | 'isShared'> & {
  trash?: unknown;
};

const UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** Whether a single node is an own, non-trashed file (not a folder or symlink). */
export function isOwnShareableFile(node: ShareCandidateNode): boolean {
  if (node.trash != null) return false;
  if (node.isShared || isCrossAccountId(node.id)) return false;
  if (isFolder(node) || isSymlink(node)) return false;
  return true;
}

/**
 * Whether "Share by link" should appear for `nodes` in the current account
 * and app flavor.
 */
export function canShareFilesByLink(
  nodes: ReadonlyArray<ShareCandidateNode>,
  available: boolean,
): boolean {
  if (!available || nodes.length === 0) return false;
  return nodes.every(isOwnShareableFile);
}

/** Format byte counts using SI units (1000-based) to match the service's 250 MB / 5 GB limits. */
export function formatShareBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1000 && unitIndex < UNITS.length - 1) {
    value /= 1000;
    unitIndex += 1;
  }
  if (unitIndex === 0) return `${Math.round(value)} B`;
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, '');
  return `${text} ${UNITS[unitIndex]}`;
}

export function formatShareExpiryDate(iso: string, locale?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function shareDisplayTitle(share: Pick<ShareLink, 'title' | 'files'>): string {
  const title = share.title.trim();
  if (title) return title;
  return share.files.map((f) => f.name).join(', ');
}

export function validateShareFiles(
  nodes: ReadonlyArray<ShareCandidateNode>,
  t: TranslateFn,
): string | null {
  if (nodes.length === 0) {
    return t('files.share_links.validation_no_files', 'Choose at least one file to share.');
  }
  if (nodes.some((n) => n.isShared || isCrossAccountId(n.id))) {
    return t(
      'files.share_links.validation_not_own_file',
      'You can only share your own files by link. Save a copy to your Files first.',
    );
  }
  if (nodes.some((n) => isFolder(n) || isSymlink(n))) {
    return t('files.share_links.error_is_folder', "Folders can't be shared yet. Choose the files inside it.");
  }
  if (nodes.length > MAX_SHARE_FILES) {
    return t('files.share_links.validation_too_many_files', 'You can share up to 50 files in one link.');
  }
  return null;
}

export function validateOptionalSharePassword(value: string, t: TranslateFn): string | null {
  if (value.length === 0) return null;
  if (value.length < MIN_PASSWORD_LENGTH || value.length > MAX_PASSWORD_LENGTH) {
    return t(
      'files.share_links.validation_password_length',
      'Password must be between 4 and 200 characters.',
    );
  }
  return null;
}

export function validateRequiredSharePassword(value: string, t: TranslateFn): string | null {
  if (value.length < MIN_PASSWORD_LENGTH || value.length > MAX_PASSWORD_LENGTH) {
    return t(
      'files.share_links.validation_password_required',
      'Enter a password between 4 and 200 characters.',
    );
  }
  return null;
}

export function parseShareMaxDownloads(
  raw: string,
  t: TranslateFn,
): { valid: true; value?: number } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { valid: true };
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      error: t(
        'files.share_links.validation_max_downloads',
        'Download limit must be a whole number from 1 to 10,000.',
      ),
    };
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < MIN_MAX_DOWNLOADS || num > MAX_MAX_DOWNLOADS) {
    return {
      valid: false,
      error: t(
        'files.share_links.validation_max_downloads',
        'Download limit must be a whole number from 1 to 10,000.',
      ),
    };
  }
  return { valid: true, value: num };
}

export function expiryOptionLabel(days: ExpiryDays, t: TranslateFn): string {
  switch (days) {
    case 1:
      return t('files.share_links.expiry_1', '1 day');
    case 7:
      return t('files.share_links.expiry_7', '7 days');
    case 30:
      return t('files.share_links.expiry_30', '30 days');
    case 90:
      return t('files.share_links.expiry_90', '90 days');
  }
}

export function shareErrorMessage(error: unknown, t: TranslateFn): string {
  const code = error instanceof ShareLinksServerError ? error.code : undefined;
  switch (code) {
    case 'bad_request':
      return t('files.share_links.error_bad_request', 'Please check what you entered and try again.');
    case 'unauthorized':
      return t('files.share_links.error_unauthorized', 'Your session has ended. Sign in again and try once more.');
    case 'not_found':
      return t(
        'files.share_links.error_not_found',
        'Those files or that link could not be found. Refresh and try again.',
      );
    case 'is_folder':
      return t('files.share_links.error_is_folder', "Folders can't be shared yet. Choose the files inside it.");
    case 'share_limit':
      return t(
        'files.share_links.error_share_limit',
        'You have reached the 200-link limit. Stop sharing an older link and try again.',
      );
    case 'share_too_large':
      return t(
        'files.share_links.error_share_too_large',
        'These files are over the 250 MB limit for one link.',
      );
    case 'quota':
      return t(
        'files.share_links.error_quota',
        'You have reached your 5 GB sharing limit. Stop sharing an older link to free up space.',
      );
    case 'rate_limited':
      return t(
        'files.share_links.error_rate_limited',
        'Too many requests right now. Wait a minute and try again.',
      );
    case 'mail_server':
      return t(
        'files.share_links.error_mail_server',
        'The mail server could not be reached. Please try again in a moment.',
      );
    case 'server_full':
      return t(
        'files.share_links.error_server_full',
        'The sharing service is low on storage. Please try again later.',
      );
    case 'timeout':
    case 'unreachable':
    default:
      return t('files.share_links.error_unknown', "That didn't work. Please try again in a moment.");
  }
}
