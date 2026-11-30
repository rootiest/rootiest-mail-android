// Haptic feedback (Settings > Accessibility > Haptic feedback): the switch,
// the long-press buzz and where the app gives it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const native = vi.hoisted(() => ({ performAndroidHapticsAsync: vi.fn(async () => undefined) }));
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-haptics', () => ({
  AndroidHaptics: new Proxy({}, { get: (_t, k) => String(k) }),
  ImpactFeedbackStyle: {},
  NotificationFeedbackType: {},
  performAndroidHapticsAsync: native.performAndroidHapticsAsync,
  selectionAsync: vi.fn(async () => undefined),
  impactAsync: vi.fn(async () => undefined),
  notificationAsync: vi.fn(async () => undefined),
}));

import { haptic, setHapticsEnabled, withLongPressHaptic } from '../haptics';

const SRC = path.resolve(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8');

beforeEach(() => {
  native.performAndroidHapticsAsync.mockClear();
  setHapticsEnabled(true);
});

describe('haptic feedback', () => {
  it("uses Android's own long-press and switch feedback", () => {
    haptic('longPress');
    haptic('toggleOn');
    expect(native.performAndroidHapticsAsync.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['Long_Press', 'Toggle_On']);
  });

  it('is silent when switched off', () => {
    setHapticsEnabled(false);
    haptic('longPress');
    expect(native.performAndroidHapticsAsync).not.toHaveBeenCalled();
  });

  it('buzzes before a long press runs, and leaves a missing one missing', () => {
    const run = vi.fn();
    withLongPressHaptic(run)!('a');
    expect(native.performAndroidHapticsAsync).toHaveBeenCalledWith('Long_Press');
    expect(run).toHaveBeenCalledWith('a');
    expect(withLongPressHaptic(undefined)).toBeUndefined();
  });
});

describe('the app', () => {
  it('follows the setting', () => {
    expect(fs.readFileSync(path.join(SRC, '../App.tsx'), 'utf8')).toContain('React.useEffect(() => { setHapticsEnabled(hapticFeedback); }, [hapticFeedback]);');
  });

  it('buzzes when a long press starts a selection, and on each message added', () => {
    const list = read('screens/EmailListScreen.tsx');
    expect(list).toMatch(/haptic\('longPress'\);\n\s+onLongPress\(key\);/);
    expect(list).toMatch(/if \(selectionModeRef\.current\) \{\n\s+haptic\('selection'\);/);
  });

  it('buzzes on the long presses that open menus', () => {
    for (const file of ['screens/FilesScreen.tsx', 'screens/ContactsScreen.tsx', 'components/SidebarDrawer.tsx', 'components/email/AttachmentChips.tsx', 'components/calendar/EventCard.tsx']) {
      expect(read(file), file).toContain('onLongPress={withLongPressHaptic(');
    }
  });

  it('buzzes on switches and destructive choices', () => {
    expect(read('components/ToggleSwitch.tsx')).toContain("haptic(value ? 'toggleOff' : 'toggleOn');");
    expect(read('components/AlertHost.tsx')).toContain("if (alert.buttons[i].style === 'destructive') haptic('warning');");
  });
});
