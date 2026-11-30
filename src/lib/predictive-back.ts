// Predictive back for the app's own overlays (side drawers, dialogs, alerts):
// while the Back gesture is held, the overlay follows it, and lets go when the
// gesture is cancelled. The native side (BulwarkBackModule) watches the
// overlay's Modal window and sends the gesture's progress; completing it goes
// on to the Modal's onRequestClose, which closes the overlay from where the
// gesture left it. Android 14 and newer send progress; older versions only
// the final Back.

import React from 'react';
import { DeviceEventEmitter, findNodeHandle, NativeModules, Platform, type View } from 'react-native';
import { cancelAnimation, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

export type BackPhase = 'start' | 'progress' | 'cancel' | 'commit';

interface BackEvent {
  id: number;
  phase: BackPhase;
  progress: number;
  edge: number;
}

interface BackNative {
  watch(id: number, reactTag: number): void;
  unwatch(id: number): void;
}

/** Where the overlay's back progress goes for an event: a value to follow, 'release' to ease back to 0, or 'hold' to stay. */
export function backTarget(phase: BackPhase, progress: number): number | 'release' | 'hold' {
  if (phase === 'cancel') return 'release';
  if (phase === 'commit') return 'hold';
  return Math.min(1, Math.max(0, progress));
}

let nextId = 1;
const RELEASE_MS = 180;
// After a completed gesture the overlay normally closes; one that stays (an
// alert Back can't dismiss) eases back after this long.
const STAYED_MS = 250;

/**
 * The Back gesture's progress (0 to 1) over an overlay while `active` (its
 * Modal is on screen). `anchor` is any view inside that Modal.
 */
export function usePredictiveBack(active: boolean, anchor: React.RefObject<View | null>): SharedValue<number> {
  const progress = useSharedValue(0);
  const idRef = React.useRef(0);
  if (idRef.current === 0) idRef.current = nextId++;

  React.useEffect(() => {
    const native = NativeModules.BulwarkBack as BackNative | undefined;
    if (!active || Platform.OS !== 'android' || !native) return undefined;
    const id = idRef.current;
    cancelAnimation(progress);
    progress.value = 0;
    let stayed: ReturnType<typeof setTimeout> | undefined;
    const sub = DeviceEventEmitter.addListener('bulwarkBack', (e: BackEvent) => {
      if (e.id !== id) return;
      const target = backTarget(e.phase, e.progress);
      if (target === 'release') {
        progress.value = withTiming(0, { duration: RELEASE_MS });
      } else if (target === 'hold') {
        stayed = setTimeout(() => { progress.value = withTiming(0, { duration: RELEASE_MS }); }, STAYED_MS);
      } else {
        cancelAnimation(progress);
        progress.value = target;
      }
    });
    const tag = findNodeHandle(anchor.current);
    if (tag != null) native.watch(id, tag);
    return () => {
      if (stayed) clearTimeout(stayed);
      sub.remove();
      native.unwatch(id);
    };
  }, [active, anchor, progress]);

  return progress;
}
