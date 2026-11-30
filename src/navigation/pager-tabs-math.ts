// The tab pager's geometry (navigation/PagerTabs). Positions are in pages:
// 0 is the first tab the pager can show, 1.5 is halfway between the second
// and the third. Each function runs on the UI thread too ('worklet').

/** Where a page sits while the pager is at `pos`: its x offset, or null when none of it shows. */
export function pageOffset(page: number, pos: number, width: number): number | null {
  'worklet';
  const d = page - pos;
  if (d <= -1 || d >= 1) return null;
  return d * width;
}

/** Piecewise-linear interpolation of `x` over increasing `xs`, clamped to the ends. */
export function interpolateClamped(x: number, xs: readonly number[], ys: readonly number[]): number {
  'worklet';
  const n = xs.length;
  if (n === 0) return 0;
  if (n === 1 || x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  for (let i = 1; i < n; i++) {
    if (x <= xs[i]) {
      const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1] || 1);
      return ys[i - 1] + t * (ys[i] - ys[i - 1]);
    }
  }
  return ys[n - 1];
}

/**
 * The pager position for a finger dragged along the bar: `centers` are the
 * x centres of the tabs it can show, `startPage` the tab it started on, `dx`
 * how far it has moved. Over the bar, the finger is where the highlight is.
 */
export function scrubPosition(startPage: number, dx: number, centers: readonly number[]): number {
  'worklet';
  if (centers.length === 0) return 0;
  const pages = centers.map((_, i) => i);
  const startX = interpolateClamped(startPage, pages, centers);
  return interpolateClamped(startX + dx, centers, pages);
}

/** The highlight's centre for a pager position. */
export function indicatorCenter(pos: number, centers: readonly number[]): number {
  'worklet';
  return interpolateClamped(pos, centers.map((_, i) => i), centers);
}

/**
 * The page a released drag settles on: a quick flick moves on in its
 * direction (at most one page past where the finger let go), otherwise the
 * nearest page.
 */
export function settlePage(pos: number, velocityX: number, count: number): number {
  'worklet';
  const last = Math.max(0, count - 1);
  let target: number;
  if (velocityX > 500) target = Math.ceil(pos - 0.01);
  else if (velocityX < -500) target = Math.floor(pos + 0.01);
  else target = Math.round(pos);
  return Math.min(last, Math.max(0, target));
}

/** The pages a pager at `pos` shows, so they can be drawn: the one or two it sits between. */
export function visiblePages(pos: number, count: number): number[] {
  'worklet';
  const lo = Math.max(0, Math.floor(pos));
  const hi = Math.min(count - 1, Math.ceil(pos));
  return lo === hi ? [lo] : [lo, hi];
}

/**
 * Where a page sits during a jump of more than one tab (Mail to Settings):
 * the two slide as if they were neighbours, and the tabs between them stay
 * out of view. `t` runs from 0 to 1.
 */
export function jumpOffset(page: number, from: number, to: number, t: number, width: number): number | null {
  'worklet';
  const dir = to > from ? 1 : -1;
  if (page === from) return -dir * t * width;
  if (page === to) return dir * (1 - t) * width;
  return null;
}

/** Whether the tabs load all at once after start-up: the setting, or by default unless the phone is short of memory. */
export function preloadAllTabs(setting: 'auto' | 'on' | 'off', lowMemory: boolean): boolean {
  return setting === 'on' || (setting === 'auto' && !lowMemory);
}
