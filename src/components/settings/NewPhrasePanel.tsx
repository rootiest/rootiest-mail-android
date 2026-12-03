import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Button from '../Button';
import { ToggleSwitch } from './settings-section';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import { phraseWords } from '../../lib/crypto/recovery-phrase';
import { shareTextFile } from '../../lib/crypto/encryption-setup';

/**
 * A new recovery phrase, shown before the key it protects is made (set up
 * encryption, replace key): the twelve words, Copy, Save as a file, and
 * "I've saved my recovery phrase", which the caller waits for.
 */
export function NewPhrasePanel({ phrase, text, saved, onSaved, onError }: {
  phrase: string;
  text: string;
  saved: boolean;
  onSaved: (saved: boolean) => void;
  onError: (message: string) => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const words = phraseWords(phrase);

  const copyPhrase = async () => {
    await Clipboard.setStringAsync(phrase);
    toast.info(t('encryption.setup_phrase_copied', 'Copied. Paste it somewhere safe, then copy something else so it doesn\'t stay on the clipboard.'));
  };

  const savePhraseFile = async () => {
    try {
      await shareTextFile('rootiest-recovery-phrase.txt', `${t('encryption.setup_phrase_file_header', 'Rootiest Mail recovery phrase')}\n\n${phrase}\n`, 'text/plain', t('encryption.setup_phrase_save', 'Save as a file'));
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <Text style={styles.text}>{text}</Text>
      <View style={styles.words} accessibilityLabel={phrase}>
        {words.map((word, i) => (
          <Text key={`${i}-${word}`} style={styles.word} selectable>{`${i + 1}. ${word}`}</Text>
        ))}
      </View>
      <View style={styles.buttons}>
        <Button size="sm" variant="outline" onPress={() => void copyPhrase()}>{t('encryption.setup_phrase_copy', 'Copy')}</Button>
        <Button size="sm" variant="outline" onPress={() => void savePhraseFile()}>{t('encryption.setup_phrase_save', 'Save as a file')}</Button>
      </View>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>{t('encryption.setup_phrase_saved', 'I\'ve saved my recovery phrase')}</Text>
        <ToggleSwitch checked={saved} onChange={onSaved} accessibilityLabel={t('encryption.setup_phrase_saved', 'I\'ve saved my recovery phrase')} />
      </View>
      <Text style={styles.note}>{t('encryption.setup_phrase_note', 'We can\'t show it again after this, and we can\'t recover it for you.')}</Text>
    </>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    text: { ...typography.body, color: c.text },
    note: { ...typography.caption, color: c.textMuted },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: spacing.xs },
    rowLabel: { ...typography.body, color: c.text, flex: 1 },
    words: {
      flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, padding: spacing.md,
      borderWidth: 1, borderColor: c.border, borderRadius: radius.sm,
    },
    word: { width: '30%', fontFamily: 'monospace', fontSize: 14, color: c.text },
    buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  });
}
