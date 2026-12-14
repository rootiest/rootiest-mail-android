import { describe, it, expect, vi, beforeEach } from 'vitest';

// The member's calendar key on the key service (rootiest-wks docs/api.md,
// "The calendar key API"): POSTs with an action, sent with the token.

const client = vi.hoisted(() => ({
  serverUrl: 'https://mail.rootiest.dev' as string | null,
  usesBearerAuth: true,
  authHeader: 'Bearer member-token',
  ensureFreshToken: vi.fn(async () => undefined),
}));
vi.mock('../jmap-client', () => ({ jmapClient: client }));
vi.mock('../../lib/rootiest', async (orig) => ({ ...(await orig<typeof import('../../lib/rootiest')>()), isRootiest: true }));

import { calendarKeyServerAvailable, CalendarKeyServerError, fetchCalendarKey, fetchCalendarSettings, storeCalendarKey, storeCalendarSettings } from '../calendar-key-server';
import { ROOTIEST_CALENDAR_KEY_URL } from '../../lib/rootiest';

const fetchMock = vi.fn();
const answer = (status: number, doc?: unknown) => ({ status, text: async () => (doc === undefined ? '' : JSON.stringify(doc)) });
const body = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body as string);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  client.serverUrl = 'https://mail.rootiest.dev';
  client.usesBearerAuth = true;
});

describe('the shared calendar switch', () => {
  it('asks for it and sets it', async () => {
    fetchMock.mockResolvedValue(answer(200, { encrypt: null, updated: null }));
    expect(await fetchCalendarSettings()).toEqual({ encrypt: null });
    expect(body()).toEqual({ action: 'settings' });
    fetchMock.mockResolvedValue(answer(200, { encrypt: true, updated: 'now' }));
    expect(await fetchCalendarSettings()).toEqual({ encrypt: true });
    await storeCalendarSettings(false);
    expect(body(2)).toEqual({ action: 'settings', encrypt: false });
  });

  it('refuses an answer that makes no sense, and passes errors on', async () => {
    fetchMock.mockResolvedValue(answer(200, { encrypt: 'yes' }));
    await expect(fetchCalendarSettings()).rejects.toMatchObject({ code: 'http_200' });
    fetchMock.mockResolvedValue(answer(400, { error: 'bad_action' }));
    await expect(fetchCalendarSettings()).rejects.toMatchObject({ status: 400, code: 'bad_action' });
    await expect(storeCalendarSettings(true)).rejects.toBeInstanceOf(CalendarKeyServerError);
  });
});

describe('the calendar key service', () => {
  it('is there for the accounts the key backup is', () => {
    expect(calendarKeyServerAvailable()).toBe(true);
    client.usesBearerAuth = false;
    expect(calendarKeyServerAvailable()).toBe(false);
  });

  it('asks for the key with a POST and the member\'s token', async () => {
    fetchMock.mockResolvedValue(answer(200, { message: 'ARMOR', updated: '2026-12-12T00:00:00Z' }));
    expect(await fetchCalendarKey()).toEqual({ message: 'ARMOR', updated: '2026-12-12T00:00:00Z' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(ROOTIEST_CALENDAR_KEY_URL);
    expect(url).toBe('https://wks.rootiest.dev/api/v1/calendar-key');
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer member-token', 'Content-Type': 'application/json' } });
    expect(body()).toEqual({ action: 'get' });
    expect(client.ensureFreshToken).toHaveBeenCalled();
  });

  it('reads only the service\'s own 404 as no key', async () => {
    fetchMock.mockResolvedValue(answer(404, { error: 'not_found' }));
    expect(await fetchCalendarKey()).toBeNull();
    fetchMock.mockResolvedValue(answer(404, { error: 'nope' }));
    await expect(fetchCalendarKey()).rejects.toMatchObject({ status: 404, code: 'nope' });
    fetchMock.mockResolvedValue(answer(404));
    await expect(fetchCalendarKey()).rejects.toMatchObject({ code: 'http_404' });
  });

  it('stores, and with if_absent says when one was there already', async () => {
    fetchMock.mockResolvedValue(answer(200, { updated: 'now' }));
    expect(await storeCalendarKey('ARMOR')).toEqual({ updated: 'now' });
    expect(body()).toEqual({ action: 'put', message: 'ARMOR' });
    fetchMock.mockResolvedValue(answer(409, { error: 'exists' }));
    expect(await storeCalendarKey('ARMOR', { ifAbsent: true })).toBeNull();
    expect(body(1)).toEqual({ action: 'put', message: 'ARMOR', if_absent: true });
  });

  it('passes the service\'s errors on, and a network failure as unreachable', async () => {
    fetchMock.mockResolvedValue(answer(422, { error: 'bad_message' }));
    await expect(storeCalendarKey('x')).rejects.toBeInstanceOf(CalendarKeyServerError);
    await expect(storeCalendarKey('x')).rejects.toMatchObject({ status: 422, code: 'bad_message' });
    fetchMock.mockRejectedValue(new TypeError('Network request failed'));
    await expect(fetchCalendarKey()).rejects.toMatchObject({ status: 0, code: 'unreachable' });
  });
});
