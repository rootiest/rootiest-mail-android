// Predictive back for the drawers, dialogs and alerts (lib/predictive-back,
// BulwarkBackModule): where each gesture event takes the overlay, and the
// native wiring it needs.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('react-native-reanimated', () => ({ cancelAnimation: vi.fn(), useSharedValue: vi.fn(), withTiming: vi.fn() }));

import { backTarget } from '../predictive-back';

const ROOT = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('a held Back gesture', () => {
  it('moves the overlay with its progress', () => {
    expect(backTarget('start', 0)).toBe(0);
    expect(backTarget('progress', 0.4)).toBe(0.4);
    expect(backTarget('progress', 1.2)).toBe(1);
  });

  it('lets go when cancelled, and holds when completed (the overlay closes from there)', () => {
    expect(backTarget('cancel', 0)).toBe('release');
    expect(backTarget('commit', 1)).toBe('hold');
  });
});

describe('the wiring', () => {
  it('turns predictive back on for the app', () => {
    expect(read('android/app/src/main/AndroidManifest.xml')).toContain('android:enableOnBackInvokedCallback="true"');
    expect(read('app.config.js')).toContain('predictiveBackGestureEnabled: true,');
  });

  it('registers the native module that watches an overlay window', () => {
    const pkg = read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkFcmPackage.kt');
    expect(pkg).toContain('add(BulwarkBackModule(reactContext))');
    const mod = read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkBackModule.kt');
    // Only a Modal's window, never the activity, whose Back goes to the screens.
    expect(mod).toContain('if (owner === reactApplicationContext.currentActivity) return');
    // A completed gesture still reaches the Modal's onRequestClose.
    expect(mod).toMatch(/isEnabled = false\n\s+dispatcher\.onBackPressed\(\)\n\s+isEnabled = true/);
  });

  it('is used by the drawers, dialogs and alerts', () => {
    expect(read('src/components/SideDrawer.tsx')).toContain('usePredictiveBack(shown && visible, anchor)');
    expect(read('src/components/Dialog.tsx')).toContain('<PredictiveBackView active={shown && visible && !busy} style={styles.dialog}>');
    expect(read('src/components/AlertHost.tsx')).toContain('<PredictiveBackView active={active} style={CARD_FRAME}>');
  });
});
