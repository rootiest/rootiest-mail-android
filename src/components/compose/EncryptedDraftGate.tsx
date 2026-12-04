import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Button from '../Button';
import { UnlockKeyDialog } from '../crypto/UnlockKeyDialog';
import { useColors } from '../../theme/colors';
import { spacing, typography, type ThemePalette } from '../../theme/tokens';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import type { ComposeDraftContext } from '../../navigation/types';
import { isUnlocked } from '../../lib/crypto/keyring';
import { unlockWithoutTyping } from '../../lib/crypto/unlock-mode';
import { draftDecryptionKeys, draftKeyRecord } from '../../lib/crypto/draft-keys';
import { openEncryptedDraft, type SealedPart } from '../../lib/crypto/draft-sealer';
import { DraftFormatError } from '../../lib/crypto/encrypted-drafts';

/**
 * Opens a draft saved encrypted (rootiest/rootiest-wks#18) before the
 * composer shows it: unlocks the member's key (fingerprint, a kept
 * passphrase, else the passphrase dialog) and decrypts the draft. Without
 * the key, or for a draft it can't read, it says why and changes nothing.
 */
export function EncryptedDraftGate({
  draft, onOpened, onClose,
}: {
  draft: ComposeDraftContext;
  onOpened: (opened: { draft: ComposeDraftContext; sealed: Map<string, SealedPart> }) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const insets = useSafeAreaInsets();
  const [asking, setAsking] = React.useState<PgpKeyRecord | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [locked, setLocked] = React.useState(false);

  const open = React.useCallback(async () => {
    try {
      const opened = await openEncryptedDraft(draft, draftDecryptionKeys());
      if (opened.missing > 0) toast.warning(t('encryption.draft_parts_missing', 'Some attachments of this draft are missing. Check them before you send it.'));
      onOpened({ draft: opened.draft, sealed: opened.sealed });
    } catch (err) {
      const reason = err instanceof DraftFormatError ? err.reason : null;
      setProblem(reason === 'newer-version'
        ? t('encryption.draft_newer', 'This draft was saved by a newer version of the app or the webmail. Update the app to open it.')
        : reason === 'no-key'
        ? t('encryption.draft_no_key', 'This draft is encrypted to a key that isn\'t on this device. Restore your key backup under Settings › Encryption to open it.')
        : t('encryption.draft_unreadable', 'This encrypted draft can\'t be read.'));
    }
  }, [draft, onOpened, t]);

  const start = React.useCallback(async () => {
    setProblem(null);
    setLocked(false);
    const record = draftKeyRecord(draft.from?.[0]?.email);
    if (record && !isUnlocked(record) && !(await unlockWithoutTyping(record))) {
      setAsking(record);
      return;
    }
    await open();
  }, [draft, open]);

  React.useEffect(() => { void start(); }, [start]);

  return (
    <View style={[styles.root, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.lg }]}>
      {problem || locked ? (
        <View style={styles.box}>
          <Text style={styles.text}>
            {problem ?? t('encryption.draft_locked', 'This draft is encrypted. Unlock your key to open it.')}
          </Text>
          <View style={styles.buttons}>
            <Button variant="outline" onPress={onClose}>{t('encryption.draft_close', 'Close')}</Button>
            {locked && <Button onPress={() => void start()}>{t('encryption.draft_unlock', 'Unlock')}</Button>}
          </View>
        </View>
      ) : (
        <View style={styles.box}>
          <ActivityIndicator color={c.primary} />
          <Text style={styles.text}>{t('encryption.draft_opening', 'Opening the encrypted draft…')}</Text>
        </View>
      )}
      <UnlockKeyDialog
        record={asking}
        reason={t('encryption.draft_unlock_reason', 'Your key opens this encrypted draft.')}
        onUnlocked={() => { setAsking(null); void open(); }}
        onCancel={() => { setAsking(null); setLocked(true); }}
      />
    </View>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: c.background, paddingHorizontal: spacing.lg, justifyContent: 'center' },
    box: { alignItems: 'center', gap: spacing.md },
    text: { ...typography.body, color: c.text, textAlign: 'center' },
    buttons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  });
}
