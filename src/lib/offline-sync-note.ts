// The offline mail sync's note (components/OfflineSyncNote): a small card
// near the bottom of the screen, over the content, at the height of the
// compose button. It used to be a banner above the header that pushed the
// header down while it showed. What the note says in each sync phase, and
// where its motion is a given time after the phase began.

import type { SyncState } from '../stores/offline-cache-store';

type Translate = (key: string, fallback?: string, params?: Record<string, string | number>) => string;

export type SyncNoteKind = 'progress' | 'done' | 'cancelled' | 'error';

export interface SyncNoteContent {
  kind: SyncNoteKind;
  title: string;
  subtitle: string;
  /** Share done, 0 to 1, while the sync runs; null otherwise. */
  progress: number | null;
  /** The sync can be stopped from the note. */
  cancel: boolean;
  /** The note stays until it is dismissed: a failure the user should see. */
  sticky: boolean;
}

/** What the note shows for a sync state; null when there is nothing to show. */
export function syncNoteContent(
  sync: SyncState,
  t: Translate,
  formatBytes: (bytes: number) => string,
): SyncNoteContent | null {
  switch (sync.phase) {
    case 'scanning':
      return {
        kind: 'progress',
        title: t('offline.sync.syncing', 'Syncing offline mail'),
        subtitle: t('settings.offline.scanning', 'Scanning recent mail…'),
        progress: 0,
        cancel: true,
        sticky: false,
      };
    case 'fetching':
      return {
        kind: 'progress',
        title: t('offline.sync.syncing', 'Syncing offline mail'),
        subtitle: `${sync.completed}/${sync.total} • ${formatBytes(sync.bytes)}`,
        progress: sync.total > 0 ? Math.min(1, sync.completed / sync.total) : 0,
        cancel: true,
        sticky: false,
      };
    case 'done':
      return {
        kind: 'done',
        title: t('offline.sync.ready', 'Offline mail ready'),
        subtitle: sync.fetched > 0
          ? t(
            'offline.sync.cached_count',
            '{count, plural, one {# new message cached} other {# new messages cached}} • {size}',
            { count: sync.fetched, size: formatBytes(sync.bytes) },
          )
          : t('offline.sync.up_to_date', 'Already up to date'),
        progress: null,
        cancel: false,
        sticky: false,
      };
    case 'cancelled':
      return {
        kind: 'cancelled',
        title: t('offline.sync.cancelled', 'Sync cancelled'),
        subtitle: t('offline.sync.processed', '{completed}/{total} processed', { completed: sync.completed, total: sync.total }),
        progress: null,
        cancel: false,
        sticky: false,
      };
    case 'error':
      return {
        kind: 'error',
        title: t('offline.sync.failed', 'Offline sync failed'),
        subtitle: sync.message ?? t('offline.sync.unable_to_download', 'Unable to download'),
        progress: null,
        cancel: false,
        sticky: true,
      };
    default:
      return null;
  }
}

/** The note's timings, in ms. */
export const NOTE_MS = {
  /** A running sync shows only after this long: most start-up syncs find nothing new and end sooner. */
  runningDelay: 700,
  /** Fade and rise in. */
  enter: 200,
  /** The check's disc grows in. */
  badge: 240,
  /** The check starts drawing this long after the phase began... */
  checkDelay: 140,
  /** ...and takes this long. */
  check: 320,
  /** A finished or cancelled sync starts to leave this long after it showed... */
  hold: 2600,
  /** ...and fades out over this long. */
  exit: 320,
} as const;

export interface NoteMotion {
  /** 0 to 1: the note fading and rising in. */
  appear: number;
  /** 0 to 1: the check's disc growing in. */
  badge: number;
  /** 0 to 1: the check drawn. */
  check: number;
  /** 0 to 1: the note fading out. */
  leave: number;
  /** Nothing moves any more (a note that leaves has gone). */
  settled: boolean;
}

function clamp01(x: number): number {
  'worklet';
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

/**
 * Where the note's motion is `ms` after its phase began. A note that was
 * already showing (`from`, its `appear` at that time) goes on from there.
 * Without motion (`animate` false) everything is in place at once, and a
 * note that leaves goes at once when its time is up.
 */
export function noteMotion(ms: number, kind: SyncNoteKind, from: number, animate: boolean): NoteMotion {
  'worklet';
  const leaves = kind === 'done' || kind === 'cancelled';
  const done = kind === 'done';
  const delay = kind === 'progress' && from <= 0 ? NOTE_MS.runningDelay : 0;
  if (!animate) {
    const appear = ms >= delay ? 1 : 0;
    const gone = leaves && ms >= NOTE_MS.hold;
    const drawn = done ? 1 : 0;
    return { appear, badge: drawn, check: drawn, leave: gone ? 1 : 0, settled: leaves ? gone : appear >= 1 };
  }
  const appear = from + (1 - from) * clamp01((ms - delay) / NOTE_MS.enter);
  const badge = done ? clamp01(ms / NOTE_MS.badge) : 0;
  const check = done ? clamp01((ms - NOTE_MS.checkDelay) / NOTE_MS.check) : 0;
  const leave = leaves ? clamp01((ms - NOTE_MS.hold) / NOTE_MS.exit) : 0;
  return { appear, badge, check, leave, settled: leaves ? leave >= 1 : appear >= 1 };
}
