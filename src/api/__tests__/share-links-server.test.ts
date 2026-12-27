import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hoisted = vi.hoisted(() => {
  const client = {
    serverUrl: 'https://mail.rootiest.dev' as string | null,
    username: 'member@rootiest.fyi' as string | null,
    usesBearerAuth: true,
    authHeader: 'Bearer member-token',
    get login() {
      if (!client.serverUrl || !client.username) return null;
      return { serverUrl: client.serverUrl, username: client.username };
    },
    authHeaderFor: vi.fn((login: { serverUrl: string; username: string } | null) => {
      if (!login || login.serverUrl !== client.serverUrl || login.username !== client.username) {
        throw new SupersededError();
      }
      return client.authHeader;
    }),
    ensureFreshToken: vi.fn(async () => undefined),
    forceRefreshToken: vi.fn(async () => false),
  };

  class SupersededError extends Error {
    constructor() {
      super('Session superseded');
      this.name = 'SessionSupersededError';
    }
  }

  return {
    client,
    SupersededError,
    secureFetch: vi.fn(),
    brand: { isRootiest: true },
  };
});

vi.mock('../jmap-client', () => ({
  jmapClient: hoisted.client,
  REQUEST_TIMEOUT_MS: 30_000,
  SessionSupersededError: hoisted.SupersededError,
}));

vi.mock('../../lib/client-cert', () => ({
  secureFetch: hoisted.secureFetch,
}));

vi.mock('../../lib/rootiest', async (orig) => ({
  ...(await orig<typeof import('../../lib/rootiest')>()),
  get isRootiest() {
    return hoisted.brand.isRootiest;
  },
}));

import {
  createShareLink,
  listShareLinks,
  revokeShareLink,
  SHARE_CREATE_TIMEOUT_MS,
  SHARE_ERROR_CODES,
  SHARE_REQUEST_TIMEOUT_MS,
  ShareLinksServerError,
  shareLinksServerAvailable,
  updateShareLink,
} from '../share-links-server';
import { ROOTIEST_SHARE_LINKS_URL } from '../../lib/rootiest';

const answer = (status: number, doc?: unknown) => ({
  status,
  text: async () => (doc === undefined ? '' : JSON.stringify(doc)),
});

const sentBody = (callIndex = 0) =>
  JSON.parse(hoisted.secureFetch.mock.calls[callIndex][1].body as string);

