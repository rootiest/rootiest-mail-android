// A message opened by a tap on its row grows out of the row, and shrinks back
// into it on Back (components/ExpandFromRow).
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { expandFrame, MAX_FRAME_STEP_MS, motionStep, peekOpenOrigin, setOpenOrigin, takeOpenOrigin } from '../open-from-row';

const ROW = { x: 0, y: 200, width: 400, height: 100 };
const SCREEN = { width: 400, height: 800 };

describe('the pressed row', () => {
  it('is kept for the reader that opens just after', () => {
    setOpenOrigin(ROW, 1000);
    expect(peekOpenOrigin(1500)).toEqual(ROW);
    expect(takeOpenOrigin(1500)).toEqual(ROW);
  });

  it('is used once', () => {
    setOpenOrigin(ROW, 1000);
    takeOpenOrigin(1100);
    expect(takeOpenOrigin(1200)).toBeNull();
  });

  it('is forgotten after a moment: a later open belongs to some other press', () => {
    setOpenOrigin(ROW, 1000);
    expect(takeOpenOrigin(4000)).toBeNull();
  });

  it('keeps what the row showed with it', () => {
    const summary = { subject: 'Hello', name: 'Ada', snippet: 'Hi there' };
    setOpenOrigin({ ...ROW, summary }, 1000);
    expect(takeOpenOrigin(1100)?.summary).toEqual(summary);
  });

  it('is not kept when it has no size (not laid out)', () => {
    setOpenOrigin({ x: 0, y: 0, width: 0, height: 0 }, 1000);
    expect(peekOpenOrigin(1000)).toBeNull();
  });
});

describe('the card between the row and the screen', () => {
  it('starts on the row', () => {
    expect(expandFrame(ROW, SCREEN, 0)).toEqual(ROW);
  });

  it('ends on the whole screen', () => {
    expect(expandFrame(ROW, SCREEN, 1)).toEqual({ x: 0, y: 0, width: 400, height: 800 });
  });

  it('is in between half way', () => {
    expect(expandFrame(ROW, SCREEN, 0.5)).toEqual({ x: 0, y: 100, width: 400, height: 450 });
  });
});

describe('the motion, frame by frame', () => {
  it('moves on by the time since the last frame', () => {
    expect(motionStep(0, 16, 400)).toBeCloseTo(0.04);
  });

  it('pauses through a held-up frame instead of jumping past it', () => {
    expect(motionStep(0.1, 600, 400)).toBeCloseTo(0.1 + MAX_FRAME_STEP_MS / 400);
  });

  it('stops at the end', () => {
    expect(motionStep(0.99, 16, 400)).toBe(1);
  });

  it('is over at once with no duration (motion off)', () => {
    expect(motionStep(0, 16, 0)).toBe(1);
  });
});

describe('opening from the row', () => {
  const SRC = path.resolve(__dirname, '../..');
  const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

  it('measures the row when it is pressed, in the mail lists', () => {
    expect(read('screens/EmailListScreen.tsx')).toContain('setOpenOrigin(');
    expect(read('screens/UnifiedInboxScreen.tsx')).toContain('setOpenOrigin(');
  });

  it('asks for it only when motion is on and a row was pressed', () => {
    for (const file of ['screens/MailTab.tsx', 'screens/UnifiedInboxScreen.tsx']) {
      expect(read(file), file).toMatch(/animate && peekOpenOrigin\(\)/);
      expect(read(file), file).toContain('fromRow: true');
    }
  });

  it('has its own setting, on by default and kept on the device', () => {
    for (const file of ['screens/MailTab.tsx', 'screens/UnifiedInboxScreen.tsx']) {
      expect(read(file), file).toContain('const animate = useShouldAnimate() && openFromRow;');
    }
    const store = read('stores/settings-store.ts');
    expect(store).toContain('openFromRow: true,');
    expect(store).toMatch(/DEVICE_LOCAL_KEYS[\s\S]*'openFromRow'/);
  });

  it('offers the setting only while animations are on', () => {
    const settings = read('components/settings/AccessibilitySettings.tsx');
    expect(settings).toMatch(/\{animate && \(\s+<SettingItem\s+label=\{t\('settings\.accessibility\.open_from_row\.label'/);
  });

  it('shows the reader over the list, which stays drawn underneath', () => {
    expect(read('../App.tsx')).toMatch(/fromRow\s+\? \{ presentation: 'transparentModal', animation: 'none' \}/);
  });

  it('wraps the reader in the card', () => {
    expect(read('screens/EmailThreadScreen.tsx')).toContain('<ExpandFromRow');
  });

  it('lets the message go before the card shrinks, and covers it rather than fading it', () => {
    const card = read('components/ExpandFromRow.tsx');
    expect(card).toContain('const covered = () => setReady(false);');
    expect(card).toContain('{ready ? children : null}');
    expect(card).toMatch(/opacity: 1 - reveal\.value/);
  });

  it('carries what the row showed, for the preview the card shows while the message loads', () => {
    for (const file of ['screens/EmailListScreen.tsx', 'screens/UnifiedInboxScreen.tsx']) {
      expect(read(file), file).toMatch(/setOpenOrigin\(\{ x, y, width, height, summary \}\)/);
    }
    expect(read('screens/EmailThreadScreen.tsx')).toContain('preview={(summary) => <ReaderPreview summary={summary} />}');
  });

  it('cuts the preview with the card rather than stretching it', () => {
    const card = read('components/ExpandFromRow.tsx');
    expect(card).toContain("overflow: 'hidden'");
    expect(card).toContain("transformOrigin: 'left top'");
    expect(card).toMatch(/scaleX: sc\.width \/ Math\.max\(1, f\.width\)/);
  });

  it('keeps the row and the screen in shared values, which the UI thread reads at once', () => {
    const card = read('components/ExpandFromRow.tsx');
    expect(card).toContain('useSharedValue<RowRect | null>(null)');
    expect(card).not.toMatch(/useState<RowRect/);
  });
});
