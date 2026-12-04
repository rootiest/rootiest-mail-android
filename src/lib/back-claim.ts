// Predictive back to the home screen (#27). On Android 14 and newer, holding
// Back on the first screen with nothing open shows the app shrinking towards
// the home screen. Android plays that only when the app has no Back handler
// of its own enabled, so MainActivity keeps React Native's handler enabled
// only while JS would take Back: while some BackHandler listener would return
// true. This module works that out and tells the activity (BulwarkBackModule).
//
// Overlays in a Modal (drawers, sheets, dialogs, alerts) are windows of their
// own whose Back never reaches the activity, so only BackHandler listeners
// count. A listener may say whether it would take Back with a
// `canHandleBack()` probe (React Navigation's container has one, added by
// patches/@react-navigation+native); one without a probe, or whose probe
// throws, counts as taking Back. When in doubt the answer is "JS takes it",
// whose worst case is the old Back: no animation, then the app closes as it
// always did.

import { BackHandler, NativeModules, Platform } from 'react-native';

/** A BackHandler listener, with the optional probe. */
export type BackListener = (() => boolean | null | undefined) & {
  canHandleBack?: () => boolean;
};

interface ClaimNative {
  setBackClaimed(claimed: boolean): void;
}

/** Whether JS would take Back with these listeners registered. */
export function claimsBack(listeners: Iterable<BackListener>): boolean {
  for (const listener of listeners) {
    const probe = listener.canHandleBack;
    if (typeof probe !== 'function') return true;
    try {
      if (probe.call(listener)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

type AddEventListener = typeof BackHandler.addEventListener;

export interface BackClaimTracker {
  /** BackHandler.addEventListener that also keeps track of the listener. */
  addEventListener: AddEventListener;
  /** Works the answer out again soon (coalesced) and sends it when it changed. */
  refresh(): void;
  /** The listeners registered now. */
  listeners(): ReadonlySet<BackListener>;
}

/**
 * Keeps track of the listeners added through `original` and sends whether JS
 * would take Back to `send` whenever that may have changed: a listener was
 * added or removed, or `refresh()` was called (navigation state changed).
 * `schedule` runs the coalesced check; by default a microtask, so a screen's
 * listeners going away and the navigation state changing send one answer.
 */
export function createBackClaimTracker(
  original: AddEventListener,
  send: (claimed: boolean) => void,
  schedule: (run: () => void) => void = queueMicrotask,
): BackClaimTracker {
  // React Native keeps one entry per handler, however often it is added.
  const registered = new Set<BackListener>();
  let sent: boolean | null = null;
  let pending = false;

  const check = () => {
    pending = false;
    const claimed = claimsBack(registered);
    if (claimed === sent) return;
    sent = claimed;
    send(claimed);
  };

  const refresh = () => {
    if (pending) return;
    pending = true;
    schedule(check);
  };

  const addEventListener: AddEventListener = (eventName, handler) => {
    const subscription = original(eventName, handler);
    registered.add(handler as BackListener);
    refresh();
    return {
      ...subscription,
      remove: () => {
        subscription.remove();
        registered.delete(handler as BackListener);
        refresh();
      },
    };
  };

  return { addEventListener, refresh, listeners: () => registered };
}

let tracker: BackClaimTracker | null = null;

/**
 * Starts tracking BackHandler listeners (Android only). Runs from index.ts
 * before anything can add one: a listener added earlier would go unseen.
 */
export function installBackClaim(): void {
  if (tracker || Platform.OS !== 'android') return;
  const native = NativeModules.BulwarkBack as Partial<ClaimNative> | undefined;
  if (typeof native?.setBackClaimed !== 'function') return;
  const original = BackHandler.addEventListener.bind(BackHandler);
  tracker = createBackClaimTracker(original, (claimed) => native.setBackClaimed?.(claimed));
  BackHandler.addEventListener = tracker.addEventListener;
  tracker.refresh();
}

/** Call when something a listener's probe reads has changed (navigation state). */
export function refreshBackClaim(): void {
  tracker?.refresh();
}
