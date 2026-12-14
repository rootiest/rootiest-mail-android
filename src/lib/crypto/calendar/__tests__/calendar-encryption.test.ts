// What the calendar store asks before it shows, creates or changes an event
// (#95), as the webmail's Encryption plugin's calendar bridge does it: the
// setting, who sees it, encrypting new and edited events, reminders, copies
// of repeating events, and leaving out what doesn't open.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

const h = vi.hoisted(() => ({
  available: true,
  unlocked: [] as unknown[],
  unlockListeners: [] as (() => void)[],
  // The shared switch on the service.
  switch: { encrypt: null as boolean | null, down: false, posts: [] as unknown[] },
}));
vi.mock('../../../../api/calendar-key-server', () => ({
  calendarKeyServerAvailable: () => h.available,
  fetchCalendarKey: vi.fn(),
  storeCalendarKey: vi.fn(),
  fetchCalendarSettings: vi.fn(async () => {
    if (h.switch.down) throw new Error('unreachable');
    h.switch.posts.push({ action: 'settings' });
    return { encrypt: h.switch.encrypt };
  }),
  storeCalendarSettings: vi.fn(async (encrypt: boolean) => {
    if (h.switch.down) throw new Error('unreachable');
    h.switch.posts.push({ action: 'settings', encrypt });
    h.switch.encrypt = encrypt;
  }),
}));
vi.mock('../../keyring', () => ({
  unlockedPgpKeys: () => h.unlocked,
  onUnlockChange: (l: () => void) => { h.unlockListeners.push(l); return () => undefined; },
}));

import { useAccountStore } from '../../../../stores/account-store';
import { useCryptoKeysStore, type PgpKeyRecord } from '../../../../stores/crypto-keys-store';
import { useSettingsStore } from '../../../../stores/settings-store';
import {
  calendarKeyOpen,
  calendarSettingShown,
  CalendarEncryptionCancelledError,
  encryptedMode,
  encryptingCalendar,
  isDecryptedEvent,
  onEncryptedEventsChanged,
  openEvents,
  prepareNewEvent,
  prepareUpdate,
  setCalendarKeyDepsForTests,
  setEncryptCalendar,
  setReminderConfirmForTests,
  syncCalendarChoice,
} from '../calendar-encryption';
import { decryptString, encryptCalendarEvent } from '../event-crypto';
import { importCalendarKey, newCalendarKeyPayload, sealCalendarKey, type CalendarKeyDeps } from '../calendar-key';
import type { CalendarEvent } from '../../../../api/types';

const ACCOUNT = 'acc-1';
let privateKey: openpgp.PrivateKey;
let publicKey: string;
const payload = newCalendarKeyPayload();
let sealed: string;
let server: { message: string | null; puts: number };

function memberKey(extra: Partial<PgpKeyRecord> = {}): PgpKeyRecord {
  return {
    kind: 'pgp', id: 'k1', fingerprint: 'K1', keyID: 'k1', emails: ['sam@mail.example'], userIDs: ['Sam <sam@mail.example>'],
    created: '2026-01-01T00:00:00Z', expiration: null, algorithm: 'ed25519', publicKeyArmored: publicKey,
    hasPrivate: true, source: 'setup', addedAt: '2026-01-01T00:00:00Z', recovery: true, account: ACCOUNT, ...extra,
  };
}

const deps = (): CalendarKeyDeps => ({
  currentAccount: () => useAccountStore.getState().activeAccountId,
  encryptTo: async () => [publicKey],
  unlockedKeys: () => h.unlocked as openpgp.PrivateKey[],
  fetch: async () => (server.message ? { message: server.message, updated: 'now' } : null),
  async store(message, opts) {
    if (opts?.ifAbsent && server.message) return false;
    server.message = message;
    server.puts++;
    return true;
  },
});

const EVENT: Partial<CalendarEvent> = {
  uid: 'u1@rootiest-encryption.plugin.bulwark',
  title: 'Dentist',
  description: 'Bring the form',
  start: '2027-03-17T09:30:00',
  duration: 'PT1H',
  timeZone: 'Europe/Paris',
  calendarIds: { c1: true },
  participants: { p: { '@type': 'Participant', email: 'dr@example.org' } as never },
};
const REMINDER = { a: { '@type': 'Alert' as const, trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } };

