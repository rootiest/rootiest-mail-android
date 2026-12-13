// Repeating events under calendar encryption, as the webmail's Encryption
// plugin saves them (rootiest-encryption-plugin src/calendar/expand.ts,
// upstream paulhenry46/calendar-plugin). The server can't repeat an event
// whose start it can't read, so a repeating event is saved as separate
// events: the first keeps the event's own start, and one copy is made for
// each later date the rule gives, up to 366 and two years ahead when the
// rule has no end. The dates are worked out as the plugin does, so both
// clients make the same copies of the same event.

import type { CalendarEvent, RecurrenceRule } from '../../../api/types';

// 366, as upstream's README says (its code had 53).
export const MAX_OCCURRENCES = 366;
const DEFAULT_HORIZON_YEARS = 2;
const DOW = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];
const DAY_MS = 86_400_000;

type Rule = Partial<RecurrenceRule> & { frequency?: string; firstDayOfWeek?: string };

/** A LocalDateTime (or date) read as UTC fields, so no time zone moves it. */
export function parseLocal(s: string): Date {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2}))?/);
  if (!m) throw new Error(`Invalid date: ${s}`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)));
}

export function formatLocal(d: Date, dateOnly: boolean): string {
  const iso = d.toISOString();
  return dateOnly ? iso.slice(0, 10) : iso.slice(0, 19);
}

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

function nthWeekday(y: number, m: number, dow: number, n: number): number | null {
  const dim = daysInMonth(y, m);
  if (n > 0) {
    const offset = (dow - new Date(Date.UTC(y, m, 1)).getUTCDay() + 7) % 7;
    const day = 1 + offset + (n - 1) * 7;
    return day <= dim ? day : null;
  }
  const offset = (new Date(Date.UTC(y, m, dim)).getUTCDay() - dow + 7) % 7;
  const day = dim - offset + (n + 1) * 7;
  return day >= 1 ? day : null;
}

function periodDays(rule: Rule, start: Date, k: number): Date[] {
  const interval = Math.max(1, rule.interval || 1);
  const y0 = start.getUTCFullYear();
  const m0 = start.getUTCMonth();
  const midnight = Date.UTC(y0, m0, start.getUTCDate());
  const out: Date[] = [];

  switch (rule.frequency) {
    case 'daily':
      out.push(new Date(midnight + k * interval * DAY_MS));
      break;

    case 'weekly': {
      const fdow = DOW.indexOf(rule.firstDayOfWeek ?? 'mo');
      const weekStart = midnight - ((start.getUTCDay() - fdow + 7) % 7) * DAY_MS + k * interval * 7 * DAY_MS;
      if (rule.byDay?.length) {
        const offsets = rule.byDay
          .map((d) => (DOW.indexOf(d.day.toLowerCase()) - fdow + 7) % 7)
          .sort((a, b) => a - b);
        for (const o of offsets) out.push(new Date(weekStart + o * DAY_MS));
      } else {
        out.push(new Date(weekStart + ((start.getUTCDay() - fdow + 7) % 7) * DAY_MS));
      }
      break;
    }

    case 'monthly': {
      const total = m0 + k * interval;
      const y = y0 + Math.floor(total / 12);
      const m = ((total % 12) + 12) % 12;
      const dim = daysInMonth(y, m);
      if (rule.byDay?.length) {
        for (const nd of rule.byDay) {
          const dow = DOW.indexOf(nd.day.toLowerCase());
          if (nd.nthOfPeriod) {
            const d = nthWeekday(y, m, dow, nd.nthOfPeriod);
            if (d) out.push(new Date(Date.UTC(y, m, d)));
          } else {
            for (let d = 1; d <= dim; d++) {
              if (new Date(Date.UTC(y, m, d)).getUTCDay() === dow) out.push(new Date(Date.UTC(y, m, d)));
            }
          }
        }
      } else {
        const days = rule.byMonthDay?.length ? rule.byMonthDay : [start.getUTCDate()];
        for (const d of days) {
          const day = d < 0 ? dim + d + 1 : d;
          if (day >= 1 && day <= dim) out.push(new Date(Date.UTC(y, m, day)));
        }
      }
      break;
    }

    case 'yearly': {
      const y = y0 + k * interval;
      const m = m0;
      const d = start.getUTCDate();
      if (d <= daysInMonth(y, m)) out.push(new Date(Date.UTC(y, m, d)));
      break;
    }

    default:
      throw new Error(`Unsupported frequency: ${rule.frequency}`);
  }
  return out.sort((a, b) => a.getTime() - b.getTime());
}

/** The starts the event's first rule gives, its own start first (expand.ts expandRecurrence). */
export function expandRecurrence(event: Pick<Partial<CalendarEvent>, 'start' | 'showWithoutTime' | 'recurrenceRules'>): string[] {
  const rule = event.recurrenceRules?.[0] as Rule | undefined;
  if (!rule || !event.start) return [];

  const start = parseLocal(event.start);
  const timeMs = start.getTime() % DAY_MS;
  const dateOnly = !!event.showWithoutTime;

  let limit = new Date(start);
  limit.setUTCFullYear(limit.getUTCFullYear() + DEFAULT_HORIZON_YEARS);
  if (rule.until) {
    const u = parseLocal(rule.until);
    if (!rule.until.includes('T')) u.setUTCHours(23, 59, 59);
    limit = u;
  }
  const maxCount = Math.min(rule.count ?? Infinity, MAX_OCCURRENCES);

  const result: string[] = [];
  for (let k = 0; k < 5000 && result.length < maxCount; k++) {
    for (const day of periodDays(rule, start, k)) {
      const occ = new Date(day.getTime() + timeMs);
      if (occ < start) continue;
      if (rule.until || !rule.count) {
        if (occ > limit) return result;
      }
      result.push(formatLocal(occ, dateOnly));
      if (result.length >= maxCount) return result;
    }
  }
  return result;
}

const sanitizeUid = (s: string) => s.replace(/[^A-Za-z0-9._:-]/g, '-');

function randomUuid(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c!.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The copies of a repeating event after its first date, as plain events to
 * encrypt and create. The plugin makes them through the webmail's
 * createEvent, which keeps the title, the description, the start, the
 * length and the zone; the copies here also keep the places. Never the
 * participants or reminders: no invitations go out for them, and the
 * plugin's have none. Each gets its own uid, `<uuid>-r<n>` as the plugin's.
 */
export function occurrenceCopies(base: Partial<CalendarEvent>, defaultTimeZone?: string | null): Partial<CalendarEvent>[] {
  if (!base.start) return [];
  const allDay = !!base.showWithoutTime;
  const initialStart = formatLocal(parseLocal(base.start), allDay);
  const others = expandRecurrence(base).filter((s) => s !== initialStart);
  return others.map((start, i) => {
    const copy: Partial<CalendarEvent> = {
      uid: `${sanitizeUid(randomUuid()).slice(0, 100)}-r${i + 1}`,
      title: base.title ?? '',
      start: allDay ? `${start.slice(0, 10)}T00:00:00` : start,
      duration: base.duration || (allDay ? 'P1D' : undefined),
      timeZone: allDay ? null : (base.timeZone ?? defaultTimeZone ?? null),
      showWithoutTime: allDay,
      status: 'confirmed',
      freeBusyStatus: 'busy',
    };
    if (base.description?.trim()) copy.description = base.description.trim();
    if (base.descriptionContentType) copy.descriptionContentType = base.descriptionContentType;
    if (base.locations) copy.locations = base.locations;
    if (base.virtualLocations) copy.virtualLocations = base.virtualLocations;
    return copy;
  });
}
