import React from 'react';
import { Dimensions, StyleSheet, View } from 'react-native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useFrameCallback, useSharedValue, withTiming } from 'react-native-reanimated';
import type { NavigationAction } from '@react-navigation/native';
import { useColors } from '../theme/colors';
import { useAnimDuration } from '../theme/dynamic';
import { expandFrame, motionStep, takeOpenOrigin, type RowRect, type RowSummary } from '../lib/open-from-row';

// Material 3 motion: emphasized to open (as the container transform does),
// emphasized accelerate to close.
const ENTER = Easing.bezierFn(0.2, 0, 0, 1);
const EXIT = Easing.bezierFn(0.3, 0, 0.8, 0.15);
const REVEAL_MS = 150;
// The message covered on the way out, before the card shrinks.
const COVER_MS = 100;
// The part of the way next to the row over which the card fades.
const ROW_FADE = 0.25;

interface Navigation {
  addListener: (event: 'beforeRemove', cb: (e: { preventDefault: () => void; data: { action: NavigationAction } }) => void) => () => void;
  dispatch: (action: NavigationAction) => void;
}

/**
 * The reader opened by a tap on its row (Material's container transform):
 * a card grows from the row to the whole screen, showing a light preview of
 * the reader made from what the row showed (`preview`), then the message
 * fades in over it; Back covers the message with the preview again, lets the
 * message go, and shrinks the card into the row before the screen goes. The
 * card clips the preview rather than stretching it: the preview is scaled
 * back by as much as the card is scaled, so its text keeps its size. The list stays drawn underneath (the screen is a
 * transparent modal, App.tsx). The message mounts once the card is full:
 * mounting it is heavy, and during the growth it would stall the animation.
 * Without the row's place (lib/open-from-row) the reader just shows.
 *
 * The growth and the shrink go by frames, not by the clock (motionStep): the
 * screen being pushed or popped can hold the UI thread up for a moment, and a
 * timed animation would jump past what it missed; this one waits instead.
 */
