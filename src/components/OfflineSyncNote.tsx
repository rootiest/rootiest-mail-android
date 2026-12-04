// The offline mail sync's note: a small card over the content, near the
// bottom of the screen at the height of the compose button, in place of the
// banner above the header (components/OfflineCacheBanner), which pushed the
// header down while it showed. What it says comes from lib/offline-sync-note.

import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import Animated, {
  Easing, runOnJS, useAnimatedProps, useAnimatedStyle, useFrameCallback, useSharedValue,
} from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { AlertCircle, CloudDownload, X } from './icons';
import { useOfflineCacheStore } from '../stores/offline-cache-store';
import { useEmailStore } from '../stores/email-store';
import { useSendUndoStore } from '../stores/send-undo-store';
import { useLayout } from '../lib/use-layout';
import { formatBytes } from '../lib/offline-sync';
import { noteMotion, syncNoteContent, type SyncNoteKind } from '../lib/offline-sync-note';
import { MAX_FRAME_STEP_MS } from '../lib/open-from-row';
import { undoSnackbarColors } from './undo-snackbar-colors';
import { spacing, radius, typography, componentSizes } from '../theme/tokens';
import { useColors } from '../theme/colors';
import { useShouldAnimate } from '../theme/dynamic';
import { useLocaleStore } from '../stores/locale-store';

const AnimatedPath = Animated.createAnimatedComponent(Path);

// The check inside the disc, and its length for drawing it in.
const CHECK_PATH = 'M7.5 12.5l3 3l6 -6.5';
const CHECK_LENGTH = 14;
const BADGE = 20;
const MIN_HEIGHT = 44;
// The extended compose button sits at the end of the same line.
const FAB_ROOM = 172;
// The phone's undo bar, which the compose button also makes room for.
const UNDO_BAR_CLEARANCE = 60;
// Level with the compose button's middle (it sits spacing.lg above the tab bar).
const BOTTOM = spacing.lg + (componentSizes.fab - MIN_HEIGHT) / 2;

const ENTER = Easing.bezierFn(0.2, 0, 0, 1);
const POP = Easing.out(Easing.back(1.8));
const DRAW = Easing.bezierFn(0.3, 0, 0.2, 1);

/**
 * Shows the offline sync while it runs and how it ended. A finished or
 * cancelled sync draws its note, holds it and fades it out by itself; a
 * failure stays until it is dismissed. It never takes room from the layout.
 */
