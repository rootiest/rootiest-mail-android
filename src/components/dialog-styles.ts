import { StyleSheet } from 'react-native';
import { spacing, radius, typography, type ThemePalette } from '../theme/tokens';

/**
 * The card every dialog draws (components/Dialog and the alerts of
 * components/AlertHost): rounded, raised over a dimmed screen, the title
 * above the text and the buttons along the bottom.
 */
export function makeDialogStyles(c: ThemePalette) {
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'center',
      alignItems: 'center',
      padding: spacing.xxl,
    },
    dialog: {
      width: '100%',
      maxWidth: 400,
      maxHeight: '100%',
      backgroundColor: c.background,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      borderRadius: 24,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.3,
      shadowRadius: 24,
      elevation: 12,
      overflow: 'hidden',
    },
    content: {
      paddingHorizontal: spacing.xxl,
      paddingTop: spacing.xxl,
      paddingBottom: spacing.lg,
    },
    iconBadge: {
      width: 40,
      height: 40,
      borderRadius: radius.full,
      backgroundColor: c.errorBg,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.md,
    },
    title: {
      fontSize: 20,
      fontWeight: '600',
      lineHeight: 28,
      color: c.text,
    },
    message: {
      ...typography.body,
      fontSize: 15,
      lineHeight: 22,
      color: c.mutedForeground,
      marginTop: spacing.sm,
    },
    // The shared Input look: 40 dp, transparent, radius 6.
    input: {
      ...typography.body,
      color: c.text,
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      paddingHorizontal: spacing.md,
      paddingVertical: 0,
      minHeight: 44,
      marginTop: spacing.lg,
    },
    footer: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      flexWrap: 'wrap',
      gap: spacing.sm,
      paddingHorizontal: spacing.xxl,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xxl,
    },
    // In place of the buttons while the dialog's action runs (Dialog busyText).
    busyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      paddingHorizontal: spacing.xxl,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xxl,
      minHeight: 48,
    },
    busyText: {
      ...typography.body,
      flex: 1,
      fontSize: 15,
      color: c.text,
    },
    footerStacked: {
      flexDirection: 'column',
      alignItems: 'stretch',
      gap: spacing.sm,
      paddingHorizontal: spacing.xxl,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xxl,
    },
  });
}
