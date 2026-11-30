import React from 'react';
import type { StyleProp, View, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { usePredictiveBack } from '../lib/predictive-back';

/**
 * A dialog card that shrinks with a held Back gesture (predictive back) and
 * grows back when the gesture is cancelled. `active` while its Modal is on
 * screen.
 */
export function PredictiveBackView({ active, style, children }: {
  active: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const anchor = React.useRef<View>(null);
  const back = usePredictiveBack(active, anchor);
  const motion = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - back.value * 0.1 }],
    opacity: 1 - back.value * 0.15,
  }));
  return (
    <Animated.View ref={anchor} collapsable={false} style={[style, motion]}>
      {children}
    </Animated.View>
  );
}