beforeAll(async () => {
  const made = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'sam@mail.example' }], format: 'object' });
  privateKey = made.privateKey;
  publicKey = made.publicKey.armor();
  sealed = await sealCalendarKey(payload, [publicKey]);
});

beforeEach(() => {
  h.available = true;
  h.unlocked = [privateKey];
  server = { message: sealed, puts: 0 };
  useAccountStore.setState({ activeAccountId: ACCOUNT });
  useCryptoKeysStore.setState({ keys: [memberKey()] });
  useSettingsStore.setState({ encryptCalendarEvents: false });
  h.switch = { encrypt: null, down: false, posts: [] };
  setCalendarKeyDepsForTests(deps());
  setReminderConfirmForTests(async () => true);
});

const turnOn = () => useSettingsStore.setState({ encryptCalendarEvents: true });

describe('"Encrypt calendar events"', () => {
  it('is off until chosen', () => {
    expect(calendarSettingShown()).toBe(true);
    expect(encryptingCalendar()).toBe(false);
    turnOn();
    expect(encryptingCalendar()).toBe(true);
  });

  it('is not offered for a managed key, without a key of one\'s own, or without the key service', () => {
    turnOn();
    useCryptoKeysStore.setState({ keys: [memberKey({ managed: true })] });
    expect(calendarSettingShown()).toBe(false);
    expect(encryptingCalendar()).toBe(false);
    useCryptoKeysStore.setState({ keys: [memberKey({ hasPrivate: false })] });
    expect(calendarSettingShown()).toBe(false);
    useCryptoKeysStore.setState({ keys: [memberKey({ recovery: false, account: undefined })] });
    expect(calendarSettingShown()).toBe(true);
    h.available = false;
    expect(calendarSettingShown()).toBe(false);
  });

  it('syncs with the other settings, under its own name', async () => {
    const { SYNCED_SETTING_KEYS } = await import('../../../../stores/settings-store');
    expect(SYNCED_SETTING_KEYS).toContain('encryptCalendarEvents');
  });
});

describe('a new event', () => {
  it('is saved as it is with the setting off, or in another account\'s calendar', async () => {
    expect(await prepareNewEvent(EVENT)).toBeNull();
    turnOn();
    expect(await prepareNewEvent(EVENT, 'shared-account')).toBeNull();
  });

  it('is encrypted with the setting on, and the store keeps it readable', async () => {
    turnOn();
    const prepared = (await prepareNewEvent(EVENT))!;
    expect(prepared.serverEvent).toMatchObject({ title: 'Encrypted', start: '2027-03-01T00:00:00', keywords: { encrypted: true }, participants: null, timeZone: null });
    expect(JSON.stringify(prepared.serverEvent)).not.toContain('Dentist');
    expect(JSON.stringify(prepared.serverEvent)).not.toContain('dr@example.org');
    expect(prepared.serverEvent.uid).toBe('u1');
    expect(prepared.localEvent.title).toBe('Dentist');
    expect(prepared.copies).toEqual([]);
    const key = await importCalendarKey(payload);
    expect(JSON.parse(await decryptString(prepared.serverEvent.description!, key)).title).toBe('Dentist');
    expect(server.puts).toBe(0);
  });

  it('makes the first calendar key when the server has none', async () => {
    turnOn();
    server.message = null;
    await prepareNewEvent(EVENT);
    expect(server.puts).toBe(1);
    expect(calendarKeyOpen()).toBe(true);
  });

  it('can\'t be encrypted while the key is locked, and says how to fix it', async () => {
    turnOn();
    h.unlocked = [];
    setCalendarKeyDepsForTests(deps());
    await expect(prepareNewEvent(EVENT)).rejects.toThrow(/Unlock your key/);
  });

  it('with a reminder keeps its title and time readable, once the member agrees', async () => {
    turnOn();
    const asked: boolean[][] = [];
    setReminderConfirmForTests(async (repeating, creating) => { asked.push([repeating, creating]); return true; });
    const prepared = (await prepareNewEvent({ ...EVENT, alerts: REMINDER }))!;
    expect(asked).toEqual([[false, true]]);
    expect(prepared.serverEvent).toMatchObject({ title: 'Dentist', start: '2027-03-17T09:30:00', timeZone: 'Europe/Paris', participants: null, keywords: { encrypted: true } });
    expect(prepared.serverEvent.alerts).toEqual(REMINDER);
  });

  it('with a reminder the member won\'t keep readable is saved without it, fully encrypted', async () => {
    turnOn();
    setReminderConfirmForTests(async () => false);
    const prepared = (await prepareNewEvent({ ...EVENT, alerts: REMINDER }))!;
    expect(prepared.serverEvent.title).toBe('Encrypted');
    expect(prepared.serverEvent.alerts).toBeNull();
    expect(prepared.localEvent.alerts).toBeNull();
  });

  it('that repeats is saved as separate encrypted events', async () => {
    turnOn();
    const prepared = (await prepareNewEvent({ ...EVENT, recurrenceRules: [{ frequency: 'weekly', interval: 1, count: 4 }] }))!;
    expect(prepared.localEvent.recurrenceRules).toBeNull();
    expect(prepared.serverEvent.recurrenceRules).toBeNull();
    expect(prepared.serverEvent.uid).toBeUndefined();
    expect(prepared.copies).toHaveLength(3);
    const key = await importCalendarKey(payload);
    const starts = await Promise.all(prepared.copies.map(async (c) => {
      expect(c.title).toBe('Encrypted');
      expect(c.participants).toBeNull();
      return JSON.parse(await decryptString(c.description!, key)).start;
    }));
    expect(starts).toEqual(['2027-03-24T09:30:00', '2027-03-31T09:30:00', '2027-04-07T09:30:00']);
  });
});

