// Member API for Rootiest Share links (POST https://webmail.rootiest.dev/api/rootiest-share/shares).
// Sent with the member's Bearer token like calendar-key-server.ts, using
// secureFetch with deadlines and login-switch guards so an account switch
// mid-request never mixes accounts.

import { jmapClient, REQUEST_TIMEOUT_MS, SessionSupersededError, type RequestLogin } from './jmap-client';
import { serverBackupAvailable } from './key-backup-server';
import { secureFetch } from '../lib/client-cert';
import { ROOTIEST_SHARE_LINKS_URL } from '../lib/rootiest';

/** `create` copies up to 250 MB on the server, so allow 3 minutes. */
export const SHARE_CREATE_TIMEOUT_MS = 180_000;
export const SHARE_REQUEST_TIMEOUT_MS = REQUEST_TIMEOUT_MS;

export type ExpiryDays = 1 | 7 | 30 | 90;

export interface ShareLinkFile {
  name: string;
  size: number;
}

export interface ShareLink {
  id: string;
  url: string;
  title: string;
  files: ShareLinkFile[];
  size: number;
  created: string;
  expires: string;
  hasPassword: boolean;
  maxDownloads: number | null;
  downloads: number;
}

export interface ShareLinkUsage {
  used: number;
  limit: number;
  maxShare: number;
}

export interface ListShareLinksResponse {
  shares: ShareLink[];
  usage: ShareLinkUsage;
}

export interface CreateShareLinkInput {
  fileIds: string[];
  title?: string;
  expiresDays?: ExpiryDays;
  password?: string;
  maxDownloads?: number;
}

export interface UpdateShareLinkInput {
  id: string;
  expiresDays?: ExpiryDays;
  password?: string | null;
  maxDownloads?: number | null;
}

export interface ShareRequestOptions {
  signal?: AbortSignal;
}

export const SHARE_ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'not_found',
  'is_folder',
  'share_limit',
  'share_too_large',
  'quota',
  'rate_limited',
  'mail_server',
  'server_full',
] as const;

export type ShareContractErrorCode = (typeof SHARE_ERROR_CODES)[number];
export type ShareServerErrorCode =
  | ShareContractErrorCode
  | 'timeout'
  | 'unreachable'
  | 'aborted'
  | `http_${number}`;

/**
 * The share service refused or failed. `code` is the contract error code,
 * `timeout`, `unreachable`, `aborted`, or `http_<status>`. Never embeds
 * links, passwords, or file names.
 */
export class ShareLinksServerError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ShareServerErrorCode | string,
  ) {
    super(`Share links service: ${code}`);
    this.name = 'ShareLinksServerError';
  }
}

/** Can this account create and manage share links? Same eligibility as key backup (Rootiest build, Rootiest server, token sign-in). */
export function shareLinksServerAvailable(): boolean {
  return serverBackupAvailable();
}

type Doc = Record<string, unknown> | null;

function sameLogin(a: RequestLogin | null, b: RequestLogin | null): boolean {
  if (!a || !b) return !a && !b;
  return a.serverUrl === b.serverUrl && a.username === b.username;
}

function assertLogin(login: RequestLogin | null): void {
  if (!sameLogin(jmapClient.login, login)) throw new SessionSupersededError();
}

async function timedSecureFetch(
  body: string,
  authorization: string,
  timeoutMs: number,
  externalSignal?: AbortSignal,
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new ShareLinksServerError(0, 'aborted');
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const onAbort = () => controller?.abort();
  if (controller && externalSignal) {
    externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller?.abort();
  }, timeoutMs);

  try {
    return await secureFetch(ROOTIEST_SHARE_LINKS_URL, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body,
      ...(controller ? { signal: controller.signal } : {}),
      timeoutMs,
    });
  } catch (err) {
    if (err instanceof SessionSupersededError) throw err;
    if (timedOut) throw new ShareLinksServerError(0, 'timeout');
    if (externalSignal?.aborted || (err as { name?: string })?.name === 'AbortError') {
      throw new ShareLinksServerError(0, 'aborted');
    }
    throw new ShareLinksServerError(0, 'unreachable');
  } finally {
    clearTimeout(timer);
    if (controller && externalSignal) {
      externalSignal.removeEventListener('abort', onAbort);
    }
  }
}

