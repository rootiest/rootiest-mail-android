import React from 'react';
import { Dimensions, Pressable, StyleSheet, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaModal } from './SafeAreaModal';
import { MODAL_ORIENTATIONS } from '../lib/modal-orientations';
import { useAnimDuration } from '../theme/dynamic';
import { drawerCloses } from '../lib/drawer-motion';
import { usePredictiveBack } from '../lib/predictive-back';

// Material 3 motion: emphasized decelerate to come in, emphasized accelerate to leave.
const ENTER = Easing.bezier(0.05, 0.7, 0.1, 1);
const EXIT = Easing.bezier(0.3, 0, 0.8, 0.15);

interface SideDrawerProps {
  visible: boolean;
  onClose: () => void;
  /** The panel's frame: position, width, colours (the drawer's own styles.drawer). */
  drawerStyle: StyleProp<ViewStyle>;
  /** The panel. */
  children: React.ReactNode;
  /** Sheets and prompts that open over the drawer, inside its window. */
  above?: React.ReactNode;
}

/**
 * A side drawer over a dimmed screen (the mail, calendar and contacts
 * sidebars). It slides in and out, and the window stays until it has slid
 * out. A drag to the left moves it with the finger, holds where the finger
 * stops, and on release closes it or springs it back. Holding the Back
 * gesture shrinks it towards its edge (predictive back).
 */
export function SideDrawer({ visible, onClose, drawerStyle, children, above }: SideDrawerProps) {
  const [mounted, setMounted] = React.useState(visible);
  if (visible && !mounted) setMounted(true);

  const progress = useSharedValue(0);
  const width = useSharedValue(Dimensions.get('window').width);
  const startProgress = useSharedValue(0);
  const openMs = useAnimDuration(300);
  const closeMs = useAnimDuration(220);
  // The window is on screen: animations started before that are dropped on
  // the first open, so the first slide-in starts from onShow.
  const shownRef = React.useRef(false);
  const [shown, setShown] = React.useState(false);
  const anchor = React.useRef<View>(null);
  const back = usePredictiveBack(shown && visible, anchor);

  const open = React.useCallback(() => {
    progress.value = withTiming(1, { duration: openMs, easing: ENTER });
  }, [progress, openMs]);

  const unmount = React.useCallback(() => {
    shownRef.current = false;
    setShown(false);
    setMounted(false);
  }, []);

  React.useEffect(() => {
    if (visible) {
      if (shownRef.current) open();
      return;
    }
    if (!mounted) return;
    // From wherever a drag left it, in the time the rest of the way takes.
    const duration = Math.round(closeMs * Math.max(0.4, progress.value));
    progress.value = withTiming(0, { duration, easing: EXIT }, (finished) => {
      if (finished) runOnJS(unmount)();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const pan = React.useMemo(() => Gesture.Pan()
    // Sideways only: the panel's list keeps its vertical scrolling.
    .activeOffsetX([-12, 12])
    .failOffsetY([-14, 14])
    .onStart(() => {
      startProgress.value = progress.value;
    })
    .onUpdate((e) => {
      const next = startProgress.value + e.translationX / Math.max(1, width.value);
      progress.value = Math.min(1, Math.max(0, next));
    })
    .onEnd((e) => {
      if (drawerCloses(progress.value, e.velocityX)) {
        runOnJS(onClose)();
      } else {
        progress.value = withTiming(1, { duration: openMs, easing: ENTER });
      }
    }), [onClose, openMs, progress, startProgress, width]);

  // Predictive back: the drawer shrinks a little towards its edge and the
  // dimming lifts, as Material's navigation drawer does.
  const drawerMotion = useAnimatedStyle(() => ({
    transform: [
      { translateX: -(1 - progress.value) * (width.value + 16) - back.value * 16 },
      { scale: 1 - back.value * 0.1 },
    ],
  }));
  const scrimMotion = useAnimatedStyle(() => ({ opacity: progress.value * (1 - back.value * 0.4) }));

  const onLayout = (e: LayoutChangeEvent) => {
    width.value = e.nativeEvent.layout.width;
  };

  return (
    <SafeAreaModal supportedOrientations={MODAL_ORIENTATIONS}
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onClose}
      onShow={() => {
        shownRef.current = true;
        setShown(true);
        if (visible) open();
      }}
    >
      <GestureHandlerRootView style={styles.fill}>
        <GestureDetector gesture={pan}>
          <View style={styles.fill} ref={anchor} collapsable={false}>
            <Animated.View style={[styles.scrim, scrimMotion]}>
              <Pressable style={styles.fill} onPress={onClose} accessible={false} />
            </Animated.View>
            <Animated.View style={[drawerStyle, styles.edgeOrigin, drawerMotion]} onLayout={onLayout}>
              {children}
            </Animated.View>
          </View>
        </GestureDetector>
        {above}
      </GestureHandlerRootView>
    </SafeAreaModal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  edgeOrigin: { transformOrigin: 'left center' },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.5)' },
});
