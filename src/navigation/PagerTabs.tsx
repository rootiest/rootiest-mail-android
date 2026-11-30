import React from 'react';
import { Dimensions, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import {
  CommonActions,
  createNavigatorFactory,
  TabRouter,
  useNavigationBuilder,
  type DefaultNavigatorOptions,
  type NavigationHelpers,
  type NavigatorTypeBagBase,
  type ParamListBase,
  type StaticConfig,
  type TabActionHelpers,
  type TabNavigationState,
  type TabRouterOptions,
  type TypedNavigator,
} from '@react-navigation/native';
import {
  BottomTabBarHeightContext,
  type BottomTabNavigationEventMap,
  type BottomTabNavigationOptions,
  type BottomTabNavigationProp,
} from '@react-navigation/bottom-tabs';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { Freeze } from 'react-freeze';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAnimDuration } from '../theme/dynamic';
import { haptic } from '../lib/haptics';
import { indicatorCenter, pageOffset, scrubPosition, settlePage, visiblePages } from './pager-tabs-math';

/**
 * The main tabs (Mail, Calendar, Contacts, Files, Settings): a Material 3
 * navigation bar over a pager. Switching tabs slides the screens; a finger
 * dragged along the bar pulls the highlight and the screens with it, holds
 * them where it stops, and on release settles on the nearest tab or the one
 * it was flicked towards. A side rail (tablets) slides the same way and has
 * no drag.
 */

export type PagerTabOptions = BottomTabNavigationOptions & {
  /** Off the bar and out of the pager (the organisation turned the area off). */
  tabHidden?: boolean;
  /** Dimmed on the bar and skipped by the pager (the server lacks it). */
  tabUnavailable?: boolean;
};

type Navigation = NavigationHelpers<ParamListBase, BottomTabNavigationEventMap>;
type Descriptors = Record<string, { options: PagerTabOptions; render: () => React.ReactNode }>;

// Material 3 emphasized decelerate: quick to move, gentle to settle.
const EASE = Easing.bezier(0.2, 0, 0, 1);
const INDICATOR_W = 64;
const INDICATOR_H = 32;

