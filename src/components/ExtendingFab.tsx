import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { componentSizes } from '../theme/tokens';
import { useAnimDuration } from '../theme/dynamic';

const SIZE = componentSizes.fab; // 56
const ICON = 24;
const PAD = (SIZE - ICON) / 2; // 16: the icon sits where it does in the circle
const GAP = 12;
const END_PAD = 20;
const EASE = Easing.bezier(0.2, 0, 0, 1);

/**
 * A floating action button that shows its label beside the icon while
 * `extended` and folds into a circle with only the icon otherwise (Material's
 * extended FAB). The compose button extends at the top of the mail list and
 * folds while the list is scrolled, leaving the rows more room.
 */
export function ExtendingFab({
  extended, icon, label, accessibilityLabel, onPress, color, background, style,
}: {
  extended: boolean;
  icon: React.ReactNode;
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  /** Label colour. */
  color: string;
  background: string;
  /** Position (absolute, right, bottom). */
  style?: StyleProp<ViewStyle>;
}) {
  const [labelWidth, setLabelWidth] = React.useState(0);
  const open = useSharedValue(extended ? 1 : 0);
  const duration = useAnimDuration(250);

  React.useEffect(() => {
    open.value = withTiming(extended ? 1 : 0, { duration, easing: EASE });
  }, [extended, duration, open]);

  const box = useAnimatedStyle(() => ({
    width: SIZE + open.value * (labelWidth > 0 ? GAP + labelWidth + END_PAD - PAD : 0),
  }), [labelWidth]);
  // The label fades in once there is room for it, and out before the room goes.
  const text = useAnimatedStyle(() => ({ opacity: interpolate(open.value, [0.4, 1], [0, 1], 'clamp') }));

  return (
    <Animated.View style={[styles.fab, { backgroundColor: background }, style, box]}>
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
      >
        <View style={styles.icon}>{icon}</View>
        <Animated.Text
          style={[styles.label, { color }, labelWidth > 0 && { width: labelWidth }, text]}
          numberOfLines={1}
          ellipsizeMode="clip"
        >
          {label}
        </Animated.Text>
      </Pressable>
      {/* Measures the label at its full width, unseen. */}
      <View style={styles.measureBox} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text
          style={[styles.label, styles.measure]}
          numberOfLines={1}
          onLayout={(e) => setLabelWidth(Math.ceil(e.nativeEvent.layout.width))}
        >
          {label}
        </Text>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fab: {
    height: SIZE,
    borderRadius: SIZE / 2,
    overflow: 'hidden',
    elevation: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 4.65,
    zIndex: 40,
  },
  press: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: PAD },
  pressed: { opacity: 0.9 },
  icon: { width: ICON, height: ICON, alignItems: 'center', justifyContent: 'center' },
  label: { marginLeft: GAP, fontSize: 16, fontWeight: '600', lineHeight: 24, flexShrink: 0 },
  measureBox: { position: 'absolute', left: 0, top: 0, width: 1000, opacity: 0 },
  measure: { marginLeft: 0, alignSelf: 'flex-start' },
});
