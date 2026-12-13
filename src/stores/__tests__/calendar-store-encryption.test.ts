import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

// Calendar encryption through the store (#95): the calendar views see
// encrypted events opened, also one whose start on the server (the first of
// its month) is before the range; new and edited events reach the server
// encrypted; and what was decrypted is never written to the device's cache.

const h = vi.hoisted(() => ({ unlocked: [] as unknown[] }));

vi.mock('../../api/calendar', () => ({
  getCalendars: vi.fn(),
  queryEvents: vi.fn(),
  getEvents: vi.fn(),
  getEventIdentities: vi.fn(),
  scanCalendarObjects: vi.fn(async () => []),
  isCalendarAccessDenied: vi.fn(() => false),
  noteCalendarAccessError: vi.fn(() => false),
  resetCalendarAccessDenied: vi.fn(),
  createEvent: vi.fn(),
  updateEvent: vi.fn(),
  updateEventInSteps: vi.fn(),
  misreadsAllDayOverrides: vi.fn(() => false),
  deleteEvents: vi.fn(),
  batchCreateEvents: vi.fn(async (events: unknown[]) => ({ created: events.length, refused: [] })),
  setDefaultCalendar: vi.fn(),
  rsvpEvent: vi.fn(),
  supportsSyntheticCalendarIds: vi.fn(async () => false),
  queryExpandedEvents: vi.fn(),
  hydrateExpandedOccurrences: vi.fn(async (events: unknown[]) => events),
  resetSyntheticIdSupport: vi.fn(),
  resetTimeZoneChecks: vi.fn(),
}));
vi.mock('../../api/jmap-client', () => ({ jmapClient: { accountId: 'acc-1', isConnected: true } }));
vi.mock('../../api/calendar-key-server', () => ({
  calendarKeyServerAvailable: () => true,
  fetchCalendarKey: vi.fn(),
  storeCalendarKey: vi.fn(),
}));
vi.mock('../../lib/crypto/keyring', () => ({
  unlockedPgpKeys: () => h.unlocked,
  onUnlockChange: () => () => undefined,
}));

import * as calendarApi from '../../api/calendar';
import type { CalendarEvent } from '../../api/types';
import { loadEventsInRange, useCalendarStore } from '../calendar-store';
import { useAccountStore } from '../account-store';
import { useCryptoKeysStore } from '../crypto-keys-store';
import { useSettingsStore } from '../settings-store';
import { setCalendarKeyDepsForTests } from '../../lib/crypto/calendar/calendar-encryption';
import { decryptString, encryptCalendarEvent } from '../../lib/crypto/calendar/event-crypto';
import { importCalendarKey, newCalendarKeyPayload, sealCalendarKey } from '../../lib/crypto/calendar/calendar-key';

const api = calendarApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const CALENDARS = [{ id: 'cal', name: 'Personal', isDefault: true }] as never[];
const payload = newCalendarKeyPayload();
let key: CryptoKey;
let privateKey: openpgp.PrivateKey;
let publicKey: string;
let sealed: string;

const PLAIN = { id: 'p1', uid: 'p1', title: 'Lunch', start: '2027-03-18T12:00:00', duration: 'PT1H', timeZone: 'Etc/UTC', calendarIds: { cal: true } };
const DENTIST = { uid: 'd1', title: 'Dentist', description: 'Bring the form', start: '2027-03-17T09:30:00', duration: 'PT1H', timeZone: 'Etc/UTC', calendarIds: { cal: true } };

beforeAll(async () => {
  const made = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'sam@mail.example' }], format: 'object' });
  privateKey = made.privateKey;
  publicKey = made.publicKey.armor();
  sealed = await sealCalendarKey(payload, [publicKey]);
  key = await importCalendarKey(payload);
});

beforeEach(() => {
  vi.clearAllMocks();
  h.unlocked = [privateKey];
  useAccountStore.setState({ activeAccountId: 'acc-1' });
  useCryptoKeysStore.setState({ keys: [{
    kind: 'pgp', id: 'k1', fingerprint: 'K1', keyID: 'k1', emails: ['sam@mail.example'], userIDs: [], created: '2026-01-01T00:00:00Z',
    expiration: null, algorithm: 'ed25519', publicKeyArmored: publicKey, hasPrivate: true, source: 'setup', addedAt: '2026-01-01T00:00:00Z',
    recovery: true, account: 'acc-1',
  }] });
  useSettingsStore.setState({ encryptCalendarEvents: false });
  setCalendarKeyDepsForTests({
    currentAccount: () => 'acc-1',
    encryptTo: async () => [publicKey],
    unlockedKeys: () => h.unlocked as openpgp.PrivateKey[],
    fetch: async () => ({ message: sealed, updated: 'now' }),
    store: async () => true,
  });
  useCalendarStore.setState({ calendars: CALENDARS, events: [], tasks: [], taskOnlyCalendarIds: [], loadedRange: null });
});

