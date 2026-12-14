import { describe, it, expect, vi, beforeEach } from 'vitest';

// The server copy of a member's key backup (rootiest-wks docs/api.md): only
// for Rootiest's mail server with a token sign-in, sent with that token.

const client = vi.hoisted(() => ({
  serverUrl: 'https://mail.rootiest.dev' as string | null,
  usesBearerAuth: true,
  authHeader: 'Bearer member-token',
  ensureFreshToken: vi.fn(async () => undefined),
}));
vi.mock('../jmap-client', () => ({ jmapClient: client }));
vi.mock('../../lib/rootiest', async (orig) => ({ ...(await orig<typeof import('../../lib/rootiest')>()), isRootiest: true }));

import { deleteServerBackup, fetchServerBackup, KeyBackupServerError, serverBackupAvailable, storeServerBackup } from '../key-backup-server';
import { ROOTIEST_KEY_BACKUP_URL } from '../../lib/rootiest';

const fetchMock = vi.fn();
const answer = (status: number, doc?: unknown) => ({ status, text: async () => (doc === undefined ? '' : JSON.stringify(doc)) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  client.serverUrl = 'https://mail.rootiest.dev';
  client.usesBearerAuth = true;
});

describe('serverBackupAvailable', () => {
  it('needs Rootiest\'s mail server and a token sign-in', () => {
    expect(serverBackupAvailable()).toBe(true);
    client.usesBearerAuth = false;
    expect(serverBackupAvailable()).toBe(false);
    client.usesBearerAuth = true;
    client.serverUrl = 'https://mail.example.org';
    expect(serverBackupAvailable()).toBe(false);
    client.serverUrl = null;
    expect(serverBackupAvailable()).toBe(false);
  });
});

describe('the key backup calls', () => {
  it('says when the key is managed (restored with a sign-in)', async () => {
    fetchMock.mockResolvedValue(answer(200, { backup: 'ARMOR', fingerprints: [], updated: 'now', managed: true }));
    expect((await fetchServerBackup())?.managed).toBe(true);
  });

  it('reads the backup with a fresh token', async () => {
    fetchMock.mockResolvedValue(answer(200, { backup: 'ARMOR', fingerprints: ['ABC'], updated: '2026-12-03T00:00:00Z' }));
    expect(await fetchServerBackup()).toEqual({ backup: 'ARMOR', fingerprints: ['ABC'], updated: '2026-12-03T00:00:00Z', managed: false, smime: [] });
    expect(client.ensureFreshToken).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ROOTIEST_KEY_BACKUP_URL);
    expect(init).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer member-token' } });
  });

  it('says when there is none', async () => {
    fetchMock.mockResolvedValue(answer(404, { error: 'none' }));
    expect(await fetchServerBackup()).toBeNull();
  });

  it('stores the backup as JSON', async () => {
    fetchMock.mockResolvedValue(answer(200, { fingerprints: ['ABC'], updated: 'now' }));
    expect(await storeServerBackup('ARMOR')).toEqual({ fingerprints: ['ABC'], updated: 'now' });
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ backup: 'ARMOR' });
    expect(init.headers['Content-Type']).toBe('application/json');
  });

  it('turns refusals into errors with the service\'s code', async () => {
    fetchMock.mockResolvedValue(answer(422, { error: 'bad_backup' }));
    await expect(storeServerBackup('nope')).rejects.toMatchObject({ status: 422, code: 'bad_backup' });
    fetchMock.mockResolvedValue(answer(502));
    const err = await fetchServerBackup().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KeyBackupServerError);
    expect(err).toMatchObject({ status: 502, code: 'http_502' });
  });

  it('deletes, and a missing backup is fine', async () => {
    fetchMock.mockResolvedValue(answer(204));
    await deleteServerBackup();
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
    fetchMock.mockResolvedValue(answer(401, { error: 'unauthorized' }));
    await expect(deleteServerBackup()).rejects.toMatchObject({ status: 401 });
  });
});
