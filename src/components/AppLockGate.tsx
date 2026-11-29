import React from 'react';
import { AppState, BackHandler, Modal, StyleSheet, Text, View } from 'react-native';
import Button from './Button';
import { Lock } from './icons';
import { useColors } from '../theme/colors';
import { spacing, typography, type ThemePalette } from '../theme/tokens';
import { useLocaleStore } from '../stores/locale-store';
import { useSettingsStore } from '../stores/settings-store';
import { appLockChecking, checkAppLock, lockDue } from '../lib/app-lock';
import { isRootiest, ROOTIEST_APP_NAME } from '../lib/rootiest';

const APP_NAME = isRootiest ? ROOTIEST_APP_NAME : 'Bulwark';

/**
 * App lock (Settings > Security): covers the app when it opens, and when it
 * comes back after the chosen time in the background, until a fingerprint,
 * face or the device PIN unlocks it. Until the settings are loaded the app is
 * covered too, so nothing shows before the lock does.
 */
export function AppLockGate() {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const hydrated = useSettingsStore((s) => s.hydrated);
  const appLock = useSettingsStore((s) => s.appLock);
  const [locked, setLocked] = React.useState(false);
  const startedRef = React.useRef(false);
  const backgroundSinceRef = React.useRef<number | null>(null);

  // Locked from the start when the setting is on.
  React.useEffect(() => {
    if (!hydrated || startedRef.current) return;
    startedRef.current = true;
    if (appLock) setLocked(true);
  }, [hydrated, appLock]);

  // Turned off: nothing stays locked.
  React.useEffect(() => {
    if (!appLock) setLocked(false);
  }, [appLock]);

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        if (!appLockChecking() && backgroundSinceRef.current == null) backgroundSinceRef.current = Date.now();
      } else if (state === 'active') {
        const since = backgroundSinceRef.current;
        backgroundSinceRef.current = null;
        const settings = useSettingsStore.getState();
        if (settings.appLock && lockDue(since, Date.now(), settings.appLockAfterSeconds)) setLocked(true);
      }
    });
    return () => sub.remove();
  }, []);

  const unlock = React.useCallback(async () => {
    if (await checkAppLock(t('app_lock.prompt', 'Unlock {app}', { app: APP_NAME }))) setLocked(false);
  }, [t]);

  // Ask as soon as the lock shows.
  React.useEffect(() => {
    if (locked && AppState.currentState === 'active') void unlock();
  }, [locked, unlock]);

  if (!hydrated) return <View style={[StyleSheet.absoluteFill, { backgroundColor: c.background }]} />;
  if (!locked) return null;
  return (
    <Modal
      visible
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => BackHandler.exitApp()}
    >
      <View style={styles.screen}>
        <Lock size={48} color={c.textMuted} />
        <Text style={styles.title} accessibilityRole="header">{t('app_lock.title', '{app} is locked', { app: APP_NAME })}</Text>
        <Text style={styles.text}>{t('app_lock.description', 'Unlock with your fingerprint, face or screen lock.')}</Text>
        <Button onPress={() => void unlock()}>{t('app_lock.unlock', 'Unlock')}</Button>
      </View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    screen: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl, backgroundColor: c.background },
    title: { ...typography.h3, color: c.text, textAlign: 'center' },
    text: { ...typography.body, color: c.textMuted, textAlign: 'center', marginBottom: spacing.md },
  });
}