export function ExpandFromRow({ navigation, preview, children }: {
  navigation: Navigation;
  /** The reader as the row showed it, without the message's own body. */
  preview?: (summary: RowSummary | undefined) => React.ReactNode;
  children: React.ReactNode;
}) {
  const c = useColors();
  const [origin] = React.useState(() => takeOpenOrigin());
  // The row's place relative to this screen (measured in the window, and the
  // screen need not start at the window's top) and the screen's size. Shared
  // values, not state: the UI thread reads them as soon as they are set, while
  // a re-render would wait on a JS thread busy mounting this screen.
  const row = useSharedValue<RowRect | null>(null);
  const screen = useSharedValue({ width: Dimensions.get('window').width, height: Dimensions.get('window').height });
  const [ready, setReady] = React.useState(!origin);
  // Growing (1), covering the message (-1), shrinking (-2) or still (0); how
  // far along that is (0 to 1); and the card's place between the row (0) and
  // the whole screen (1).
  const direction = useSharedValue(0);
  const t = useSharedValue(0);
  // Where the phase started from: Back can come mid-growth or mid-fade.
  const from = useSharedValue(1);
  const progress = useSharedValue(origin ? 0 : 1);
  const reveal = useSharedValue(origin ? 0 : 1);
  const openMs = useAnimDuration(400);
  const closeMs = useAnimDuration(250);
  const closingRef = React.useRef(false);
  const startedRef = React.useRef(false);
  const pendingRef = React.useRef<NavigationAction | null>(null);
  const rootRef = React.useRef<View>(null);

  const opened = () => setReady(true);
  // The message is covered: let it go before the card shrinks. A WebView
  // scaled down frame by frame is costly, and it brought the emulator's
  // WebView renderer down.
  const covered = () => setReady(false);
  const closed = () => {
    const action = pendingRef.current;
    if (action) navigation.dispatch(action);
  };

  const clock = useFrameCallback((frame) => {
    'worklet';
    const dir = direction.value;
    if (dir === 0) return;
    const duration = dir === 1 ? openMs : dir === -1 ? COVER_MS : closeMs;
    const next = motionStep(t.value, frame.timeSincePreviousFrame ?? 0, duration);
    t.value = next;
    if (dir === 1) progress.value = ENTER(next);
    else if (dir === -1) reveal.value = from.value * (1 - next);
    else progress.value = from.value * (1 - EXIT(next));
    if (next >= 1) {
      direction.value = 0;
      if (dir === 1) runOnJS(opened)();
      else if (dir === -1) runOnJS(covered)();
      else runOnJS(closed)();
    }
  }, false);

  const run = (dir: 1 | -1 | -2, ms: number) => {
    if (ms <= 0) {
      if (dir === 1) {
        progress.value = 1;
        opened();
      } else {
        // No motion: straight out.
        closed();
      }
      return;
    }
    t.value = 0;
    from.value = dir === -1 ? reveal.value : progress.value;
    direction.value = dir;
    clock.setActive(true);
  };

  // Place the card on the row, then grow it.
  const onLayout = () => {
    rootRef.current?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) screen.value = { width, height };
      if (!origin || startedRef.current) return;
      startedRef.current = true;
      row.value = { x: origin.x - x, y: origin.y - y, width: origin.width, height: origin.height };
      run(1, openMs);
    });
  };

  // The message is in: fade it in, and stop asking for frames. Once it is
  // gone again on the way out, the card shrinks.
  React.useEffect(() => {
    if (!origin) return;
    if (ready) {
      clock.setActive(false);
      reveal.value = withTiming(1, { duration: REVEAL_MS });
    } else if (closingRef.current) {
      run(-2, closeMs);
    }
    // run only touches refs, shared values and the frame callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, origin]);

  React.useEffect(() => {
    if (!origin) return undefined;
    return navigation.addListener('beforeRemove', (e) => {
      // Only going back shrinks into the row; anything else leaves at once.
      const { type } = e.data.action;
      if (closingRef.current || (type !== 'GO_BACK' && type !== 'POP')) return;
      e.preventDefault();
      closingRef.current = true;
      pendingRef.current = e.data.action;
      // Still growing (Back pressed at once): the message never came in.
      if (!ready) run(-2, closeMs);
      else run(-1, closeMs);
    });
    // run only touches refs, shared values and the frame callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, origin, closeMs, ready]);

  // Moved and scaled, never resized: a transform costs no layout. The message
  // only mounts once the card is full (and is covered before it shrinks), so
  // it is never seen stretched.
  const card = useAnimatedStyle(() => {
    const r = row.value;
    const sc = screen.value;
    if (!r) return { opacity: origin ? 0 : 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }], borderRadius: 0 };
    const f = expandFrame(r, sc, progress.value);
    const sx = Math.max(0.01, f.width / sc.width);
    const sy = Math.max(0.01, f.height / sc.height);
    return {
      // Faded near the row, so the row itself shows through as the card leaves
      // it and lands on it (the screen takes a moment to go after the shrink).
      opacity: Math.min(1, progress.value / ROW_FADE),
      transform: [
        { translateX: f.x + f.width / 2 - sc.width / 2 },
        { translateY: f.y + f.height / 2 - sc.height / 2 },
        { scaleX: sx },
        { scaleY: sy },
      ],
      borderRadius: (16 * (1 - progress.value)) / Math.min(sx, sy),
    };
  });

  // The cover (the preview, in the card's colour) fades over the message
  // rather than the message fading itself: fading a WebView draws it through
  // an offscreen layer every frame. It is scaled back by the card's scale
  // from its top left corner, so it shows at its own size, cut by the card.
  const cover = useAnimatedStyle(() => {
    const r = row.value;
    const sc = screen.value;
    if (!r) return { opacity: 1 - reveal.value, transform: [{ scaleX: 1 }, { scaleY: 1 }] };
    const f = expandFrame(r, sc, progress.value);
    return {
      opacity: 1 - reveal.value,
      transform: [
        { scaleX: sc.width / Math.max(1, f.width) },
        { scaleY: sc.height / Math.max(1, f.height) },
      ],
    };
  });

  return (
    <View ref={rootRef} style={StyleSheet.absoluteFill} onLayout={onLayout} pointerEvents="box-none" collapsable={false}>
      <Animated.View style={[styles.card, { backgroundColor: c.background }, card]}>
        {ready ? children : null}
        <Animated.View pointerEvents="none" style={[styles.cover, { backgroundColor: c.background }, cover]}>
          {preview ? preview(origin?.summary) : null}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // No shadow: a full-screen shadow redrawn at every scale cost the animation
  // its frames. Clipped, for the preview inside it.
  card: { ...StyleSheet.absoluteFillObject, overflow: 'hidden' },
  cover: { ...StyleSheet.absoluteFillObject, transformOrigin: 'left top' },
});
