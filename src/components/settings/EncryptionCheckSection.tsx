import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { AlertTriangle, Check, ChevronDown, ChevronUp, ShieldAlert, ShieldCheck, Shield } from '../icons';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { encryptionCheckRows, overallCheckTone, type CheckInput, type CheckTone } from '../../lib/crypto/encryption-check';

function toneColor(c: ThemePalette, tone: CheckTone): string {
  switch (tone) {
    case 'ok': return c.success;
    case 'warn': return c.warning;
    case 'error': return c.error;
    default: return c.mutedForeground;
  }
}

/** The tone's colour at `alpha` (0 to 1), for the tinted card and icon backgrounds. */
function tint(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return 'transparent';
  return `${color}${Math.round(alpha * 255).toString(16).padStart(2, '0')}`;
}

function ToneIcon({ tone, color, size }: { tone: CheckTone; color: string; size: number }) {
  if (tone === 'ok') return <Check size={size} color={color} />;
  if (tone === 'warn') return <AlertTriangle size={size} color={color} />;
  if (tone === 'error') return <ShieldAlert size={size} color={color} />;
  return <Shield size={size} color={color} />;
}

/**
 * Settings › Encryption: the account encryption check, above everything else
 * as the webmail has it above its tabs. Collapsed, it is one line with a dot
 * per row; tapped, it shows the five rows, each a status over a fixed text.
 */
export function EncryptionCheckSection({ input }: { input: CheckInput }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const [open, setOpen] = React.useState(false);

  const rows = encryptionCheckRows(input, t);
  const overall = overallCheckTone(rows, input.storedMail === null);
  const main = toneColor(c, overall);
  const title = t('encryption.check.title', 'Account encryption check');
  const subtitle = t('encryption.check.subtitle', 'Check for real end-to-end encryption with OpenPGP or S/MIME');

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}. ${subtitle}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => [styles.header, { backgroundColor: tint(main, 0.12), borderColor: tint(main, 0.25) }, pressed && styles.pressed]}
      >
        <View style={[styles.mainIcon, { backgroundColor: tint(main, 0.25) }]}>
          {overall === 'error' ? <ShieldAlert size={20} color={main} /> : <ShieldCheck size={20} color={main} />}
        </View>
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: main }]}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
        <View style={styles.dots} importantForAccessibility="no-hide-descendants">
          {rows.map((row) => <View key={row.id} style={[styles.dot, { backgroundColor: toneColor(c, row.tone) }]} />)}
        </View>
        {open ? <ChevronUp size={20} color={main} /> : <ChevronDown size={20} color={main} />}
      </Pressable>
      {open && (
        <View style={styles.rows}>
          {rows.map((row) => {
            const color = toneColor(c, row.tone);
            return (
              <View
                key={row.id}
                accessible
                accessibilityLabel={`${row.label}. ${row.status} ${row.about}`}
                style={[styles.row, { backgroundColor: tint(color, 0.08), borderColor: tint(color, 0.22) }]}
              >
                <View style={[styles.rowIcon, { backgroundColor: tint(color, 0.2) }]}>
                  <ToneIcon tone={row.tone} color={color} size={18} />
                </View>
                <View style={styles.rowText}>
                  <Text style={[styles.rowLabel, { color }]}>{row.label}</Text>
                  <Text style={[styles.rowStatus, row.tone === 'muted' && styles.rowStatusMuted]}>{row.status}</Text>
                  <Text style={styles.rowAbout}>{row.about}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    container: { gap: spacing.sm },
    header: {
      flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.md,
      borderRadius: radius.md, borderWidth: 1,
    },
    pressed: { opacity: 0.8 },
    mainIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
    headerText: { flex: 1, minWidth: 0, gap: 2 },
    title: { ...typography.captionMedium, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },
    subtitle: { ...typography.caption, color: c.text, opacity: 0.8 },
    dots: { flexDirection: 'row', gap: 5 },
    dot: { width: 9, height: 9, borderRadius: 4.5 },
    rows: { gap: spacing.sm },
    row: {
      flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.md,
      borderRadius: radius.md, borderWidth: 1,
    },
    rowIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    rowText: { flex: 1, minWidth: 0, gap: 2 },
    rowLabel: { ...typography.small, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
    rowStatus: { ...typography.bodySemibold, color: c.text },
    rowStatusMuted: { opacity: 0.75 },
    rowAbout: { ...typography.caption, color: c.textMuted },
  });
}