const sampleShare = {
  id: 'share-1',
  url: 'https://share.rootiest.fyi/abc123',
  title: 'report.pdf',
  files: [{ name: 'report.pdf', size: 1024 }],
  size: 1024,
  created: '2026-12-26T00:00:00Z',
  expires: '2027-01-25T00:00:00Z',
  hasPassword: false,
  maxDownloads: null,
  downloads: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  hoisted.brand.isRootiest = true;
  hoisted.client.serverUrl = 'https://mail.rootiest.dev';
  hoisted.client.username = 'member@rootiest.fyi';
  hoisted.client.usesBearerAuth = true;
  hoisted.client.authHeader = 'Bearer member-token';
  hoisted.client.ensureFreshToken.mockResolvedValue(undefined);
  hoisted.client.forceRefreshToken.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('shareLinksServerAvailable', () => {
  it('requires Rootiest flavor, Rootiest server, and Bearer auth', () => {
    expect(shareLinksServerAvailable()).toBe(true);

    hoisted.brand.isRootiest = false;
    expect(shareLinksServerAvailable()).toBe(false);
    hoisted.brand.isRootiest = true;

    hoisted.client.usesBearerAuth = false;
    expect(shareLinksServerAvailable()).toBe(false);
    hoisted.client.usesBearerAuth = true;

    hoisted.client.serverUrl = 'https://mail.example.org';
    expect(shareLinksServerAvailable()).toBe(false);

    hoisted.client.serverUrl = null;
    expect(shareLinksServerAvailable()).toBe(false);
  });
});

describe('share-links-server API client', () => {
  it('posts create with endpoint, Bearer Authorization, defaults, and 3-minute timeout', async () => {
    hoisted.secureFetch.mockResolvedValue(answer(201, { share: sampleShare }));

    const created = await createShareLink({
      fileIds: ['f1', 'f2'],
      title: 'Docs',
      password: 'secret-pass',
      maxDownloads: 5,
    });

    expect(created).toEqual(sampleShare);
    expect(hoisted.client.ensureFreshToken).toHaveBeenCalledTimes(1);

    const [url, init] = hoisted.secureFetch.mock.calls[0];
    expect(url).toBe(ROOTIEST_SHARE_LINKS_URL);
    expect(url).toBe('https://webmail.rootiest.dev/api/rootiest-share/shares');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer member-token',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    expect(init.timeoutMs).toBe(180_000);
    expect(SHARE_CREATE_TIMEOUT_MS).toBe(180_000);
    expect(sentBody()).toEqual({
      action: 'create',
      fileIds: ['f1', 'f2'],
      expiresDays: 30,
      title: 'Docs',
      password: 'secret-pass',
      maxDownloads: 5,
    });
  });

  it('omits empty optional fields on create and uses requested expiresDays', async () => {
    hoisted.secureFetch.mockResolvedValue(answer(201, { share: sampleShare }));

    await createShareLink({ fileIds: ['f1'], expiresDays: 7, title: '', password: '' });

    expect(sentBody()).toEqual({
      action: 'create',
      fileIds: ['f1'],
      expiresDays: 7,
    });
  });

  it('posts list, update (including null removals), and revoke with the usual timeout', async () => {
    hoisted.secureFetch
      .mockResolvedValueOnce(
        answer(200, {
          shares: [sampleShare],
          usage: { used: 1024, limit: 5_000_000_000, maxShare: 250_000_000 },
        }),
      )
      .mockResolvedValueOnce(answer(200, { share: { ...sampleShare, hasPassword: false } }))
      .mockResolvedValueOnce(answer(200, {}));

    const listRes = await listShareLinks();
    expect(listRes.shares).toEqual([sampleShare]);
    expect(listRes.usage.limit).toBe(5_000_000_000);
    expect(sentBody(0)).toEqual({ action: 'list' });
    expect(hoisted.secureFetch.mock.calls[0][1].timeoutMs).toBe(SHARE_REQUEST_TIMEOUT_MS);

    await updateShareLink({ id: 'share-1', expiresDays: 90, password: null, maxDownloads: null });
    expect(sentBody(1)).toEqual({
      action: 'update',
      id: 'share-1',
      expiresDays: 90,
      password: null,
      maxDownloads: null,
    });
    expect(hoisted.secureFetch.mock.calls[1][1].timeoutMs).toBe(SHARE_REQUEST_TIMEOUT_MS);

    await revokeShareLink('share-1');
    expect(sentBody(2)).toEqual({ action: 'revoke', id: 'share-1' });
    expect(hoisted.secureFetch.mock.calls[2][1].timeoutMs).toBe(SHARE_REQUEST_TIMEOUT_MS);
  });

  it('refreshes token once on 401 and retries', async () => {
    hoisted.secureFetch
      .mockResolvedValueOnce(answer(401, { error: 'unauthorized' }))
      .mockResolvedValueOnce(answer(200, { shares: [], usage: { used: 0, limit: 5_000_000_000, maxShare: 250_000_000 } }));
    hoisted.client.forceRefreshToken.mockImplementation(async () => {
      hoisted.client.authHeader = 'Bearer refreshed-token';
      return true;
    });

    const res = await listShareLinks();
    expect(res.shares).toEqual([]);
    expect(hoisted.client.forceRefreshToken).toHaveBeenCalledTimes(1);
    expect(hoisted.secureFetch).toHaveBeenCalledTimes(2);
    expect(hoisted.secureFetch.mock.calls[1][1].headers.Authorization).toBe('Bearer refreshed-token');
  });

  it.each(SHARE_ERROR_CODES)('maps contract error code %s to ShareLinksServerError', async (code) => {
    const statusMap: Record<string, number> = {
      bad_request: 400,
      unauthorized: 401,
      not_found: 404,
      is_folder: 409,
      share_limit: 409,
      share_too_large: 413,
      quota: 413,
      rate_limited: 429,
      mail_server: 502,
      server_full: 507,
    };
    const status = statusMap[code];
    hoisted.secureFetch.mockResolvedValue(answer(status, { error: code }));

    const err = await createShareLink({ fileIds: ['f1'] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShareLinksServerError);
    expect(err).toMatchObject({ status, code });
  });

  it('maps malformed responses, network failures, and timeouts without leaking secrets', async () => {
    hoisted.secureFetch.mockResolvedValueOnce(answer(502));
    await expect(listShareLinks()).rejects.toMatchObject({ status: 502, code: 'http_502' });

    hoisted.secureFetch.mockResolvedValueOnce(answer(200, { unexpected: true }));
    await expect(listShareLinks()).rejects.toMatchObject({ status: 200, code: 'http_200' });

    hoisted.secureFetch.mockRejectedValueOnce(new TypeError('Network failed'));
    await expect(listShareLinks()).rejects.toMatchObject({ status: 0, code: 'unreachable' });

    vi.useFakeTimers();
    hoisted.secureFetch.mockImplementation((_url: string, init: { signal?: AbortSignal }) => (
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      })
    ));

    const pending = createShareLink({
      fileIds: ['f1'],
      password: 'my-secret-password',
      title: 'confidential.pdf',
    }).catch((e: unknown) => e);

    await vi.advanceTimersByTimeAsync(180_000);
    const timeoutErr = await pending;
    expect(timeoutErr).toBeInstanceOf(ShareLinksServerError);
    expect(timeoutErr).toMatchObject({ status: 0, code: 'timeout' });
    expect((timeoutErr as Error).message).not.toContain('my-secret-password');
    expect((timeoutErr as Error).message).not.toContain('confidential.pdf');
  });

  it('throws SessionSupersededError if the account switches during token refresh or fetch', async () => {
    hoisted.client.ensureFreshToken.mockImplementationOnce(async () => {
      hoisted.client.username = 'other@rootiest.fyi';
    });

    await expect(listShareLinks()).rejects.toBeInstanceOf(hoisted.SupersededError);
    expect(hoisted.secureFetch).not.toHaveBeenCalled();

    hoisted.client.username = 'member@rootiest.fyi';
    hoisted.secureFetch.mockImplementationOnce(async () => {
      hoisted.client.username = 'other@rootiest.fyi';
      return answer(201, { share: sampleShare });
    });

    await expect(createShareLink({ fileIds: ['f1'] })).rejects.toBeInstanceOf(hoisted.SupersededError);
  });
});
