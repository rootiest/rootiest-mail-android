// The name of an icon-only button on a long press (lib/button-name,
// BulwarkTooltipModule).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const h = vi.hoisted(() => ({
  show: vi.fn(),
  haptic: vi.fn(),
  Platform: { OS: 'android' },
  NativeModules: {} as Record<string, unknown>,
}));
vi.mock('react-native', () => ({ Platform: h.Platform, NativeModules: h.NativeModules }));
vi.mock('../haptics', () => ({ haptic: h.haptic }));

import { showButtonName } from '../button-name';

const ROOT = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const press = (target: unknown) => showButtonName({ nativeEvent: { target } } as never);

describe('long-pressing an icon-only button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.Platform.OS = 'android';
    h.NativeModules.BulwarkTooltip = { show: h.show };
  });

  it('buzzes and shows the name of the touched button', () => {
    press(42);
    expect(h.haptic).toHaveBeenCalledWith('longPress');
    expect(h.show).toHaveBeenCalledWith(42);
  });

  it('does nothing without a touched view, off Android or without the module', () => {
    press(undefined);
    h.Platform.OS = 'ios';
    press(42);
    h.Platform.OS = 'android';
    delete h.NativeModules.BulwarkTooltip;
    press(42);
    expect(h.show).not.toHaveBeenCalled();
    expect(h.haptic).not.toHaveBeenCalled();
  });
});

describe('the wiring', () => {
  it('registers the native module', () => {
    expect(read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkFcmPackage.kt'))
      .toContain('add(BulwarkTooltipModule(reactContext))');
  });

  it('names the tabs of the tab bar', () => {
    expect(read('src/navigation/PagerTabs.tsx')).toMatch(/onLongPress=\{\(e\) => \{\s+showButtonName\(e\);/);
  });

  it('only goes on buttons that have a name and no other long press', () => {
    const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx'));
    let buttons = 0;
    for (const file of files) {
      const source = read(path.join('src', file));
      for (const part of source.split('<Pressable').slice(1)) {
        const at = part.indexOf('onLongPress={showButtonName}');
        if (at < 0) continue;
        buttons += 1;
        expect(part.slice(at, at + 80), file).toMatch(/^onLongPress=\{showButtonName\}\s+accessibilityLabel=/);
        expect(part.slice(0, at), file).not.toContain('onLongPress=');
      }
    }
    expect(buttons).toBeGreaterThan(50);
  });
});