function PagerTabView({ state, navigation, descriptors }: {
  state: TabNavigationState<ParamListBase>;
  navigation: Navigation;
  descriptors: Descriptors;
}) {
  const { routes } = state;
  const focusedKey = routes[state.index].key;
  const options = (key: string) => descriptors[key].options;
  const focusedOptions = options(focusedKey);
  const vertical = focusedOptions.tabBarPosition === 'left' || focusedOptions.tabBarPosition === 'right';

  const barRoutes = routes.filter((r) => !options(r.key).tabHidden || r.key === focusedKey);
  const pageRoutes = barRoutes.filter((r) => !options(r.key).tabUnavailable || r.key === focusedKey);
  const pageKeys = pageRoutes.map((r) => r.key);
  const count = pageKeys.length;
  const focusedPage = Math.max(0, pageKeys.indexOf(focusedKey));

  const pos = useSharedValue(focusedPage);
  // A tab reached by a jump of more than one fades in instead of sliding past the others.
  const enter = useSharedValue(1);
  const width = useSharedValue(Dimensions.get('window').width);
  const slideMs = useAnimDuration(300);
  const fadeMs = useAnimDuration(220);

  // Tabs are loaded when first shown, then kept. Those out of view are frozen
  // (not re-rendered, not drawn) except while the pager shows them.
  const [loaded, setLoaded] = React.useState<string[]>([focusedKey]);
  const [showing, setShowing] = React.useState<string[]>([]);
  const [touching, setTouching] = React.useState<string[]>([]);
  const [warming, setWarming] = React.useState<string[]>([]);
  if (!loaded.includes(focusedKey)) setLoaded([...loaded, focusedKey]);

  const pageKeysRef = React.useRef(pageKeys);
  pageKeysRef.current = pageKeys;
  const focusedPageRef = React.useRef(focusedPage);
  focusedPageRef.current = focusedPage;

  const keep = React.useCallback((keys: string[]) => {
    setLoaded((prev) => (keys.every((k) => prev.includes(k)) ? prev : [...prev, ...keys.filter((k) => !prev.includes(k))]));
  }, []);

  const neighbours = React.useCallback(() => {
    const keys = pageKeysRef.current;
    const p = focusedPageRef.current;
    return [keys[p - 1], keys[p + 1]].filter((k): k is string => !!k);
  }, []);

  // The pages the pager is between, as it moves.
  const onShowing = React.useCallback((lo: number, hi: number) => {
    const keys = pageKeysRef.current;
    const next = [...new Set([keys[lo], keys[hi]])].filter((k): k is string => !!k);
    keep(next);
    setShowing(next);
  }, [keep]);
  useAnimatedReaction(
    () => visiblePages(pos.value, count),
    (cur, prev) => {
      if (prev && cur[0] === prev[0] && cur[cur.length - 1] === prev[prev.length - 1]) return;
      runOnJS(onShowing)(cur[0], cur[cur.length - 1]);
    },
    [count, onShowing],
  );

  // A finger on the bar: draw the tabs on either side before the drag starts.
  const onTouch = React.useCallback((down: boolean) => {
    if (!down) { setTouching([]); return; }
    const next = neighbours();
    keep(next);
    setTouching(next);
  }, [keep, neighbours]);

  // Once the app has settled, load the tabs next to this one, so the first
  // drag towards them has something to show.
  React.useEffect(() => {
    const timer = setTimeout(() => {
      const next = neighbours().filter((k) => !loaded.includes(k));
      if (next.length === 0) return;
      keep(next);
      setWarming(next);
      setTimeout(() => setWarming([]), 800);
    }, 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedKey]);

  // A drag that settled on a tab has already moved there.
  const draggedToRef = React.useRef<number | null>(null);
  const lastPageRef = React.useRef(focusedPage);
  React.useEffect(() => {
    const from = lastPageRef.current;
    lastPageRef.current = focusedPage;
    if (draggedToRef.current === focusedPage) {
      draggedToRef.current = null;
      return;
    }
    draggedToRef.current = null;
    if (from === focusedPage && Math.abs(pos.value - focusedPage) < 0.001) return;
    cancelAnimation(pos);
    if (Math.abs(pos.value - focusedPage) <= 1.001) {
      pos.value = withTiming(focusedPage, { duration: slideMs, easing: EASE });
    } else {
      pos.value = focusedPage;
      enter.value = 0;
      enter.value = withTiming(1, { duration: fadeMs, easing: EASE });
    }
  }, [focusedPage, pos, enter, slideMs, fadeMs]);

  // Tabs coming or going move the pages: no animation for that.
  React.useEffect(() => {
    cancelAnimation(pos);
    pos.value = focusedPageRef.current;
  }, [count, pos]);

  const goTo = React.useCallback((page: number) => {
    const key = pageKeysRef.current[page];
    const route = routes.find((r) => r.key === key);
    if (!route || key === routes[state.index].key) return;
    draggedToRef.current = page;
    navigation.dispatch({ ...CommonActions.navigate(route.name, route.params), target: state.key });
  }, [navigation, routes, state.index, state.key]);

  const [barHeight, setBarHeight] = React.useState(0);
  const live = new Set([...showing, ...touching, ...warming]);

  const scenes = (
    <View
      style={styles.scenes}
      onLayout={(e: LayoutChangeEvent) => { width.value = e.nativeEvent.layout.width; }}
    >
      {routes.map((route) => {
        const focused = route.key === focusedKey;
        if (!focused && !loaded.includes(route.key)) return null;
        const descriptor = descriptors[route.key];
        const frozen = !focused && !live.has(route.key) && descriptor.options.freezeOnBlur !== false;
        return (
          <PagerScene
            key={route.key}
            page={pageKeys.indexOf(route.key)}
            focused={focused}
            frozen={frozen}
            pos={pos}
            enter={enter}
            width={width}
          >
            <BottomTabBarHeightContext.Provider value={vertical ? 0 : barHeight}>
              {descriptor.render()}
            </BottomTabBarHeightContext.Provider>
          </PagerScene>
        );
      })}
    </View>
  );

  const bar = (
    <PagerTabBar
      routes={barRoutes}
      pageKeys={pageKeys}
      focusedKey={focusedKey}
      stateKey={state.key}
      descriptors={descriptors}
      navigation={navigation}
      vertical={vertical}
      pos={pos}
      slideMs={slideMs}
      onTouch={onTouch}
      onSettle={goTo}
      onHeight={setBarHeight}
    />
  );

  return (
    <View style={[styles.root, vertical && styles.row]}>
      {vertical && focusedOptions.tabBarPosition === 'left' ? bar : null}
      {scenes}
      {vertical && focusedOptions.tabBarPosition === 'left' ? null : bar}
    </View>
  );
}

const PagerScene = React.memo(function PagerScene({ page, focused, frozen, pos, enter, width, children }: {
  page: number;
  focused: boolean;
  frozen: boolean;
  pos: SharedValue<number>;
  enter: SharedValue<number>;
  width: SharedValue<number>;
  children: React.ReactNode;
}) {
  const motion = useAnimatedStyle(() => {
    if (page < 0) return { opacity: focused ? 1 : 0, transform: [{ translateX: 0 }, { scale: 1 }] };
    const offset = pageOffset(page, pos.value, width.value);
    if (offset === null) return { opacity: 0, transform: [{ translateX: 0 }, { scale: 1 }] };
    const e = focused ? enter.value : 1;
    return { opacity: e, transform: [{ translateX: offset }, { scale: 0.96 + 0.04 * e }] };
  }, [page, focused]);
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, motion]}
      pointerEvents={focused ? 'box-none' : 'none'}
      importantForAccessibility={focused ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!focused}
    >
      <Freeze freeze={frozen}>{children}</Freeze>
    </Animated.View>
  );
});

