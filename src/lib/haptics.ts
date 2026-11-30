import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';

// Tactile feedback helpers. Every call is fire-and-forget and swallows
// errors: haptics are a nicety, never a dependency. Callers outside this
// area (SwipeableRow, destructive confirms) should use these rather than
// importing expo-haptics directly so the "off" switch stays in one place.

export type HapticKind = 'selection' | 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' | 'longPress' | 'toggleOn' | 'toggleOff';

let enabled = true;

/** Settings > Accessibility > Haptic feedback (App.tsx keeps this in step). */
export function setHapticsEnabled(value: boolean): void {
  enabled = value;
}

// Built on first use: reading expo-haptics' enum at import time would load
// the native module with any screen that imports this file.
let android: Record<HapticKind, Haptics.AndroidHaptics> | null = null;
function androidHaptic(kind: HapticKind): Haptics.AndroidHaptics {
  android ??= {
    selection: Haptics.AndroidHaptics.Clock_Tick,
    light: Haptics.AndroidHaptics.Keyboard_Tap,
    medium: Haptics.AndroidHaptics.Virtual_Key,
    heavy: Haptics.AndroidHaptics.Long_Press,
    success: Haptics.AndroidHaptics.Confirm,
    warning: Haptics.AndroidHaptics.Reject,
    error: Haptics.AndroidHaptics.Reject,
    longPress: Haptics.AndroidHaptics.Long_Press,
    toggleOn: Haptics.AndroidHaptics.Toggle_On,
    toggleOff: Haptics.AndroidHaptics.Toggle_Off,
  };
  return android[kind];
}

function vibratorHaptic(kind: HapticKind): Promise<void> {
  switch (kind) {
    case 'selection':
      return Haptics.selectionAsync();
    case 'medium':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    case 'heavy':
    case 'longPress':
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    case 'toggleOn':
    case 'toggleOff':
      return Haptics.selectionAsync();
    case 'success':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    case 'warning':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    case 'error':
      return Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    case 'light':
    default:
      return Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }
}

export function haptic(kind: HapticKind = 'light'): void {
  if (!enabled || Platform.OS === 'web') return;
  try {
    const promise = Platform.OS === 'android'
      ? Haptics.performAndroidHapticsAsync(androidHaptic(kind)).catch(() => vibratorHaptic(kind))
      : vibratorHaptic(kind);
    void promise.catch(() => undefined);
  } catch {
    // native module missing (e.g. web / tests)
  }
}

/**
 * A long-press handler that buzzes first, as Android does when a long press
 * opens a menu or starts a selection. Undefined stays undefined, so a row
 * without a long press keeps none.
 */
export function withLongPressHaptic<A extends unknown[]>(fn: ((...args: A) => void) | undefined): ((...args: A) => void) | undefined {
  if (!fn) return undefined;
  return (...args: A) => {
    haptic('longPress');
    fn(...args);
  };
}
