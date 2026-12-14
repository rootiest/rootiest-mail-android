// Calendar encryption in the app (issue #95), as the webmail's Encryption
// plugin does it (rootiest-encryption-plugin src/rootiest/calendar-bridge.ts
// and src/calendar/hooks/): what the calendar store asks before it shows,
// creates or changes an event.
//
// - Reading never depends on the setting: an encrypted event opens whenever
//   the calendar key does. One that doesn't open (the key locked, another
//   account's) is left out of the calendar, as the plugin does by default,
//   and the member is told once until their keys change.
// - "Encrypt calendar events" (settings-store `encryptCalendarEvents`) is off
//   by default and not offered for a managed key: Rootiest Solutions could
//   unlock it, so it would protect little at the same costs. On, new events
//   of the member's own calendars are encrypted, and so are single events
//   they edit; an event that came encrypted stays encrypted when edited,
//   whatever the setting.
// - The calendar key (calendar-key.ts) lives on the key service, so only an
//   account the key backup works for (Rootiest's server, a RootiestID
//   sign-in) has one. It is kept in memory for the session, per account, and
//   forgotten when every key is locked.

import { Alert } from 'react-native';
import type { CalendarEvent } from '../../../api/types';
import { calendarKeyServerAvailable, fetchCalendarKey, fetchCalendarSettings, storeCalendarKey, storeCalendarSettings } from '../../../api/calendar-key-server';
import { useCryptoKeysStore, type PgpKeyRecord } from '../../../stores/crypto-keys-store';
import { useSettingsStore } from '../../../stores/settings-store';
import { t } from '../../../stores/locale-store';
import { toast } from '../../../stores/toast-store';
import { currentKeyAccount, visibleKeys } from '../key-account';
import { onUnlockChange, unlockedPgpKeys } from '../keyring';
import {
  CalendarCryptoError,
  calendarRecipients,
  importCalendarKey,
  keepCalendarKeyCurrent,
  loadCalendarKeyPayload,
  type CalendarKeyDeps,
  type KeepCurrentOutcome,
} from './calendar-key';
import {
  decryptCalendarEvent,
  encryptCalendarEvent,
  encryptUpdate,
  hasAlerts,
  isEncryptedEvent,
  mergeForUpdate,
  stripRecurrence,
  updateTouchesEncryption,
} from './event-crypto';
import { occurrenceCopies } from './expand';
import { encryptedEventsChanged, encryptedMode, forgetEncryptedIds, markEncrypted } from './encrypted-ids';

export { encryptedMode, isDecryptedEvent, onEncryptedEventsChanged } from './encrypted-ids';

type AnyEvent = Partial<CalendarEvent> & Record<string, unknown>;

// ── the member's keys ──

/** The member's own PGP keys the active account sees (with a private key). */
function ownPgpKeys(): PgpKeyRecord[] {
  return visibleKeys(useCryptoKeysStore.getState().keys).filter((k): k is PgpKeyRecord => k.kind === 'pgp' && k.hasPrivate);
}

/** Is the member's key managed (rootiest-wks #21)? */
export function managedKeyHere(keys: PgpKeyRecord[] = ownPgpKeys()): boolean {
  return keys.some((k) => k.recovery && k.managed);
}

/** Is "Encrypt calendar events" offered: an account with a calendar key service, a key of its own, not managed? */
export function calendarSettingShown(keys: PgpKeyRecord[] = ownPgpKeys()): boolean {
  return calendarKeyServerAvailable() && !!currentKeyAccount() && keys.length > 0 && !managedKeyHere(keys);
}

/** Are new events encrypted now? */
export function encryptingCalendar(): boolean {
  return useSettingsStore.getState().encryptCalendarEvents === true && calendarSettingShown();
}

/**
 * Set "Encrypt calendar events": in rootiest-wks first, beside the calendar
 * key, so the webmail follows, then the setting here (a copy, for offline
 * and for each event). Throws when the service can't be told, and nothing
 * changes.
 */
export async function setEncryptCalendar(on: boolean): Promise<boolean> {
  await storeCalendarSettings(on);
  useSettingsStore.getState().updateSetting('encryptCalendarEvents', on);
  return on;
}

/**
 * Bring the setting here in line with the member's switch on the service,
 * and return it. When no client has set it yet, a choice made here before
 * it was shared goes up once (only "on": off is the default). The service
 * out of reach, the setting here stands.
 */
