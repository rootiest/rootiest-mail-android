import React from 'react';
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Button from './Button';
import { makeDialogStyles } from './dialog-styles';
import { PredictiveBackView } from './PredictiveBackView';
import { haptic } from '../lib/haptics';
import { spacing, radius } from '../theme/tokens';
import { useColors } from '../theme/colors';
import { useShouldAnimate } from '../theme/dynamic';
import { useLocaleStore } from '../stores/locale-store';
import { MODAL_ORIENTATIONS } from '../lib/modal-orientations';
import { useSheetBottomInset } from '../lib/sheet-bottom-inset';
import {
  alertButtonVariants, alertButtonsStacked, dismissAlert, mountAlertHost, pressAlertButton, useAlertHostStore,
  type HostedAlert,
} from '../lib/alert-host';

/**
 * Shows every Alert.alert in the app's own dialog (lib/alert-host), in the
 * theme's colours, over whatever is on screen. Mounted once, next to App.
 */
export function AlertHost(): React.ReactElement | null {
  const t = useLocaleStore((s) => s.t);
  const tRef = React.useRef(t);
  tRef.current = t;
  const alert = useAlertHostStore((s) => s.stack[s.stack.length - 1]);
  // The last alert stays drawn while the dialog fades out; its buttons do
  // nothing by then (pressAlertButton finds no alert).
  const shownRef = React.useRef<HostedAlert | undefined>(undefined);
  if (alert) shownRef.current = alert;
  const shown = shownRef.current;

  React.useEffect(() => mountAlertHost(() => tRef.current('common.ok', 'OK')), []);
  // On screen: the Back gesture can shrink the card (predictive back).
  const [windowShown, setWindowShown] = React.useState(false);
  React.useEffect(() => { if (!alert) setWindowShown(false); }, [alert]);

  return (
    <Modal
      supportedOrientations={MODAL_ORIENTATIONS}
      visible={alert != null}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="fade"
      onRequestClose={() => { if (alert) dismissAlert(alert.id, 'back'); }}
      onShow={() => setWindowShown(true)}
    >
      <SafeAreaProvider>
        {shown ? <AlertCard key={shown.id} alert={shown} active={windowShown && alert?.id === shown.id} /> : null}
      </SafeAreaProvider>
    </Modal>
  );
}

const PILL: ViewStyle = { borderRadius: radius.full };
const FULL_WIDTH: ViewStyle = { ...PILL, alignSelf: 'stretch' };
// The card's room (dialog-styles' dialog fills it).
const CARD_FRAME: ViewStyle = { width: '100%', maxWidth: 400, maxHeight: '100%' };

function AlertCard({ alert, active }: { alert: HostedAlert; active: boolean }) {
  const c = useColors();
  const styles = React.useMemo(() => makeDialogStyles(c), [c]);
  const animate = useShouldAnimate();
  const bottomInset = useSheetBottomInset(true);
  const appear = React.useRef(new Animated.Value(animate ? 0 : 1)).current;

  React.useEffect(() => {
    if (!animate) return;
    Animated.timing(appear, { toValue: 1, duration: 180, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [animate, appear]);

  const variants = alertButtonVariants(alert.buttons);
  const stacked = alertButtonsStacked(alert.buttons);
  // Stacked, the main action is on top and Cancel at the bottom.
  const order = alert.buttons.map((_, i) => i);
  if (stacked) order.reverse();

  return (
    <View style={[styles.backdrop, { paddingBottom: spacing.xxl + bottomInset }]}>
      <Pressable style={StyleSheet.absoluteFill} onPress={() => dismissAlert(alert.id, 'outside')} accessible={false} />
      <PredictiveBackView active={active} style={CARD_FRAME}>
      <Animated.View
        style={[styles.dialog, {
          opacity: appear,
          transform: [{ scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }],
        }]}
        accessibilityViewIsModal
      >
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={styles.content} bounces={false}>
          {alert.title ? <Text style={styles.title} accessibilityRole="header">{alert.title}</Text> : null}
          {alert.message ? (
            <Text style={[styles.message, !alert.title && { marginTop: 0, color: c.text }]}>{alert.message}</Text>
          ) : null}
        </ScrollView>
        <View style={stacked ? styles.footerStacked : styles.footer}>
          {order.map((i) => (
            <Button
              key={i}
              size="lg"
              variant={variants[i]}
              style={stacked ? FULL_WIDTH : PILL}
              onPress={() => {
                // A destructive choice (Delete, Discard) gets Android's "reject" buzz.
                if (alert.buttons[i].style === 'destructive') haptic('warning');
                pressAlertButton(alert.id, i);
              }}
            >
              {alert.buttons[i].text}
            </Button>
          ))}
        </View>
      </Animated.View>
      </PredictiveBackView>
    </View>
  );
}
