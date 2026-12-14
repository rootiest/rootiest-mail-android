// Calendar encryption against the webmail's Encryption plugin (#95). The
// fixtures were made by the plugin's own code (scripts/calendar-interop.mjs
// --write, which also checks the other way: that the plugin opens what the
// app writes): a calendar key sealed to a test key, events it encrypted, and
// the dates it repeats events on.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import {
  decryptCalendarEvent,
  decryptString,
  encryptCalendarEvent,
  isEncryptedEvent,
  SENSITIVE_FIELDS,
} from '../event-crypto';
import { importCalendarKey, openCalendarKey, sealCalendarKey } from '../calendar-key';
import { expandRecurrence, occurrenceCopies } from '../expand';

const vectors = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'plugin-vectors.json'), 'utf8'));
const privateKey = () => openpgp.readPrivateKey({ armoredKey: vectors.key.private });
const SHOWN = ['title', 'description', 'start', 'duration', 'timeZone', 'keywords', 'locations', 'participants'] as const;

describe('reading what the plugin wrote', () => {
  it('opens the calendar key the plugin sealed to the member\'s key', async () => {
    expect(await openCalendarKey(vectors.calendarKey.message, [await privateKey()])).toEqual(vectors.calendarKey.payload);
  });

  it('decrypts a fully encrypted event', async () => {
    const key = await importCalendarKey(vectors.calendarKey.payload);
    const server = vectors.events.encrypted;
    expect(server.title).toBe('Encrypted');
    expect(server.start).toBe('2027-03-01T00:00:00');
    expect(isEncryptedEvent(server)).toBe(true);
    const event = await decryptCalendarEvent({ ...server, id: 'e1' }, key);
    for (const field of SHOWN) expect(event[field]).toEqual(vectors.events.input[field]);
    expect(event.id).toBe('e1');
    expect(event.calendarIds).toEqual({ c1: true });
  });

  it('decrypts an event with a reminder, whose title and time stayed readable', async () => {
    const key = await importCalendarKey(vectors.calendarKey.payload);
    const server = vectors.events.encryptedWithReminder;
    expect(server.title).toBe('Train');
    expect(server.start).toBe('2027-03-17T09:30:00');
    expect(server.participants).toBeNull();
    expect(isEncryptedEvent(server)).toBe(true);
    const event = await decryptCalendarEvent(server, key);
    for (const field of SHOWN) expect(event[field]).toEqual(vectors.events.withReminder[field]);
    expect(event.alerts).toEqual(vectors.events.withReminder.alerts);
  });

  it('repeats events on the plugin\'s dates', () => {
    for (const { name, event, dates } of vectors.repetitions) {
      expect(expandRecurrence(event), name).toEqual(dates);
    }
  });
});

describe('writing what the plugin reads', () => {
  it('puts the same fields on the server as the plugin', async () => {
    const key = await importCalendarKey(vectors.calendarKey.payload);
    const strip = (e: Record<string, unknown>) => ({ ...e, description: '<payload>' });
    expect(strip(await encryptCalendarEvent(vectors.events.input, key))).toEqual(strip(vectors.events.encrypted));
    expect(strip(await encryptCalendarEvent(vectors.events.withReminder, key, { keepClear: true })))
      .toEqual(strip(vectors.events.encryptedWithReminder));
  });

  it('encrypts the same payload, field for field and in order', async () => {
    const key = await importCalendarKey(vectors.calendarKey.payload);
    const mine = JSON.parse(await decryptString((await encryptCalendarEvent(vectors.events.input, key)).description as string, key));
    const theirs = JSON.parse(await decryptString(vectors.events.encrypted.description, key));
    expect(Object.keys(mine)).toEqual([...SENSITIVE_FIELDS]);
    expect(mine).toEqual(theirs);
  });

  it('seals the calendar key so the member\'s key opens it', async () => {
    const sealed = await sealCalendarKey(vectors.calendarKey.payload, [vectors.key.public]);
    expect(sealed).toMatch(/^-----BEGIN PGP MESSAGE-----/);
    expect(await openCalendarKey(sealed, [await privateKey()])).toEqual(vectors.calendarKey.payload);
  });

  it('makes a copy for each later date, without participants or reminders', () => {
    const base = { ...vectors.events.input, alerts: vectors.events.withReminder.alerts, ...vectors.repetitions[1].event };
    const copies = occurrenceCopies(base);
    const dates = vectors.repetitions[1].dates as string[];
    expect(copies.map((c) => c.start)).toEqual(dates.slice(1));
    for (const copy of copies) {
      expect(copy.uid).toMatch(/^[A-Za-z0-9._:-]+-r\d+$/);
      expect(copy.participants).toBeUndefined();
      expect(copy.alerts).toBeUndefined();
      expect(copy.recurrenceRules).toBeUndefined();
      expect(copy.title).toBe('Dentist');
      expect(copy.locations).toEqual(vectors.events.input.locations);
    }
    expect(new Set(copies.map((c) => c.uid)).size).toBe(copies.length);
  });

  it('starts all-day copies at midnight with no zone', () => {
    const copies = occurrenceCopies({ title: 'Birthday', ...vectors.repetitions[5].event, duration: 'P1D' });
    expect(copies[0]).toMatchObject({ start: '2032-02-29T00:00:00', showWithoutTime: true, timeZone: null, duration: 'P1D' });
  });
});
