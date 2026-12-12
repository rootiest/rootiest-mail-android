import React from 'react';
import { View, Text, Modal, TextInput, ActivityIndicator, type TextInputProps, type ViewStyle } from 'react-native';
import { AlertTriangle } from './icons';
import Button from './Button';
import { spacing, radius } from '../theme/tokens';
import { makeDialogStyles } from './dialog-styles';
import { PredictiveBackView } from './PredictiveBackView';
import { useColors } from '../theme/colors';
import { useLocaleStore } from '../stores/locale-store';
import { MODAL_ORIENTATIONS } from '../lib/modal-orientations';
import { useSheetBottomInset } from '../lib/sheet-bottom-inset';

interface DialogInput {
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  // Extra TextInput props (keyboardType, autoCapitalize, secureTextEntry…).
  props?: Omit<TextInputProps, 'value' | 'onChangeText' | 'placeholder' | 'style'>;
}

interface DialogProps {
  visible: boolean;
  title: string;
  message?: string;
  variant?: 'default' | 'destructive';
  confirmText?: string;
  cancelText?: string;
  // Turns the confirm dialog into a prompt (webmail prompt-dialog.tsx).
  input?: DialogInput;
  confirmDisabled?: boolean;
  // While set, the buttons give way to a spinner and this text, the field
  // is locked, and Back does nothing: the action has started.
  busyText?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

const PILL: ViewStyle = { borderRadius: radius.full };

/**
 * A confirm or prompt dialog (webmail confirm-dialog.tsx and
 * prompt-dialog.tsx), drawn like the app's alerts (components/AlertHost):
 * the card of dialog-styles, a red badge when destructive, Cancel and the
 * action as pills along the bottom.
 */
export default function Dialog({
  visible,
  title,
  message,
  variant = 'default',
  confirmText,
  cancelText,
  input,
  confirmDisabled,
  busyText,
  onConfirm,
  onCancel,
}: DialogProps) {
  const c = useColors();
  const styles = React.useMemo(() => makeDialogStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  // The card centres in the space above the keyboard (a prompt's field and
  // its confirm button stay visible) and above the navigation bar.
  const bottomInset = useSheetBottomInset(visible);
  const confirmLabel = confirmText ?? t('common.confirm', 'Confirm');
  const cancelLabel = cancelText ?? t('common.cancel', 'Cancel');
  // On screen: the Back gesture can shrink the card (predictive back).
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => { if (!visible) setShown(false); }, [visible]);
  const busy = !!busyText;
  const close = busy ? () => {} : onCancel;
  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={visible} transparent animationType="fade" onRequestClose={close} onShow={() => setShown(true)}>
      <View style={[styles.backdrop, { paddingBottom: spacing.xxl + bottomInset }]}>
        <PredictiveBackView active={shown && visible && !busy} style={styles.dialog}>
          <View style={styles.content}>
            {variant === 'destructive' && (
              <View style={styles.iconBadge}>
                <AlertTriangle size={20} color={c.error} />
              </View>
            )}
            <Text style={styles.title} accessibilityRole="header">{title}</Text>
            {message ? <Text style={styles.message}>{message}</Text> : null}
            {input ? (
              <TextInput
                value={input.value}
                onChangeText={input.onChangeText}
                placeholder={input.placeholder}
                placeholderTextColor={c.mutedForeground}
                autoFocus
                onSubmitEditing={confirmDisabled || busy ? undefined : onConfirm}
                accessibilityLabel={input.placeholder ?? title}
                style={styles.input}
                {...input.props}
                editable={!busy && input.props?.editable !== false}
              />
            ) : null}
          </View>
          {busy ? (
            <View style={styles.busyRow} accessibilityLiveRegion="polite" accessibilityRole="progressbar" accessibilityLabel={busyText ?? undefined}>
              <ActivityIndicator color={c.primary} />
              <Text style={styles.busyText}>{busyText}</Text>
            </View>
          ) : (
          <View style={styles.footer}>
            <Button variant="outline" size="lg" style={PILL} onPress={onCancel}>
              {cancelLabel}
            </Button>
            <Button
              variant={variant === 'destructive' ? 'destructive' : 'default'}
              size="lg"
              style={PILL}
              onPress={onConfirm}
              disabled={confirmDisabled}
            >
              {confirmLabel}
            </Button>
          </View>
          )}
        </PredictiveBackView>
      </View>
    </Modal>
  );
}