export async function syncCalendarChoice(): Promise<boolean> {
  const local = useSettingsStore.getState().encryptCalendarEvents === true;
  if (!calendarKeyServerAvailable()) return local;
  try {
    const { encrypt } = await fetchCalendarSettings();
    if (encrypt === null) {
      if (local) await storeCalendarSettings(true);
      return local;
    }
    if (encrypt !== local) useSettingsStore.getState().updateSetting('encryptCalendarEvents', encrypt);
    return encrypt;
  } catch {
    return local;
  }
}

/** calendar-key.ts's view of the member's keys and the server, for the active account. */
export const liveCalendarKeyDeps: CalendarKeyDeps = {
  currentAccount: () => currentKeyAccount(),
  encryptTo: () => calendarRecipients(ownPgpKeys()),
  unlockedKeys: () => unlockedPgpKeys(),
  fetch: () => fetchCalendarKey(),
  async store(message, opts) {
    return (await storeCalendarKey(message, opts)) !== null;
  },
};

let deps: CalendarKeyDeps = liveCalendarKeyDeps;

/** Tests: stand-ins for the member's keys and the server. */
export function setCalendarKeyDepsForTests(next: CalendarKeyDeps | null): void {
  deps = next ?? liveCalendarKeyDeps;
  forgetCalendarKeys();
  forgetEncryptedIds();
  lastFailureAt = 0;
}

// ── the calendar key, for the session ──

const openKeys = new Map<string, CryptoKey>();
const inflight = new Map<string, Promise<CryptoKey>>();
const keyListeners = new Set<() => void>();

function keysChanged(): void {
  for (const l of keyListeners) l();
}

/** Is the active account's calendar key open now? */
export function calendarKeyOpen(): boolean {
  const account = currentKeyAccount();
  return !!account && openKeys.has(account);
}

/** Subscribe to the calendar key opening or being forgotten. */
export function onCalendarKeyChange(listener: () => void): () => void {
  keyListeners.add(listener);
  return () => keyListeners.delete(listener);
}

/** Forget the calendar keys (every key locked). Returns whether one was open. */
export function forgetCalendarKeys(): boolean {
  const had = openKeys.size > 0;
  openKeys.clear();
  inflight.clear();
  unopenedNoticeShown = false;
  if (had) keysChanged();
  return had;
}

/**
 * The active account's calendar key: from memory, else from the server
 * opened with the member's unlocked key, else (with `createIfMissing`) a new
 * one. Throws CalendarCryptoError.
 */
export function calendarKey(opts: { createIfMissing?: boolean } = {}): Promise<CryptoKey> {
  const account = currentKeyAccount();
  if (!account || !calendarKeyServerAvailable()) {
    return Promise.reject(new CalendarCryptoError('MASTER_UNAVAILABLE', 'This account has no calendar key service.'));
  }
  const open = openKeys.get(account);
  if (open) return Promise.resolve(open);
  // Nothing unlocked: no key could open it, so the server isn't asked.
  if (!deps.unlockedKeys().length) {
    return Promise.reject(new CalendarCryptoError('MASTER_LOCKED', 'Unlock your key to open the calendar key.'));
  }
  const flight = `${account}|${opts.createIfMissing ? 'c' : 'r'}`;
  let p = inflight.get(flight);
  if (!p) {
    p = (async () => {
      const key = await importCalendarKey(await loadCalendarKeyPayload(deps, account, opts));
      if (currentKeyAccount() === account) {
        openKeys.set(account, key);
        keysChanged();
      }
      return key;
    })().finally(() => inflight.delete(flight));
    inflight.set(flight, p);
  }
  return p;
}

/**
 * After the member's own keys changed (renewal, a replaced key): keep the
 * server's calendar key encrypted to the current ones. Never throws.
 */
export async function keepCalendarKeyCurrentNow(): Promise<KeepCurrentOutcome | 'unavailable'> {
  if (!calendarKeyServerAvailable() || !currentKeyAccount()) return 'unavailable';
  try {
    return await keepCalendarKeyCurrent(deps);
  } catch (err) {
    console.warn('[calendar-key] not encrypted to the current keys', err instanceof Error ? err.message : err);
    return 'unavailable';
  }
}

// ── reading ──

// A failed key load is not tried again for a while (each can ask the server).
const FAILURE_TTL_MS = 5_000;
let lastFailureAt = 0;
let unopenedSince = false;
let unopenedNoticeShown = false;
// Every key locked: the calendar key is forgotten and the calendar loads
// again without the events it opened. A key unlocked while events were left
// out: the calendar loads again with them.
onUnlockChange(() => {
  lastFailureAt = 0;
  if (!unlockedPgpKeys().length) {
    if (forgetCalendarKeys()) encryptedEventsChanged();
    return;
  }
  if (unopenedSince) {
    unopenedSince = false;
    unopenedNoticeShown = false;
    encryptedEventsChanged();
  }
});