describe('reading events', () => {
  it('opens encrypted events and leaves plain ones as they are', async () => {
    const key = await importCalendarKey(payload);
    const encrypted = { ...(await encryptCalendarEvent(EVENT as Record<string, unknown>, key)), id: 'e1' } as CalendarEvent;
    const plain = { ...EVENT, id: 'p1', title: 'Lunch' } as CalendarEvent;
    const [first, second] = await openEvents([encrypted, plain]);
    expect(first).toMatchObject({ id: 'e1', title: 'Dentist', start: '2027-03-17T09:30:00', description: 'Bring the form' });
    expect(second).toBe(plain);
    expect(encryptedMode('e1')).toBe('full');
    expect(isDecryptedEvent(first)).toBe(true);
    expect(isDecryptedEvent(second)).toBe(false);
  });

  it('leaves out what doesn\'t open, and loads again once a key is unlocked', async () => {
    const key = await importCalendarKey(payload);
    const encrypted = { ...(await encryptCalendarEvent(EVENT as Record<string, unknown>, key)), id: 'e2' } as CalendarEvent;
    const shared = { ...encrypted, id: 'acc-2:e3', accountId: 'acc-2' };
    h.unlocked = [];
    setCalendarKeyDepsForTests(deps());
    expect(await openEvents([encrypted, shared])).toEqual([]);
    const reload = vi.fn();
    const stop = onEncryptedEventsChanged(reload);
    h.unlocked = [privateKey];
    for (const l of h.unlockListeners) l();
    expect(reload).toHaveBeenCalledTimes(1);
    stop();
    expect((await openEvents([encrypted, shared])).map((e) => e.id)).toEqual(['e2']);
  });
});