export function OfflineSyncNote(): React.ReactElement | null {
  const c = useColors();
  const t = useLocaleStore((s) => s.t);
  const sync = useOfflineCacheStore((s) => s.sync);
  const requestAbort = useOfflineCacheStore((s) => s.requestAbort);
  const resetSync = useOfflineCacheStore((s) => s.resetSync);
  const animate = useShouldAnimate();
  const { isSplit } = useLayout();
  const listUndo = useEmailStore((s) => s.pendingUndo != null);
  const sendUndo = useSendUndoStore((s) => s.pending != null);
  const lift = !isSplit && (listUndo || sendUndo) ? UNDO_BAR_CLEARANCE : 0;
  const content = syncNoteContent(sync, t, formatBytes);
  const kind: SyncNoteKind | null = content?.kind ?? null;

  // One clock for the whole note, stepped by frames: a frame held up (a
  // screen opening at start-up) pauses the motion instead of skipping it.
  const clock = useSharedValue(0);
  const kindValue = useSharedValue<SyncNoteKind>('progress');
  // How far in the note was when its phase began.
  const from = useSharedValue(0);
  const animateValue = useSharedValue(animate);
  const ended = useSharedValue(false);
  const appear = useSharedValue(0);
  const badge = useSharedValue(0);
  const check = useSharedValue(0);
  const leave = useSharedValue(0);

  const frameRef = React.useRef<{ setActive: (on: boolean) => void } | null>(null);
  const settle = React.useCallback((gone: boolean) => {
    frameRef.current?.setActive(false);
    if (!gone) return;
    // Not a sync that has started again meanwhile.
    const { phase } = useOfflineCacheStore.getState().sync;
    if (phase === 'done' || phase === 'cancelled') resetSync();
  }, [resetSync]);

  const frame = useFrameCallback((f) => {
    'worklet';
    if (ended.value) return;
    clock.value += Math.min(Math.max(f.timeSincePreviousFrame ?? 0, 0), MAX_FRAME_STEP_MS);
    const m = noteMotion(clock.value, kindValue.value, from.value, animateValue.value);
    appear.value = m.appear;
    badge.value = m.badge;
    check.value = m.check;
    leave.value = m.leave;
    if (m.settled) {
      ended.value = true;
      runOnJS(settle)(m.leave >= 1);
    }
  }, false);
  frameRef.current = frame;

  // A new kind of note starts its motion again; one already on screen does
  // not come in a second time.
  const lastKind = React.useRef<SyncNoteKind | null>(null);
  React.useEffect(() => {
    const was = lastKind.current;
    lastKind.current = kind;
    if (kind === null) {
      frame.setActive(false);
      appear.value = 0;
      return;
    }
    if (kind === was) return;
    clock.value = 0;
    kindValue.value = kind;
    from.value = was === null ? 0 : appear.value;
    ended.value = false;
    frame.setActive(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  React.useEffect(() => { animateValue.value = animate; }, [animate, animateValue]);
  React.useEffect(() => () => frame.setActive(false), [frame]);

  const noteStyle = useAnimatedStyle(() => {
    const inT = ENTER(appear.value);
    const outT = leave.value;
    return {
      // Out of reach as well as out of sight.
      display: appear.value > 0 ? 'flex' as const : 'none' as const,
      opacity: inT * (1 - outT),
      transform: [{ translateY: (1 - inT) * 12 + outT * 8 }],
    };
  });
  const badgeStyle = useAnimatedStyle(() => ({ transform: [{ scale: POP(badge.value) }] }));
  const checkProps = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LENGTH * (1 - DRAW(check.value)) }));

  if (!content) return null;

  const colors = undoSnackbarColors(c);
  const isError = content.kind === 'error';
  const fg = isError ? c.errorForeground : colors.label;
  const announces = content.kind !== 'progress';

  return (
    <View pointerEvents="box-none" style={[styles.lane, { bottom: BOTTOM + lift, right: FAB_ROOM }]}>
      <Animated.View
        pointerEvents={content.sticky || content.cancel ? 'auto' : 'none'}
        style={[styles.note, { backgroundColor: isError ? c.error : colors.bar }, noteStyle]}
        accessibilityRole={isError ? 'alert' : undefined}
        accessibilityLiveRegion={announces ? 'polite' : 'none'}
        testID="offline-sync-note"
      >
        <View style={styles.badge}>
          {content.kind === 'done' ? (
            <Animated.View style={badgeStyle}>
              <Svg width={BADGE} height={BADGE} viewBox="0 0 24 24">
                <Circle cx={12} cy={12} r={11} fill={c.success} />
                <AnimatedPath
                  d={CHECK_PATH}
                  fill="none"
                  stroke={c.successForeground}
                  strokeWidth={2.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={CHECK_LENGTH}
                  animatedProps={checkProps}
                />
              </Svg>
            </Animated.View>
          ) : isError ? (
            <AlertCircle size={18} color={fg} />
          ) : (
            <CloudDownload size={18} color={fg} />
          )}
        </View>
        <View style={styles.text}>
          <Text style={[styles.title, { color: fg }]} numberOfLines={1}>{content.title}</Text>
          {!!content.subtitle && (
            <Text style={[styles.subtitle, { color: fg }]} numberOfLines={2}>{content.subtitle}</Text>
          )}
          {content.progress !== null && (
            <View style={[styles.track, { backgroundColor: withAlpha(fg, 0.25) }]}>
              <View style={[styles.fill, { backgroundColor: fg, width: `${Math.round(content.progress * 100)}%` }]} />
            </View>
          )}
        </View>
        {content.cancel && (
          <Pressable onPress={requestAbort} hitSlop={8} style={styles.action} accessibilityRole="button">
            <Text style={[styles.actionText, { color: fg }]}>{t('common.cancel', 'Cancel')}</Text>
          </Pressable>
        )}
        {content.sticky && (
          <Pressable
            onPress={resetSync}
            hitSlop={10}
            style={styles.dismiss}
            accessibilityRole="button"
            accessibilityLabel={t('common.dismiss', 'Dismiss')}
          >
            <X size={16} color={fg} />
          </Pressable>
        )}
      </Animated.View>
    </View>
  );
}

/** `#rrggbb` with an alpha; other colour forms are returned as they are. */
function withAlpha(color: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  lane: {
    position: 'absolute',
    left: spacing.lg,
    flexDirection: 'row',
    alignItems: 'flex-end',
    zIndex: 30,
  },
  note: {
    flexShrink: 1,
    minHeight: MIN_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: radius.lg,
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
  badge: { width: BADGE, height: BADGE, alignItems: 'center', justifyContent: 'center' },
  text: { flexShrink: 1 },
  title: { ...typography.captionMedium },
  subtitle: { ...typography.small, opacity: 0.85 },
  track: { marginTop: 4, height: 3, borderRadius: radius.full, overflow: 'hidden', minWidth: 120 },
  fill: { height: '100%' },
  action: { paddingHorizontal: spacing.xs, paddingVertical: 4 },
  actionText: { ...typography.captionMedium },
  dismiss: { padding: 2 },
});
