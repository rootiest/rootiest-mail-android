import React from 'react';
import { View, Text, StyleSheet, Pressable, Animated, Easing, useWindowDimensions } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { RootStackParamList } from '../navigation/types';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFloatingCardFrame, useLayout } from '../lib/use-layout';
import { pushPromptFrame, usePromptListColumn } from '../lib/push-prompt-frame';
import { KeyRound, X } from './icons';
import Button from './Button';
import { spacing, radius, typography, type ThemePalette } from '../theme/tokens';
import { useColors } from '../theme/colors';
import { useAnimDuration } from '../theme/dynamic';
import { useAuthStore } from '../stores/auth-store';
import { useLocaleStore } from '../stores/locale-store';
import { useCryptoKeysStore } from '../stores/crypto-keys-store';
import { setPendingSettingsTab } from '../navigation/pending-settings-tab';
import {
  dismissEncryptionPrompt, encryptionPromptKind, useFloatingPromptSlot, usePendingEncryptionAction, type EncryptionPromptKind,
} from '../lib/crypto/encryption-prompt';

// After the notifications card has had its turn (it comes 1.5 s in).
const PROMPT_DELAY_MS = 2500;

/**
 * "Set up encryption" or "Restore your key" (lib/crypto/encryption-prompt.ts
 * says when), floating above the tab bar like the notifications card and
 * never at the same time: it waits while that one is up. Its button opens
 * Settings › Encryption with the set up sheet, or the restore of the server
 * backup, started; either button keeps it away for the account.
 */
export function EncryptionOnboardingPrompt(): React.ReactElement | null {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const pushShowing = useFloatingPromptSlot((s) => s.pushShowing);

  const [kind, setKind] = React.useState<EncryptionPromptKind | null>(null);
  const insets = useSafeAreaInsets();
  const frame = useFloatingCardFrame();
  const { isSplit } = useLayout();
  const { width: windowWidth } = useWindowDimensions();
  const listColumn = usePromptListColumn();
  const place = pushPromptFrame({ frame, split: isSplit, windowWidth, listColumn });
  const duration = useAnimDuration(200);
  const appear = React.useRef(new Animated.Value(0)).current;

  React.useEffect(() => {
    setKind(null);
    if (!isAuthenticated || !client || !activeAccountId) return;
    let cancelled = false;
    const check = async () => {
      // The keys here are read from storage first.
      const persist = useCryptoKeysStore.persist;
      if (persist && !persist.hasHydrated()) {
        await new Promise<void>((resolve) => { const stop = persist.onFinishHydration(() => { stop(); resolve(); }); });
      }
      const found = await encryptionPromptKind(activeAccountId).catch(() => null);
      if (!cancelled) setKind(found);
    };
    const timer = setTimeout(() => { void check(); }, PROMPT_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isAuthenticated, client, activeAccountId]);

  const visible = kind !== null && !pushShowing;

  React.useEffect(() => {
    if (!visible) return;
    appear.setValue(0);
    Animated.timing(appear, {
      toValue: 1,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [visible, appear, duration]);

  if (!visible || !activeAccountId || !kind) return null;

  const close = () => {
    setKind(null);
    void dismissEncryptionPrompt(activeAccountId);
  };

  const open = () => {
    close();
    usePendingEncryptionAction.getState().set(kind);
    setPendingSettingsTab('encryption');
    navigation.navigate('MainTabs', { screen: 'Settings' } as never);
  };

  const restore = kind === 'restore';
  const title = restore
    ? t('encryption.prompt_restore_title', 'Restore your key')
    : t('encryption.prompt_setup_title', 'Set up encryption');

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[
        styles.wrap,
        {
          left: place.left, right: place.right, bottom: insets.bottom + place.bottom,
          opacity: appear,
          transform: [{ translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }) }],
        },
      ]}
    >
      <View style={styles.card} accessibilityRole="summary" accessibilityLiveRegion="polite">
        <View style={styles.iconWrap}>
          <KeyRound size={18} color={c.primary} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>
            {restore
              ? t('encryption.prompt_restore_body', 'Your key has a backup on the Rootiest server. Restore it on this device to read and send encrypted mail.')
              : t('encryption.prompt_setup_body', 'Keep your mail private with a key of your own. It takes a few minutes, and you choose how your key is kept.')}
          </Text>
          <View style={styles.actions}>
            <Button size="sm" onPress={open}>{title}</Button>
            <Button size="sm" variant="ghost" onPress={close}>{t('push_prompt.dismiss', 'Not now')}</Button>
          </View>
        </View>
        <Pressable
          onPress={close}
          hitSlop={14}
          accessibilityRole="button"
          accessibilityLabel={t('encryption.prompt_dismiss_aria', 'Dismiss the encryption prompt')}
          style={styles.close}
        >
          <X size={16} color={c.mutedForeground} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    wrap: {
      position: 'absolute',
      zIndex: 50,
    },
    card: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.md,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.card,
      shadowColor: '#000',
      shadowOpacity: 0.25,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
      elevation: 6,
    },
    iconWrap: {
      width: 36,
      height: 36,
      borderRadius: radius.full,
      backgroundColor: c.primaryBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    title: { ...typography.bodyMedium, color: c.text },
    body: { ...typography.caption, color: c.mutedForeground, marginTop: 2 },
    actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
    close: { padding: 2 },
  });
}