function PagerTabBar({
  routes, pageKeys, focusedKey, stateKey, descriptors, navigation, vertical, pos, slideMs, onTouch, onSettle, onHeight,
}: {
  routes: TabNavigationState<ParamListBase>['routes'];
  pageKeys: string[];
  focusedKey: string;
  stateKey: string;
  descriptors: Descriptors;
  navigation: Navigation;
  vertical: boolean;
  pos: SharedValue<number>;
  slideMs: number;
  onTouch: (down: boolean) => void;
  onSettle: (page: number) => void;
  onHeight: (height: number) => void;
}) {
  const insets = useSafeAreaInsets();
  const focusedOptions = descriptors[focusedKey].options;
  const showLabel = focusedOptions.tabBarShowLabel !== false;
  const active = focusedOptions.tabBarActiveTintColor ?? '#000';
  const inactive = focusedOptions.tabBarInactiveTintColor ?? '#666';
  const indicatorColor = focusedOptions.tabBarActiveBackgroundColor ?? 'transparent';

  // Where each tab the pager can show sits along the bar.
  const [layouts, setLayouts] = React.useState<Record<string, { at: number; size: number }>>({});
  const centers = useSharedValue<number[]>([]);
  React.useEffect(() => {
    const list = pageKeys.map((k) => layouts[k]).filter(Boolean).map((l) => l.at + l.size / 2);
    centers.value = list.length === pageKeys.length ? list : [];
  }, [layouts, pageKeys, centers]);

  // Narrower than Material's 64 dp where the tabs are (a large display size).
  const sizes = Object.values(layouts).map((l) => l.size);
  const indicatorW = vertical || sizes.length === 0 ? INDICATOR_W : Math.min(INDICATOR_W, Math.min(...sizes) - 8);
  const indicator = useAnimatedStyle(() => {
    const list = centers.value;
    if (list.length === 0) return { opacity: 0 };
    const c = indicatorCenter(pos.value, list);
    return vertical
      ? { opacity: 1, transform: [{ translateY: c - INDICATOR_H / 2 }] }
      : { opacity: 1, transform: [{ translateX: c - indicatorW / 2 }] };
  }, [vertical, indicatorW]);

  const startPage = useSharedValue(0);
  const lastWhole = useSharedValue(0);
  const count = pageKeys.length;
  const tick = React.useCallback(() => haptic('selection'), []);

  const pan = React.useMemo(() => Gesture.Pan()
    .enabled(!vertical && count > 1)
    .activeOffsetX([-10, 10])
    .failOffsetY([-12, 12])
    .onBegin(() => { runOnJS(onTouch)(true); })
    .onStart(() => {
      cancelAnimation(pos);
      startPage.value = pos.value;
      lastWhole.value = Math.round(pos.value);
    })
    .onUpdate((e) => {
      const next = scrubPosition(startPage.value, e.translationX, centers.value);
      pos.value = next;
      const whole = Math.round(next);
      if (whole !== lastWhole.value) {
        lastWhole.value = whole;
        runOnJS(tick)();
      }
    })
    .onEnd((e) => {
      const target = settlePage(pos.value, e.velocityX, count);
      pos.value = withTiming(target, { duration: slideMs, easing: EASE });
      runOnJS(onSettle)(target);
    })
    .onFinalize(() => { runOnJS(onTouch)(false); }),
  [vertical, count, onTouch, pos, startPage, lastWhole, centers, tick, slideMs, onSettle]);

  const press = (route: TabNavigationState<ParamListBase>['routes'][number]) => {
    const focused = route.key === focusedKey;
    const event = navigation.emit({
      type: 'tabPress',
      target: route.key,
      canPreventDefault: true,
      data: { behavior: { scrollToTop: focused, popToTop: focused } },
    } as never) as unknown as { defaultPrevented: boolean };
    if (!focused && !event.defaultPrevented) {
      navigation.dispatch({ ...CommonActions.navigate(route.name, route.params), target: stateKey });
    }
  };

  const barStyle = focusedOptions.tabBarStyle as StyleProp<ViewStyle>;
  return (
    <GestureDetector gesture={pan}>
      <View
        style={[
          vertical ? styles.rail : styles.bar,
          barStyle,
          vertical ? { paddingTop: insets.top + 12 } : { paddingBottom: insets.bottom },
        ]}
        onLayout={(e) => onHeight(e.nativeEvent.layout.height)}
        accessibilityRole="tablist"
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.indicator,
            { backgroundColor: indicatorColor, width: indicatorW },
            vertical ? { left: (RAIL_W - INDICATOR_W) / 2, top: 0 } : { top: showLabel ? 12 : 16, left: 0 },
            indicator,
          ]}
        />
        {routes.map((route) => {
          const o = descriptors[route.key].options;
          const focused = route.key === focusedKey;
          const color = focused ? active : inactive;
          const label = typeof o.title === 'string' ? o.title : route.name;
          const badge = o.tabBarBadge;
          return (
            <Pressable
              key={route.key}
              testID={o.tabBarButtonTestID}
              onPress={() => press(route)}
              onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key } as never)}
              onLayout={(e) => {
                const { x, y, width: w, height: h } = e.nativeEvent.layout;
                const at = vertical ? y : x;
                const size = vertical ? INDICATOR_H : w;
                const shifted = vertical ? at + (showLabel ? 0 : (h - INDICATOR_H) / 2) : at;
                setLayouts((prev) => (prev[route.key]?.at === shifted && prev[route.key]?.size === size
                  ? prev : { ...prev, [route.key]: { at: shifted, size } }));
              }}
              style={[
                vertical ? styles.railItem : styles.item,
                !showLabel && (vertical ? styles.railItemIconOnly : styles.itemIconOnly),
                o.tabUnavailable && styles.unavailable,
              ]}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused, disabled: !!o.tabUnavailable }}
              accessibilityLabel={o.tabBarAccessibilityLabel ?? label}
            >
              <View style={styles.iconSlot}>
                <View>
                  {o.tabBarIcon?.({ focused, color, size: 24 })}
                  {badge != null ? (
                    <Text style={[styles.badge, o.tabBarBadgeStyle as TextStyle]} numberOfLines={1}>{String(badge)}</Text>
                  ) : null}
                </View>
              </View>
              {showLabel ? (
                <Text
                  style={[styles.label, o.tabBarLabelStyle as TextStyle, { color }, focused && styles.labelActive]}
                  numberOfLines={1}
                >
                  {label}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </GestureDetector>
  );
}