async function keyForReading(): Promise<CryptoKey | null> {
  if (Date.now() - lastFailureAt < FAILURE_TTL_MS) return null;
  try {
    return await calendarKey();
  } catch (err) {
    lastFailureAt = Date.now();
    if (!(err instanceof CalendarCryptoError) || (err.code !== 'MASTER_LOCKED' && err.code !== 'NO_KEYS')) {
      console.warn('[calendar] decryption unavailable', err instanceof Error ? err.message : err);
    }
    return null;
  }
}

export interface OpenEventsOptions {
  /** Tell the member when encrypted events were left out (the calendar's own loads, not reminders or widgets). */
  notify?: boolean;
}

/**
 * Events as the calendar shows them: encrypted ones decrypted, and the ones
 * that can't be (locked, another account's, damaged) left out. Plain events
 * pass through untouched.
 */
export async function openEvents<T extends CalendarEvent>(events: T[], options: OpenEventsOptions = {}): Promise<T[]> {
  if (!events.some((e) => isEncryptedEvent(e as AnyEvent))) return events;
  let key: CryptoKey | null | undefined;
  let unopened = 0;
  const out: T[] = [];
  for (const event of events) {
    if (!isEncryptedEvent(event as AnyEvent)) {
      out.push(event);
      continue;
    }
    // Another account's (a shared calendar): its owner's key, not ours.
    if (event.accountId) {
      unopened++;
      continue;
    }
    markEncrypted(event.id, event.title === 'Encrypted' ? 'full' : 'clear');
    if (key === undefined) key = await keyForReading();
    if (!key) {
      unopened++;
      continue;
    }
    try {
      out.push(await decryptCalendarEvent(event as T & AnyEvent, key));
    } catch (err) {
      console.warn(`[calendar] could not decrypt event ${event.id}`, err instanceof Error ? err.message : err);
      unopened++;
    }
  }
  if (unopened) {
    unopenedSince = true;
    if (options.notify && !unopenedNoticeShown) {
      unopenedNoticeShown = true;
      toast.info(t('encryption.calendar_unopened', 'Some encrypted events can\'t be opened. Unlock your key in Settings › Encryption to see them.'));
    }
  }
  return out;
}

// ── writing ──

/** The member declined to keep an event's title and time readable for its reminders: nothing was saved. */
export class CalendarEncryptionCancelledError extends Error {
  constructor() {
    super(t('encryption.calendar_not_saved', 'The event was not saved.'));
    this.name = 'CalendarEncryptionCancelledError';
  }
}

/** A CalendarCryptoError as the member reads it. */
export function calendarErrorText(err: unknown): string | null {
  if (!(err instanceof CalendarCryptoError)) return null;
  if (err.code === 'MASTER_LOCKED') return t('encryption.calendar_error_locked', 'Unlock your key in Settings › Encryption to save encrypted events.');
  return t('encryption.calendar_error_other', 'Your calendar key isn\'t available right now ({code}). Try again later.', { code: err.code });
}

/** Rethrow a key failure in words the editor can show. */
async function writingKey(createIfMissing: boolean): Promise<CryptoKey> {
  try {
    return await calendarKey({ createIfMissing });
  } catch (err) {
    const text = calendarErrorText(err);
    throw text ? new Error(text) : err;
  }
}

/**
 * Ask before an event with reminders keeps its title and time readable.
 * `creating`: declining saves it without reminders, fully encrypted (the
 * plugin's create); otherwise declining saves nothing.
 */
let confirmReminders = (repeating: boolean, creating: boolean): Promise<boolean> => new Promise((resolve) => {
  const message = [
    t('encryption.calendar_reminder_message', 'This event has reminders. For them to work, its title, date and time are stored readable on the server, not encrypted.'),
    repeating ? t('encryption.calendar_reminder_repeating', 'It repeats: only the first event keeps its reminders. Add them to the other events one by one.') : null,
  ].filter(Boolean).join('\n\n');
  Alert.alert(
    t('encryption.calendar_reminder_title', 'Keep the title and time readable?'),
    message,
    [
      { text: creating ? t('encryption.calendar_reminder_without', 'Save without reminders') : t('common.cancel', 'Cancel'), style: 'cancel', onPress: () => resolve(false) },
      { text: t('encryption.calendar_reminder_confirm', 'Continue'), onPress: () => resolve(true) },
    ],
    { cancelable: true, onDismiss: () => resolve(false) },
  );
});

