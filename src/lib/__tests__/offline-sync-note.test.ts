// The offline sync's note (lib/offline-sync-note): what it says in each
// phase, and its motion, which never needs the layout to move.
import { describe, expect, it } from 'vitest';
import { NOTE_MS, noteMotion, syncNoteContent } from '../offline-sync-note';
import type { SyncState } from '../../stores/offline-cache-store';

const t = (_key: string, fallback?: string, params?: Record<string, string | number>) =>
  (fallback ?? '').replace(/\{(\w+)\}/g, (m, k: string) => (params && k in params ? String(params[k]) : m));
const bytes = (n: number) => `${n} B`;
const state = (s: Partial<SyncState>): SyncState => ({ phase: 'idle', total: 0, completed: 0, fetched: 0, bytes: 0, ...s });

describe('what the note says', () => {
  it('shows nothing while idle', () => {
    expect(syncNoteContent(state({}), t, bytes)).toBeNull();
  });

  it('shows the sync running, with its progress and a way to stop it', () => {
    const scanning = syncNoteContent(state({ phase: 'scanning' }), t, bytes)!;
    expect(scanning).toMatchObject({ kind: 'progress', title: 'Syncing offline mail', progress: 0, cancel: true, sticky: false });
    const fetching = syncNoteContent(state({ phase: 'fetching', total: 8, completed: 2, bytes: 512 }), t, bytes)!;
    expect(fetching).toMatchObject({ kind: 'progress', subtitle: '2/8 • 512 B', progress: 0.25, cancel: true });
  });

  it('keeps the progress within the bar', () => {
    expect(syncNoteContent(state({ phase: 'fetching', total: 0 }), t, bytes)!.progress).toBe(0);
    expect(syncNoteContent(state({ phase: 'fetching', total: 2, completed: 3 }), t, bytes)!.progress).toBe(1);
  });

  it('says the offline mail is ready, then goes by itself', () => {
    const done = syncNoteContent(state({ phase: 'done', fetched: 0 }), t, bytes)!;
    expect(done).toMatchObject({ kind: 'done', title: 'Offline mail ready', subtitle: 'Already up to date', cancel: false, sticky: false, progress: null });
    expect(syncNoteContent(state({ phase: 'done', fetched: 3, bytes: 9 }), t, bytes)!.subtitle).toContain('9 B');
  });

  it('says a sync was cancelled, then goes by itself', () => {
    expect(syncNoteContent(state({ phase: 'cancelled', completed: 1, total: 4 }), t, bytes)).toMatchObject({
      kind: 'cancelled', subtitle: '1/4 processed', sticky: false,
    });
  });

  it('keeps a failure until it is dismissed', () => {
    expect(syncNoteContent(state({ phase: 'error', message: 'Quota' }), t, bytes)).toMatchObject({
      kind: 'error', title: 'Offline sync failed', subtitle: 'Quota', sticky: true, cancel: false,
    });
    expect(syncNoteContent(state({ phase: 'error' }), t, bytes)!.subtitle).toBe('Unable to download');
  });
});

describe('the note\'s motion', () => {
  it('comes in, draws its check, holds, then fades out', () => {
    expect(noteMotion(0, 'done', 0, true)).toMatchObject({ appear: 0, badge: 0, check: 0, leave: 0, settled: false });
    const drawn = noteMotion(NOTE_MS.checkDelay + NOTE_MS.check, 'done', 0, true);
    expect(drawn).toMatchObject({ appear: 1, badge: 1, check: 1, leave: 0, settled: false });
    expect(noteMotion(NOTE_MS.hold + NOTE_MS.exit / 2, 'done', 0, true).leave).toBeCloseTo(0.5);
    expect(noteMotion(NOTE_MS.hold + NOTE_MS.exit, 'done', 0, true)).toMatchObject({ leave: 1, settled: true });
  });

  it('starts drawing the check only after its disc has begun to grow', () => {
    expect(noteMotion(NOTE_MS.checkDelay, 'done', 0, true).check).toBe(0);
    expect(noteMotion(NOTE_MS.checkDelay, 'done', 0, true).badge).toBeGreaterThan(0);
  });

  it('does not come in again when a running sync finishes', () => {
    expect(noteMotion(0, 'done', 1, true).appear).toBe(1);
  });

  it('keeps a sync that ends at once out of sight until it is done', () => {
    for (const animate of [true, false]) {
      expect(noteMotion(NOTE_MS.runningDelay - 1, 'progress', 0, animate)).toMatchObject({ appear: 0, settled: false });
    }
  });

  it('settles a running sync or a failure once it is in, and keeps it', () => {
    expect(noteMotion(NOTE_MS.runningDelay + NOTE_MS.enter, 'progress', 0, true)).toMatchObject({ appear: 1, leave: 0, settled: true });
    expect(noteMotion(NOTE_MS.hold * 10, 'error', 0, true)).toMatchObject({ leave: 0, settled: true });
  });

  it('puts everything in place at once without motion, and goes at once when its time is up', () => {
    expect(noteMotion(0, 'done', 0, false)).toMatchObject({ appear: 1, badge: 1, check: 1, leave: 0, settled: false });
    expect(noteMotion(NOTE_MS.hold - 1, 'done', 0, false).leave).toBe(0);
    expect(noteMotion(NOTE_MS.hold, 'done', 0, false)).toMatchObject({ leave: 1, settled: true });
    expect(noteMotion(0, 'error', 0, false)).toMatchObject({ appear: 1, settled: true });
  });
});