const RAIL_W = 80;

const styles = StyleSheet.create({
  root: { flex: 1 },
  row: { flexDirection: 'row' },
  scenes: { flex: 1, overflow: 'hidden' },
  bar: { flexDirection: 'row' },
  rail: { width: RAIL_W, alignItems: 'center', gap: 12 },
  indicator: { position: 'absolute', width: INDICATOR_W, height: INDICATOR_H, borderRadius: INDICATOR_H / 2 },
  item: { flex: 1, alignItems: 'center', paddingTop: 12, paddingBottom: 12, minHeight: 64 },
  itemIconOnly: { paddingTop: 16, paddingBottom: 16, justifyContent: 'center' },
  railItem: { width: RAIL_W, alignItems: 'center' },
  railItemIconOnly: { paddingVertical: 4 },
  iconSlot: { width: INDICATOR_W, height: INDICATOR_H, alignItems: 'center', justifyContent: 'center' },
  label: { marginTop: 4, fontSize: 12, fontWeight: '500', lineHeight: 16 },
  labelActive: { fontWeight: '700' },
  unavailable: { opacity: 0.4 },
  badge: {
    position: 'absolute', top: -4, right: -10, minWidth: 16, height: 16, borderRadius: 8,
    paddingHorizontal: 4, fontSize: 10, lineHeight: 16, textAlign: 'center', overflow: 'hidden',
  },
});

