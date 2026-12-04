// Predictive back to the home screen (#27, lib/back-claim): whether JS would
// take Back, which BackHandler listeners count, and the wiring that keeps the
// activity's Back callback in step.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { claimsBack, createBackClaimTracker, type BackListener } from '../back-claim';

const ROOT = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const listener = (probe?: () => boolean): BackListener => {
  const handler: BackListener = () => true;
  if (probe) handler.canHandleBack = probe;
  return handler;
};

/** A stand-in for React Native's BackHandler.addEventListener and its list. */
function fakeBackHandler() {
  const list: BackListener[] = [];
  const add = vi.fn((_event: 'hardwareBackPress' | 'backPress', handler: () => boolean | null | undefined) => {
    if (!list.includes(handler)) list.push(handler);
    return {
      remove: () => {
        const at = list.indexOf(handler);
        if (at !== -1) list.splice(at, 1);
      },
    };
  });
  return { list, add };
}

function tracked() {
  const backHandler = fakeBackHandler();
  const sent: boolean[] = [];
  const queue: (() => void)[] = [];
  const tracker = createBackClaimTracker(backHandler.add, (claimed) => sent.push(claimed), (run) => queue.push(run));
  const flush = () => {
    while (queue.length) queue.shift()!();
  };
  return { tracker, backHandler, sent, queue, flush };
}

describe('whether JS would take Back', () => {
  it('does not with no listener: Back leaves the app, so Android may preview it', () => {
    expect(claimsBack([])).toBe(false);
  });

  it('does with any listener that cannot say (selection mode, a search, a library)', () => {
    expect(claimsBack([listener()])).toBe(true);
    expect(claimsBack([listener(() => false), listener()])).toBe(true);
  });

  it('asks a listener with a probe', () => {
    expect(claimsBack([listener(() => false)])).toBe(false);
    expect(claimsBack([listener(() => false), listener(() => true)])).toBe(true);
  });

  it('counts a probe that throws as taking Back', () => {
    expect(claimsBack([listener(() => { throw new Error('no navigator yet'); })])).toBe(true);
  });

  it('follows the navigation container: back in the app while it can go back', () => {
    let canGoBack = false;
    const container = listener(() => canGoBack);
    expect(claimsBack([container])).toBe(false);
    canGoBack = true;
    expect(claimsBack([container])).toBe(true);
  });
});

describe('the tracker', () => {
  it('still registers the listener with React Native and removes it', () => {
    const { tracker, backHandler } = tracked();
    const handler = listener();
    const sub = tracker.addEventListener('hardwareBackPress', handler);
    expect(backHandler.add).toHaveBeenCalledWith('hardwareBackPress', handler);
    expect(backHandler.list).toEqual([handler]);
    expect(tracker.listeners().has(handler)).toBe(true);
    sub.remove();
    expect(backHandler.list).toEqual([]);
    expect(tracker.listeners().size).toBe(0);
  });

  it('tells the activity when a listener comes and goes', () => {
    const { tracker, sent, flush } = tracked();
    const sub = tracker.addEventListener('hardwareBackPress', listener());
    flush();
    expect(sent).toEqual([true]);
    sub.remove();
    flush();
    expect(sent).toEqual([true, false]);
  });

  it('sends one answer for changes made together, and nothing when it stays the same', () => {
    const { tracker, sent, queue, flush } = tracked();
    const a = tracker.addEventListener('hardwareBackPress', listener());
    tracker.addEventListener('hardwareBackPress', listener());
    a.remove();
    expect(queue).toHaveLength(1);
    flush();
    expect(sent).toEqual([true]);
    tracker.refresh();
    flush();
    expect(sent).toEqual([true]);
  });

  it('asks again on refresh, for a navigation state change', () => {
    const { tracker, sent, flush } = tracked();
    let canGoBack = false;
    tracker.addEventListener('hardwareBackPress', listener(() => canGoBack));
    flush();
    expect(sent).toEqual([false]);
    canGoBack = true;
    tracker.refresh();
    flush();
    expect(sent).toEqual([false, true]);
  });

  it('keeps one entry for a handler added twice, as React Native does', () => {
    const { tracker, sent, flush } = tracked();
    const handler = listener();
    tracker.addEventListener('hardwareBackPress', handler);
    const second = tracker.addEventListener('hardwareBackPress', handler);
    second.remove();
    flush();
    expect(tracker.listeners().size).toBe(0);
    expect(sent).toEqual([false]);
  });
});

describe('the wiring', () => {
  it('tracks listeners before anything can add one', () => {
    const index = read('index.ts');
    const install = index.indexOf("import './src/lib/back-claim-install';");
    expect(install).toBeGreaterThan(-1);
    expect(index.indexOf("from 'expo'")).toBeGreaterThan(install);
    expect(read('src/lib/back-claim-install.ts')).toContain('installBackClaim();');
  });

  it('asks again whenever the navigation state changes', () => {
    const app = read('App.tsx');
    expect(app).toContain('onReady={refreshBackClaim}');
    expect(app).toContain('onStateChange={refreshBackClaim}');
  });

  it("gives React Navigation's Back listener a probe", () => {
    expect(read('patches/@react-navigation+native+7.5.1.patch')).toContain(
      '+    handler.canHandleBack = () => ref.current?.canGoBack() ?? false;',
    );
    // Applied: without it the container's listener counts as always taking Back.
    expect(read('node_modules/@react-navigation/native/lib/module/useBackButton.native.js')).toContain(
      'handler.canHandleBack = () => ref.current?.canGoBack() ?? false;',
    );
  });

  it('keeps the old Back on the sign-in screen except on its first step', () => {
    expect(read('src/screens/LoginScreen.tsx')).toContain("canHandleBack: () => action !== 'exit',");
  });

  it('enables the activity callback only while JS takes Back, on Android 14 and newer', () => {
    const mod = read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkBackModule.kt');
    expect(mod).toContain('fun setBackClaimed(claimed: Boolean)');
    // A reload or teardown hands Back to JS again.
    expect(mod).toMatch(/override fun invalidate\(\) \{\s+UiThreadUtil\.runOnUiThread \{ MainActivity\.setBackClaimed\(true\) \}/);
    const activity = read('android/app/src/main/java/com/anonymous/bulwarkmobile/MainActivity.kt');
    expect(activity).toContain('if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return');
    expect(activity).toContain('private var backClaimed = true');
    expect(activity).toContain('reactCallback.remove()');
    // Falling back to the app's default Back must not loop through the callback.
    expect(activity).toMatch(/override fun invokeDefaultOnBackPressed\(\) \{[^}]*backCallback\?\.isEnabled = false/);
  });
});
