import React from 'react';
import { View, Text, StyleSheet, Alert, Modal, Pressable, ScrollView, ActivityIndicator } from 'react-native';
import Button from '../Button';
import { spacing, radius, typography, type ThemePalette } from '../../theme/tokens';
import { useColors } from '../../theme/colors';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import type { PgpKeyRecord } from '../../stores/crypto-keys-store';
import type { Identity } from '../../api/types';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { keyLabel } from '../../lib/crypto/key-labels';
import {
  publishNeedsAttention, publishSummary, publishTargets, publishedState, type PublishRowState as RowState, type PublishTarget,
} from '../../lib/crypto/key-publishing';

/**
 * Publish one of your PGP keys in your address's key directory (WKD) by
 * emailing it to the domain's key service from that address, or take it down
 * (lib/crypto/key-publishing.ts, api/key-submission.ts). Lists each address
 * of the key you send from whose domain takes submissions, with what the
 * directory publishes for it now: one line for them all (how many publish
 * this key), and the addresses on request, as the webmail's "Publish your
 * key" has them. They open by themselves when none publishes the key or one
 * publishes a different key.
 */
export function PublishKeySheet({ record, onClose }: { record: PgpKeyRecord | null; onClose: () => void }) {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const bottomInset = useSheetBottomInset(!!record);
  const [targets, setTargets] = React.useState<PublishTarget[] | null>(null);
  const [identities, setIdentities] = React.useState<Identity[]>([]);
  const [states, setStates] = React.useState<Record<string, RowState>>({});
  const [error, setError] = React.useState<string | null>(null);
  // The addresses shown or not; undefined until checked, then as the member leaves them.
  const [open, setOpen] = React.useState<boolean | undefined>(undefined);

  const check = React.useCallback(async (rec: PgpKeyRecord, list: PublishTarget[]) => {
    setStates(Object.fromEntries(list.map((x) => [x.email, 'checking' as RowState])));
    await Promise.all(list.map(async (x) => {
      const state = await publishedState(x.email, rec.fingerprint).catch(() => 'none' as const);
      setStates((s) => ({ ...s, [x.email]: state }));
    }));
  }, []);

  React.useEffect(() => {
    if (!record) return;
    let live = true;
    setTargets(null);
    setStates({});
    setError(null);
    setOpen(undefined);
    void (async () => {
      try {
        const { getIdentities } = await import('../../api/identity');
        const ids = await getIdentities();
        const list = await publishTargets(record, ids.map((i) => i.email));
        if (!live) return;
        setIdentities(ids);
        setTargets(list);
        await check(record, list);
      } catch (err) {
        if (live) { setTargets([]); setError(err instanceof Error ? err.message : String(err)); }
      }
    })();
    return () => { live = false; };
  }, [record, check]);

  const rowStates = (targets ?? []).map((x) => states[x.email]);
  const attention = publishNeedsAttention(rowStates);
  React.useEffect(() => {
    if (open === undefined && attention) setOpen(true);
  }, [open, attention]);
  const shown = open === true;

  const send = async (target: PublishTarget, remove: boolean) => {
    if (!record) return;
    const identity = identities.find((i) => i.email.toLowerCase() === target.email);
    if (!identity) return;
    setStates((s) => ({ ...s, [target.email]: 'sending' }));
    try {
      const { sendKeySubmission } = await import('../../api/key-submission');
      await sendKeySubmission({ identity, to: target.submissionAddress, publicKeyArmored: remove ? undefined : record.publicKeyArmored });
      setStates((s) => ({ ...s, [target.email]: 'sent' }));
      toast.success(remove
        ? t('encryption.publish_remove_sent', 'Asked to remove your key')
        : t('encryption.publish_sent', 'Key sent for publishing'));
    } catch (err) {
      setStates((s) => ({ ...s, [target.email]: 'none' }));
      Alert.alert(t('encryption.publish_title', 'Publish your key'), err instanceof Error ? err.message : String(err));
    }
  };

  const confirmRemove = (target: PublishTarget) => {
    Alert.alert(
      t('encryption.publish_remove_title', 'Remove your published key?'),
      t('encryption.publish_remove_message', 'Your key is taken out of the key directory for {email}. Apps that already have it keep their copy until they check again.', { email: target.email }),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        { text: t('encryption.publish_remove', 'Remove'), style: 'destructive', onPress: () => void send(target, true) },
      ],
    );
  };

  const statusText = (state: RowState | undefined): { text: string; color: string } => {
    switch (state) {
      case 'this': return { text: t('encryption.publish_state_this', 'This key is published.'), color: c.success };
      case 'other': return { text: t('encryption.publish_state_other', 'A different key is published for this address.'), color: c.warning };
      case 'none': return { text: t('encryption.publish_state_none', 'Not published.'), color: c.textMuted };
      case 'sent': return { text: t('encryption.publish_state_sent', 'Sent. You get a reply when it is done, usually within a few minutes.'), color: c.textMuted };
      default: return { text: t('encryption.publish_state_checking', 'Checking…'), color: c.textMuted };
    }
  };

  return (
    <Modal supportedOrientations={MODAL_ORIENTATIONS} visible={!!record} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, { paddingBottom: spacing.lg + bottomInset }]}>
        {/* Behind the card, not around it: a Pressable around the ScrollView takes swipes on its text, so it would not scroll on Android */}
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={styles.title} accessibilityRole="header">{t('encryption.publish_title', 'Publish your key')}</Text>
            {record && <Text style={styles.keyName}>{keyLabel(record)}</Text>}
            <Text style={styles.body}>
              {t('encryption.publish_explain', 'Publishing puts your public key in your address\'s key directory (WKD), so other people\'s mail apps find it and can encrypt mail to you. It is emailed from your address to your domain\'s key service. Only the part of the key for that address is published, and your private key never leaves this device.')}
            </Text>
            {targets === null && <ActivityIndicator color={c.primary} style={{ marginTop: spacing.md }} />}
            {targets?.length === 0 && (
              <Text style={styles.body}>
                {error ?? t('encryption.publish_none', 'None of this key\'s addresses can be published from here. A key can be published for an address you send from, on a domain whose key directory takes submissions.')}
              </Text>
            )}
            {!!targets?.length && (
              <View style={styles.summaryRow}>
                <Text style={[styles.status, styles.summary]} accessibilityLiveRegion="polite">{publishSummary(rowStates, t)}</Text>
                <Button size="sm" variant="outline" onPress={() => setOpen(!shown)}>
                  {shown ? t('encryption.rootiest_cert.hide_addresses', 'Hide addresses') : t('encryption.rootiest_cert.show_addresses', 'Show addresses')}
                </Button>
              </View>
            )}
            {shown && targets?.map((target) => {
              const state = states[target.email];
              const status = statusText(state);
              const busy = state === 'checking' || state === 'sending';
              return (
                <View key={target.email} style={styles.row}>
                  <Text style={styles.address}>{target.email}</Text>
                  <Text style={[styles.status, { color: status.color }]}>{status.text}</Text>
                  <View style={styles.actions}>
                    {state !== 'this' && state !== 'sent' && (
                      <Button size="sm" loading={state === 'sending'} disabled={busy} onPress={() => void send(target, false)}>
                        {state === 'other' ? t('encryption.publish_replace', 'Publish this key instead') : t('encryption.publish', 'Publish')}
                      </Button>
                    )}
                    {(state === 'this' || state === 'other') && (
                      <Button size="sm" variant="destructiveOutline" disabled={busy} onPress={() => confirmRemove(target)}>
                        {t('encryption.publish_remove', 'Remove')}
                      </Button>
                    )}
                  </View>
                </View>
              );
            })}
            <View style={styles.footer}>
              {!!targets?.length && record && (
                <Button size="sm" variant="outline" onPress={() => void check(record, targets)}>{t('encryption.publish_check', 'Check again')}</Button>
              )}
              <Button size="sm" variant="outline" onPress={onClose}>{t('common.close', 'Close')}</Button>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center', padding: spacing.lg },
    card: {
      width: '100%', maxWidth: 480, maxHeight: '90%', backgroundColor: c.background, borderRadius: radius.md,
      borderWidth: 1, borderColor: c.border, padding: spacing.lg, gap: spacing.sm,
    },
    title: { ...typography.h3, color: c.text },
    keyName: { ...typography.bodyMedium, color: c.text, marginTop: spacing.xs },
    body: { ...typography.caption, color: c.textMuted, marginTop: spacing.sm },
    row: { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, gap: spacing.xs },
    address: { ...typography.bodyMedium, color: c.text },
    status: { ...typography.caption },
    summaryRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
    summary: { flex: 1, minWidth: 140, color: c.text },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.lg },
  });
}
