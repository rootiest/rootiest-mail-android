// Opening a message out of its row (components/ExpandFromRow): the row that
// was pressed leaves its place on screen here, with what it shows of the
// message, and the reader, opening just after, grows out of it. A place older than a moment belongs to some other
// press and is ignored.

export interface RowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the row shows of the message: the card shows it while the message itself loads. */
export interface RowSummary {
  subject: string;
  name: string;
  email?: string;
  snippet?: string;
}

export interface OpenOrigin extends RowRect {
  summary?: RowSummary;
}

const FRESH_MS = 1500;
let origin: { rect: OpenOrigin; at: number } | null = null;

/** The pressed row's place in the window (measureInWindow), and what it shows. */
export function setOpenOrigin(rect: OpenOrigin, now = Date.now()): void {
  origin = rect.width > 0 && rect.height > 0 ? { rect, at: now } : null;
}

/** A recent row place, if the next open should grow out of it. */
export function peekOpenOrigin(now = Date.now()): OpenOrigin | null {
  return origin && now - origin.at <= FRESH_MS ? origin.rect : null;
}

/** The row place for the reader that is opening, used once. */
export function takeOpenOrigin(now = Date.now()): OpenOrigin | null {
  const rect = peekOpenOrigin(now);
  origin = null;
  return rect;
}

/** Where the card is `t` of the way (0 to 1) from the row to the full screen. */
export function expandFrame(row: RowRect, screen: { width: number; height: number }, t: number): RowRect {
  'worklet';
  return {
    x: row.x * (1 - t),
    y: row.y * (1 - t),
    width: row.width + (screen.width - row.width) * t,
    height: row.height + (screen.height - row.height) * t,
  };
}

/** The longest step one frame may take: a frame that came late (the UI thread held up) moves on by this much, not by the whole wait. */
export const MAX_FRAME_STEP_MS = 34;

/**
 * The animation's place (0 to 1) after a frame `dt` ms after the last: it
 * moves with the frames, so a held-up frame pauses it rather than skipping
 * the part it missed.
 */
export function motionStep(t: number, dt: number, duration: number): number {
  'worklet';
  if (duration <= 0) return 1;
  const step = Math.min(Math.max(dt, 0), MAX_FRAME_STEP_MS) / duration;
  return Math.min(1, t + step);
}