async function call(
  payload: Record<string, unknown>,
  timeoutMs: number,
  options?: ShareRequestOptions,
): Promise<{ status: number; doc: Doc }> {
  const login = jmapClient.login;
  if (!login) throw new ShareLinksServerError(401, 'unauthorized');

  let authorization: string;
  try {
    await jmapClient.ensureFreshToken();
    assertLogin(login);
    authorization = jmapClient.authHeaderFor(login);
  } catch (err) {
    if (err instanceof SessionSupersededError) throw err;
    throw new ShareLinksServerError(0, 'unreachable');
  }

  const serialized = JSON.stringify(payload);
  let res = await timedSecureFetch(serialized, authorization, timeoutMs, options?.signal);
  assertLogin(login);

  if (res.status === 401 && !options?.signal?.aborted && typeof jmapClient.forceRefreshToken === 'function') {
    let refreshed = false;
    try {
      refreshed = await jmapClient.forceRefreshToken(login);
    } catch (err) {
      if (err instanceof SessionSupersededError) throw err;
      refreshed = false;
    }
    assertLogin(login);
    if (refreshed) {
      const freshAuth = jmapClient.authHeaderFor(login);
      res = await timedSecureFetch(serialized, freshAuth, timeoutMs, options?.signal);
      assertLogin(login);
    }
  }

  const text = await res.text().catch(() => '');
  let doc: Doc = null;
  try {
    const parsed = text ? JSON.parse(text) : null;
    doc = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { status: res.status, doc };
}

function fail(status: number, doc: Doc): never {
  const code = typeof doc?.error === 'string' && doc.error ? doc.error : `http_${status}`;
  throw new ShareLinksServerError(status, code);
}

function isShareFile(value: unknown): value is ShareLinkFile {
  if (!value || typeof value !== 'object') return false;
  const f = value as Record<string, unknown>;
  return typeof f.name === 'string' && typeof f.size === 'number';
}

function isShareLink(value: unknown): value is ShareLink {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.id === 'string'
    && typeof s.url === 'string'
    && typeof s.title === 'string'
    && Array.isArray(s.files)
    && s.files.every(isShareFile)
    && typeof s.size === 'number'
    && typeof s.created === 'string'
    && typeof s.expires === 'string'
    && typeof s.hasPassword === 'boolean'
    && (s.maxDownloads === null || typeof s.maxDownloads === 'number')
    && typeof s.downloads === 'number'
  );
}

function isShareUsage(value: unknown): value is ShareLinkUsage {
  if (!value || typeof value !== 'object') return false;
  const u = value as Record<string, unknown>;
  return typeof u.used === 'number' && typeof u.limit === 'number' && typeof u.maxShare === 'number';
}

export async function createShareLink(
  input: CreateShareLinkInput,
  options?: ShareRequestOptions,
): Promise<ShareLink> {
  const payload: Record<string, unknown> = {
    action: 'create',
    fileIds: input.fileIds,
    expiresDays: input.expiresDays ?? 30,
  };
  if (input.title !== undefined && input.title !== '') payload.title = input.title;
  if (input.password !== undefined && input.password !== '') payload.password = input.password;
  if (input.maxDownloads !== undefined) payload.maxDownloads = input.maxDownloads;

  const { status, doc } = await call(payload, SHARE_CREATE_TIMEOUT_MS, options);
  if ((status !== 201 && status !== 200) || !isShareLink(doc?.share)) fail(status, doc);
  return doc.share;
}

export async function listShareLinks(options?: ShareRequestOptions): Promise<ListShareLinksResponse> {
  const { status, doc } = await call({ action: 'list' }, SHARE_REQUEST_TIMEOUT_MS, options);
  if (status !== 200 || !Array.isArray(doc?.shares) || !doc.shares.every(isShareLink) || !isShareUsage(doc?.usage)) {
    fail(status, doc);
  }
  return { shares: doc.shares, usage: doc.usage };
}

export async function updateShareLink(
  input: UpdateShareLinkInput,
  options?: ShareRequestOptions,
): Promise<ShareLink> {
  const payload: Record<string, unknown> = {
    action: 'update',
    id: input.id,
  };
  if (input.expiresDays !== undefined) payload.expiresDays = input.expiresDays;
  if (input.password !== undefined) payload.password = input.password;
  if (input.maxDownloads !== undefined) payload.maxDownloads = input.maxDownloads;

  const { status, doc } = await call(payload, SHARE_REQUEST_TIMEOUT_MS, options);
  if (status !== 200 || !isShareLink(doc?.share)) fail(status, doc);
  return doc.share;
}

export async function revokeShareLink(id: string, options?: ShareRequestOptions): Promise<void> {
  const { status, doc } = await call({ action: 'revoke', id }, SHARE_REQUEST_TIMEOUT_MS, options);
  if (status !== 200) fail(status, doc);
}