describe('reading encrypted events', () => {
  it('opens them, also one whose server start is before the range, and leaves out the rest of that earlier window', async () => {
    const inRange = { ...(await encryptCalendarEvent(DENTIST, key)), id: 'e1' };
    const earlierInRange = { ...(await encryptCalendarEvent({ ...DENTIST, uid: 'd2', title: 'Physio', start: '2027-03-20T08:00:00' }, key)), id: 'e2' };
    const earlierOutside = { ...(await encryptCalendarEvent({ ...DENTIST, uid: 'd3', title: 'Earlier', start: '2027-03-03T08:00:00' }, key)), id: 'e3' };
    const earlierPlain = { ...PLAIN, id: 'p0', start: '2027-03-02T12:00:00' };
    api.queryEvents.mockImplementation(async (_ids: string[], after: string) => (after.startsWith('2027-03-15') ? ['e1', 'p1'] : ['e1', 'e2', 'e3', 'p0']));
    const all: Record<string, unknown> = { e1: inRange, e2: earlierInRange, e3: earlierOutside, p1: PLAIN, p0: earlierPlain };
    api.getEvents.mockImplementation(async (ids: string[]) => ids.map((id) => all[id]));

    const events = await loadEventsInRange(CALENDARS, ['cal'], '2027-03-15T00:00:00.000Z', '2027-03-22T00:00:00.000Z');
    expect(events.map((e) => [e.id, e.title]).sort()).toEqual([['e1', 'Dentist'], ['e2', 'Physio'], ['p1', 'Lunch']]);
    // The earlier window starts in the month before.
    expect(api.queryEvents.mock.calls[1].slice(1, 3)).toEqual(['2027-02-01T00:00:00.000Z', '2027-03-15T00:00:00.000Z']);
  });

  it('leaves encrypted events out while the key is locked', async () => {
    h.unlocked = [];
    const inRange = { ...(await encryptCalendarEvent(DENTIST, key)), id: 'e9' };
    api.queryEvents.mockResolvedValue(['e9', 'p1']);
    api.getEvents.mockImplementation(async (ids: string[]) => ids.map((id) => (id === 'e9' ? inRange : PLAIN)));
    const events = await loadEventsInRange(CALENDARS, ['cal'], '2027-03-15T00:00:00.000Z', '2027-03-22T00:00:00.000Z');
    expect(events.map((e) => e.id)).toEqual(['p1']);
  });
});

describe('writing with "Encrypt calendar events" on', () => {
  beforeEach(() => useSettingsStore.setState({ encryptCalendarEvents: true }));

  it('sends a new event encrypted and keeps it readable, but never in the device\'s cache', async () => {
    api.createEvent.mockImplementation(async (event: Partial<CalendarEvent>) => ({ ...event, id: 'n1' }));
    api.getEvents.mockImplementation(async () => [{ ...api.createEvent.mock.calls[0][0], id: 'n1' }]);
    const created = await useCalendarStore.getState().createEvent(DENTIST, 'cal', { sendSchedulingMessages: true });
    const [sent, , schedule] = api.createEvent.mock.calls[0];
    expect(sent).toMatchObject({ title: 'Encrypted', start: '2027-03-01T00:00:00', keywords: { encrypted: true } });
    expect(JSON.parse(await decryptString(sent.description, key)).title).toBe('Dentist');
    expect(schedule).toBe(false);
    expect(created).toMatchObject({ id: 'n1', title: 'Dentist', start: '2027-03-17T09:30:00' });
    expect(useCalendarStore.getState().events.find((e) => e.id === 'n1')?.title).toBe('Dentist');

    const persisted = useCalendarStore.persist.getOptions().partialize!(useCalendarStore.getState()) as { events: CalendarEvent[] };
    expect(persisted.events.find((e) => e.id === 'n1')).toBeUndefined();
  });

  it('saves a repeating event as encrypted copies, made first', async () => {
    api.createEvent.mockImplementation(async (event: Partial<CalendarEvent>) => ({ ...event, id: 'n2' }));
    api.getEvents.mockResolvedValue([]);
    api.queryEvents.mockResolvedValue([]);
    useCalendarStore.setState({ loadedRange: { after: '2027-03-01T00:00:00.000Z', before: '2027-04-01T00:00:00.000Z' } });
    await useCalendarStore.getState().createEvent({ ...DENTIST, recurrenceRules: [{ frequency: 'daily', interval: 1, count: 3 }] }, 'cal');
    const [copies, calendarId] = api.batchCreateEvents.mock.calls[0];
    expect(calendarId).toBe('cal');
    expect(copies).toHaveLength(2);
    expect(copies.every((c: Partial<CalendarEvent>) => c.title === 'Encrypted')).toBe(true);
    expect(api.batchCreateEvents.mock.invocationCallOrder[0]).toBeLessThan(api.createEvent.mock.invocationCallOrder[0]);
    expect(api.createEvent.mock.calls[0][0].recurrenceRule ?? api.createEvent.mock.calls[0][0].recurrenceRules).toBeNull();
  });

  it('keeps an encrypted event encrypted when it is edited', async () => {
    useSettingsStore.setState({ encryptCalendarEvents: false });
    const stored = { ...(await encryptCalendarEvent(DENTIST, key)), id: 'e5' };
    api.queryEvents.mockResolvedValue(['e5']);
    api.getEvents.mockResolvedValue([stored]);
    await useCalendarStore.getState().fetchEvents(['cal'], '2027-03-01T00:00:00.000Z', '2027-04-01T00:00:00.000Z');
    expect(useCalendarStore.getState().events[0].title).toBe('Dentist');

    await useCalendarStore.getState().updateEvent('e5', { title: 'Dentist, moved' });
    const [id, patch, schedule] = api.updateEvent.mock.calls[0];
    expect(id).toBe('e5');
    expect(patch.title).toBe('Encrypted');
    expect(schedule).toBe(false);
    expect(JSON.parse(await decryptString(patch.description, key))).toMatchObject({ title: 'Dentist, moved', description: 'Bring the form' });
    expect(useCalendarStore.getState().events[0].title).toBe('Dentist, moved');
  });
});
