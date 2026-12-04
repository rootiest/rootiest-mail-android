// The name of an icon-only button, shown while it is long-pressed as
// Android's own tooltip (BulwarkTooltipModule). The native side reads the
// button's accessibilityLabel, so what shows is what a screen reader says.

import { NativeModules, Platform, type GestureResponderEvent } from 'react-native';
import { haptic } from './haptics';

interface TooltipNative {
  show: (reactTag: number) => void;
}

/**
 * The `onLongPress` of an icon-only button with an `accessibilityLabel`. A
 * Pressable with a long press does not also fire its `onPress` for it. Not
 * for buttons whose long press already does something, or that show their name.
 */
export function showButtonName(event: GestureResponderEvent): void {
  if (Platform.OS !== 'android') return;
  const native = NativeModules.BulwarkTooltip as TooltipNative | undefined;
  // The touched view: by the time of a long press `currentTarget` is gone.
  const tag = Number(event.nativeEvent.target);
  if (!native || !Number.isFinite(tag) || tag <= 0) return;
  haptic('longPress');
  native.show(tag);
}
