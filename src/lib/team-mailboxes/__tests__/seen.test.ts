import { describe, expect, it } from 'vitest';
import { MAX_SEEN_BYTES, decodeSeen, encodeSeen, isUnseen, markThreadSeen, mergeSeen, type SeenMap } from '../seen';

const M = 60_000;

describe('seen notes', () => {
  it('comes back the same from storage, without what the first visit covers', () => {
    const map: SeenMap = { g: { baseline: 100 * M, threads: { t1: 200 * M, old: 50 * M } } };
    expect(decodeSeen(JSON.parse(JSON.stringify(encodeSeen(map))))).toEqual({ g: { baseline: 100 * M, threads: { t1: 200 * M } } });
    expect(decodeSeen({ v: 2, a: {} })).toEqual({});
    expect(decodeSeen('nonsense')).toEqual({});
  });

  it('drops the conversations seen longest ago to stay small', () => {
    const threads = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`thread${i}`, (1000 + i) * M]));
    const value = encodeSeen({ g: { baseline: M, threads } });
    expect(JSON.stringify(value).length).toBeLessThanOrEqual(MAX_SEEN_BYTES);
    expect(value.a.g.s.thread499).toBeDefined();
    expect(value.a.g.s.thread0).toBeUndefined();
  });

  it('marks only forwards', () => {
    const map: SeenMap = { g: { baseline: 100, threads: { t1: 300 } } };
    expect(markThreadSeen(map, 'g', 't1', 200)).toBe(map);
    expect(isUnseen(map.g, 't1', 300)).toBe(false);
    expect(isUnseen(map.g, 't1', 301)).toBe(true);
    expect(isUnseen(undefined, 't1', 301)).toBe(false);
  });

  it('keeps the later look of two devices, and the stored first visit', () => {
    const stored: SeenMap = { g: { baseline: 100, threads: { a: 200, b: 400 } } };
    const mine: SeenMap = { g: { baseline: 500, threads: { a: 300, b: 350 } }, h: { baseline: 7, threads: {} } };
    expect(mergeSeen(stored, mine)).toEqual({ g: { baseline: 100, threads: { a: 300, b: 400 } }, h: { baseline: 7, threads: {} } });
  });
});