/** Tests: answer the reminder question without a dialog. */
export function setReminderConfirmForTests(fn: (repeating: boolean, creating: boolean) => Promise<boolean>): void {
  confirmReminders = fn;
}

export interface PreparedCreate {
  /** The event as the store keeps it, unencrypted (without its repetition when it was split into copies). */
  localEvent: Partial<CalendarEvent>;
  /** The event as the server gets it. */
  serverEvent: Partial<CalendarEvent>;
  /** The copies of a repeating event, encrypted, created before it. */
  copies: Partial<CalendarEvent>[];
}

/**
 * A new event, as the plugin's onCreatingEvent makes it, or null to save it
 * as it is (the setting off, or a calendar of another account). Asks first
 * when it has reminders; a repeating event becomes copies.
 */
export async function prepareNewEvent(event: Partial<CalendarEvent>, calendarAccountId?: string, defaultTimeZone?: string | null): Promise<PreparedCreate | null> {
  if (calendarAccountId || !encryptingCalendar()) return null;
  const key = await writingKey(true);
  let local: Partial<CalendarEvent> = { ...event };
  // The webmail adds "@<plugin>" to uids made through its API; the server's copy never shows it.
  if (local.uid?.includes('@')) local.uid = local.uid.slice(0, local.uid.indexOf('@'));
  let keepClear = hasAlerts(local as AnyEvent);
  const repeating = !!local.recurrenceRules?.length;
  // Asked before anything is created, so a refusal leaves no copies behind.
  if (keepClear && !(await confirmReminders(repeating, true))) {
    local.alerts = null;
    keepClear = false;
  }
  let copies: Partial<CalendarEvent>[] = [];
  if (repeating) {
    delete local.uid;
    copies = await Promise.all(occurrenceCopies(local, defaultTimeZone).map((c) => encryptCalendarEvent(c as AnyEvent, key)));
    local = stripRecurrence(local as AnyEvent);
  }
  const serverEvent = await encryptCalendarEvent(local as AnyEvent, key, { keepClear });
  return { localEvent: local, serverEvent, copies };
}

/** Note that a new event was saved encrypted, so an edit keeps it so. */
export function noteCreatedEncrypted(id: string, serverEvent: Partial<CalendarEvent>): void {
  markEncrypted(id, serverEvent.title === 'Encrypted' ? 'full' : 'clear');
}

export interface PreparedUpdate {
  /** The patch as the server gets it. */
  serverPatch: Record<string, unknown>;
  /** Copies to create when the edit made the event repeat. */
  copies: Partial<CalendarEvent>[];
}

/**
 * An edit to a stored event, as the plugin's onUpdatingEvent makes it, or
 * null to send it as it is. Encrypted: an event that came encrypted, or,
 * with the setting on, a single event of the member's own calendars. A
 * series saved unencrypted stays a series (and unencrypted) when edited, and
 * edits to one of its occurrences go as they are.
 */
export async function prepareUpdate(input: {
  id: string;
  existing: CalendarEvent | undefined;
  patch: Record<string, unknown>;
  accountId?: string;
  defaultTimeZone?: string | null;
}): Promise<PreparedUpdate | null> {
  const { id, existing, accountId } = input;
  let patch = input.patch;
  if (accountId || !existing) return null;
  const mode = encryptedMode(id);
  if (!mode) {
    if (!encryptingCalendar()) return null;
    if (existing.recurrenceRules?.length || existing.recurrenceId || (existing.baseEventId && existing.baseEventId !== existing.id)) return null;
  }
  if (!updateTouchesEncryption(patch)) return null;
  const key = await writingKey(!mode);
  let merged = mergeForUpdate(existing as AnyEvent, patch);
  const repeating = Array.isArray(patch.recurrenceRules) && patch.recurrenceRules.length > 0;
  const keepClear = hasAlerts(merged);
  // Asked when copies are made (as the plugin does), and when the title and
  // time were hidden until now; an event already readable on the server stays so.
  if (keepClear && (mode === 'full' || repeating)) {
    if (!(await confirmReminders(repeating, false))) throw new CalendarEncryptionCancelledError();
  }
  let copies: Partial<CalendarEvent>[] = [];
  if (repeating) {
    copies = await Promise.all(occurrenceCopies(merged, input.defaultTimeZone).map((c) => encryptCalendarEvent(c as AnyEvent, key)));
    patch = stripRecurrence(patch as AnyEvent);
    merged = stripRecurrence(merged);
  }
  const serverPatch = await encryptUpdate(patch, merged, key, keepClear);
  markEncrypted(id, keepClear ? 'clear' : 'full');
  return { serverPatch, copies };
}
