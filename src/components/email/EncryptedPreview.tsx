import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { Lock } from '../icons';
import { useLocaleStore } from '../../stores/locale-store';
import { useColors } from '../../theme/colors';
import { spacing } from '../../theme/tokens';

/**
 * Takes the place of an encrypted message's preview. The lock and the italics
 * tell it from the text of a message. `style` is the preview's own.
 */
export function EncryptedPreview({ style }: { style?: StyleProp<TextStyle> }) {
  const c = useColors();
  const t = useLocaleStore((s) => s.t);
  return (
    <View style={styles.row}>
      <Lock size={12} color={c.textMuted} />
      <Text style={[style, styles.text]} numberOfLines={1}>
        {t('email_list.encrypted_message', 'Encrypted message')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  text: { flexShrink: 1, fontStyle: 'italic' },
});
