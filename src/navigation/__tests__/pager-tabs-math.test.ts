// The tab pager's geometry (navigation/PagerTabs): where each page sits,
// how a finger on the bar moves the pager, and where a release settles.
import { describe, expect, it } from 'vitest';
import { indicatorCenter, interpolateClamped, pageOffset, scrubPosition, settlePage, visiblePages } from '../pager-tabs-math';

const CENTERS = [40, 120, 200, 280, 360];

describe('pages', () => {
  it('sit side by side, and only the one or two the pager is between show', () => {
    expect(pageOffset(1, 1, 400)).toBe(0);
    expect(pageOffset(2, 1.25, 400)).toBe(300);
    expect(pageOffset(1, 1.25, 400)).toBe(-100);
    expect(pageOffset(3, 1.25, 400)).toBeNull();
    expect(pageOffset(0, 1, 400)).toBeNull();
    expect(visiblePages(1.25, 5)).toEqual([1, 2]);
    expect(visiblePages(2, 5)).toEqual([2]);
  });
});

describe('a finger on the bar', () => {
  it('moves the pager one tab for each tab it passes', () => {
    expect(scrubPosition(0, 80, CENTERS)).toBeCloseTo(1);
    expect(scrubPosition(0, 40, CENTERS)).toBeCloseTo(0.5);
    expect(scrubPosition(2, -120, CENTERS)).toBeCloseTo(0.5);
  });

  it('stops at the first and last tabs', () => {
    expect(scrubPosition(0, -200, CENTERS)).toBe(0);
    expect(scrubPosition(4, 500, CENTERS)).toBe(4);
  });

  it('keeps the highlight under it', () => {
    expect(indicatorCenter(1.5, CENTERS)).toBeCloseTo(160);
    expect(indicatorCenter(scrubPosition(1, 30, CENTERS), CENTERS)).toBeCloseTo(150);
  });

  it('skips a tab the pager cannot show, as its centres leave it out', () => {
    // Contacts (160) unavailable: the pager goes Calendar (80) to Files (240).
    expect(scrubPosition(1, 160, [0, 80, 240, 320])).toBeCloseTo(2);
  });
});

describe('on release', () => {
  it('settles on the nearest tab', () => {
    expect(settlePage(1.4, 0, 5)).toBe(1);
    expect(settlePage(1.6, 0, 5)).toBe(2);
  });

  it('moves on in the direction of a flick', () => {
    expect(settlePage(1.2, 900, 5)).toBe(2);
    expect(settlePage(1.8, -900, 5)).toBe(1);
    expect(settlePage(2, 900, 5)).toBe(2);
  });

  it('stays within the tabs', () => {
    expect(settlePage(4, 900, 5)).toBe(4);
    expect(settlePage(0, -900, 5)).toBe(0);
  });
});

describe('interpolation', () => {
  it('clamps to the ends', () => {
    expect(interpolateClamped(-5, [0, 10], [1, 2])).toBe(1);
    expect(interpolateClamped(15, [0, 10], [1, 2])).toBe(2);
    expect(interpolateClamped(5, [0, 10], [1, 2])).toBe(1.5);
  });
});