describe('an edit', () => {
  async function stored(event: Partial<CalendarEvent>, id: string) {
    const key = await importCalendarKey(payload);
    const [opened] = await openEvents([{ ...(await encryptCalendarEvent(event as Record<string, unknown>, key)), id } as CalendarEvent]);
    return opened;
  }

  it('to an encrypted event stays encrypted with the setting off', async () => {
    const existing = await stored(EVENT, 'e4');
    const prepared = (await prepareUpdate({ id: 'e4', existing, patch: { title: 'Dentist, moved', start: '2027-04-02T10:00:00' } }))!;
    expect(prepared.serverPatch).toMatchObject({ title: 'Encrypted', start: '2027-04-01T00:00:00', keywords: { encrypted: true } });
    expect(prepared.serverPatch).not.toHaveProperty('utcStart');
    const key = await importCalendarKey(payload);
    const inside = JSON.parse(await decryptString(prepared.serverPatch.description as string, key));
    expect(inside).toMatchObject({ title: 'Dentist, moved', start: '2027-04-02T10:00:00', description: 'Bring the form', utcStart: null });
  });

  it('to a plain event is sent as it is with the setting off, and encrypted with it on', async () => {
    const plain = { ...EVENT, id: 'p2' } as CalendarEvent;
    expect(await prepareUpdate({ id: 'p2', existing: plain, patch: { title: 'Plain' } })).toBeNull();
    turnOn();
    const prepared = (await prepareUpdate({ id: 'p2', existing: plain, patch: { title: 'Secret' } }))!;
    expect(prepared.serverPatch.title).toBe('Encrypted');
    expect(encryptedMode('p2')).toBe('full');
  });

  it('that changes nothing encrypted, or to a series saved unencrypted, is sent as it is', async () => {
    turnOn();
    const plain = { ...EVENT, id: 'p3' } as CalendarEvent;
    expect(await prepareUpdate({ id: 'p3', existing: plain, patch: { status: 'cancelled' } })).toBeNull();
    const series = { ...plain, id: 's1', recurrenceRules: [{ frequency: 'daily' }] } as CalendarEvent;
    expect(await prepareUpdate({ id: 's1', existing: series, patch: { title: 'x' } })).toBeNull();
    expect(await prepareUpdate({ id: 'p3', existing: plain, patch: { title: 'x' }, accountId: 'acc-2' })).toBeNull();
  });

  it('that adds a reminder to a fully encrypted event asks first, and saves nothing when declined', async () => {
    const existing = await stored(EVENT, 'e5');
    setReminderConfirmForTests(async () => false);
    await expect(prepareUpdate({ id: 'e5', existing, patch: { alerts: REMINDER } })).rejects.toBeInstanceOf(CalendarEncryptionCancelledError);
    setReminderConfirmForTests(async () => true);
    const prepared = (await prepareUpdate({ id: 'e5', existing, patch: { alerts: REMINDER } }))!;
    expect(prepared.serverPatch).toMatchObject({ title: 'Dentist', start: '2027-03-17T09:30:00', duration: 'PT1H', timeZone: 'Europe/Paris', alerts: REMINDER, participants: null });
    expect(encryptedMode('e5')).toBe('clear');
  });

  it('that makes an encrypted event repeat makes copies, as the plugin does', async () => {
    const existing = await stored(EVENT, 'e6');
    const prepared = (await prepareUpdate({ id: 'e6', existing, patch: { recurrenceRules: [{ frequency: 'daily', interval: 1, count: 3 }] } }))!;
    expect(prepared.copies).toHaveLength(2);
    expect(prepared.serverPatch.recurrenceRules).toBeNull();
  });
});

describe('the switch shared with the webmail', () => {
  it('is set on the service first, and not here when the service can\'t be told', async () => {
    await setEncryptCalendar(true);
    expect(h.switch.encrypt).toBe(true);
    expect(useSettingsStore.getState().encryptCalendarEvents).toBe(true);
    h.switch.down = true;
    await expect(setEncryptCalendar(false)).rejects.toThrow();
    expect(useSettingsStore.getState().encryptCalendarEvents).toBe(true);
  });

  it('follows the service, brings an earlier choice up once, and stands offline', async () => {
    h.switch.encrypt = true;
    expect(await syncCalendarChoice()).toBe(true);
    expect(useSettingsStore.getState().encryptCalendarEvents).toBe(true);
    h.switch.encrypt = false;
    expect(await syncCalendarChoice()).toBe(false);
    expect(useSettingsStore.getState().encryptCalendarEvents).toBe(false);
    // Never set anywhere, on here: it goes up.
    useSettingsStore.setState({ encryptCalendarEvents: true });
    h.switch = { encrypt: null, down: false, posts: [] };
    expect(await syncCalendarChoice()).toBe(true);
    expect(h.switch.posts.at(-1)).toEqual({ action: 'settings', encrypt: true });
    // Never set, off here: nothing is written.
    useSettingsStore.setState({ encryptCalendarEvents: false });
    h.switch = { encrypt: null, down: false, posts: [] };
    expect(await syncCalendarChoice()).toBe(false);
    expect(h.switch.posts).toEqual([{ action: 'settings' }]);
    // Out of reach, or no service for this account: the setting here stands.
    useSettingsStore.setState({ encryptCalendarEvents: true });
    h.switch.down = true;
    expect(await syncCalendarChoice()).toBe(true);
    h.available = false;
    expect(await syncCalendarChoice()).toBe(true);
  });
});
