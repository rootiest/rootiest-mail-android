import React from 'react';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SquarePen } from './icons';
import { ExtendingFab } from './ExtendingFab';
import { useEmailStore } from '../stores/email-store';
import { useSendUndoStore } from '../stores/send-undo-store';
import { useLocaleStore } from '../stores/locale-store';
import { perfStart } from '../lib/perf-marks';
import { spacing } from '../theme/tokens';
import { useColors } from '../theme/colors';

/** Height of the undo bar plus a gap, for lifting the compose button. */
const UNDO_BAR_CLEARANCE = 60;

/**
 * The floating compose button at the bottom right of a mail list: a folder
 * or a unified view (#194). The list keeps its last row clear of it with
 * `LIST_BOTTOM_CLEARANCE`. It shows its name while `extended` and folds to
 * its icon otherwise.
 */
export function ComposeFab({ onPress, split, extended = true }: {
  onPress: () => void;
  /** The list has a reading pane beside it, so it isn't at the window's right edge. */
  split: boolean;
  extended?: boolean;
}) {
  const c = useColors();
  const t = useLocaleStore((s) => s.t);
  const insets = useSafeAreaInsets();
  // The undo bar floats over the list's bottom right on a phone (on a split
  // layout it sits over the reading pane instead).
  const listUndo = useEmailStore((s) => s.pendingUndo != null);
  const sendUndo = useSendUndoStore((s) => s.pending != null);
  const undoBarUp = !split && (listUndo || sendUndo);
  const foreground = c.fabForeground ?? c.primaryForeground;
  return (
    <ExtendingFab
      extended={extended}
      icon={<SquarePen size={24} color={foreground} />}
      label={t('email_list.new_email', 'New Email')}
      accessibilityLabel={t('sidebar.mobile.compose', 'Compose')}
      color={foreground}
      background={c.fab ?? c.primary}
      onPress={() => {
        perfStart('compose-open');
        onPress();
      }}
      style={[
        styles.fab,
        // Lifted over the phone's undo bar, which used to cover it.
        undoBarUp && { bottom: spacing.lg + UNDO_BAR_CLEARANCE },
        { right: spacing.lg + (split ? 0 : insets.right) },
      ]}
    />
  );
}

/** Bottom padding for a list under the compose button, so its last row can scroll clear of it. */
export const LIST_BOTTOM_CLEARANCE = 100;

const styles = StyleSheet.create({
  fab: { position: 'absolute', right: spacing.lg, bottom: spacing.lg },
});