type Props = DefaultNavigatorOptions<
  ParamListBase,
  string | undefined,
  TabNavigationState<ParamListBase>,
  PagerTabOptions,
  BottomTabNavigationEventMap,
  BottomTabNavigationProp<ParamListBase>
> & TabRouterOptions;

function PagerTabNavigator({
  id, initialRouteName, backBehavior, UNSTABLE_routeNamesChangeBehavior, children, layout,
  screenListeners, screenOptions, screenLayout, UNSTABLE_router,
}: Props) {
  const { state, descriptors, navigation, NavigationContent } = useNavigationBuilder<
    TabNavigationState<ParamListBase>,
    TabRouterOptions,
    TabActionHelpers<ParamListBase>,
    PagerTabOptions,
    BottomTabNavigationEventMap
  >(TabRouter, {
    id, initialRouteName, backBehavior, UNSTABLE_routeNamesChangeBehavior, children, layout,
    screenListeners, screenOptions, screenLayout, UNSTABLE_router,
  });
  return (
    <NavigationContent>
      <PagerTabView state={state} navigation={navigation as unknown as Navigation} descriptors={descriptors as unknown as Descriptors} />
    </NavigationContent>
  );
}

export type PagerTabTypeBag<
  ParamList extends ParamListBase = ParamListBase,
  NavigatorID extends string | undefined = string | undefined,
> = {
  ParamList: ParamList;
  NavigatorID: NavigatorID;
  State: TabNavigationState<ParamList>;
  ScreenOptions: PagerTabOptions;
  EventMap: BottomTabNavigationEventMap;
  NavigationList: {
    [RouteName in keyof ParamList]: BottomTabNavigationProp<ParamList, RouteName, NavigatorID>;
  };
  Navigator: typeof PagerTabNavigator;
};

export function createPagerTabNavigator<
  const ParamList extends ParamListBase,
  const NavigatorID extends string | undefined = string | undefined,
  const TypeBag extends NavigatorTypeBagBase = PagerTabTypeBag<ParamList, NavigatorID>,
  const Config extends StaticConfig<TypeBag> = StaticConfig<TypeBag>,
>(config?: Config): TypedNavigator<TypeBag, Config> {
  return createNavigatorFactory(PagerTabNavigator)(config);
}
