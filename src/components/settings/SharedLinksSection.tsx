import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  Share as SystemShare,
  StyleSheet,
  Text,
  TextInput,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Clock, Copy, Eye, EyeOff, Lock, Share, Trash2, X } from '../icons';

import { SessionSupersededError } from '../../api/jmap-client';
import {
  listShareLinks,
  revokeShareLink,
  ShareLinksServerError,
  updateShareLink,
  type ExpiryDays,
  type ShareLink,
  type ShareLinkUsage,
} from '../../api/share-links-server';
import { loginMovedFrom } from '../../lib/compose-login';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import {
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_DAY_OPTIONS,
  expiryOptionLabel,
  formatShareBytes,
  formatShareExpiryDate,
  shareDisplayTitle,
  shareErrorMessage,
  validateRequiredSharePassword,
} from '../../lib/share-links';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { useSheetInsets } from '../../lib/use-layout';
import { useAuthStore } from '../../stores/auth-store';
import { useLocaleStore } from '../../stores/locale-store';
import { toast } from '../../stores/toast-store';
import { useColors } from '../../theme/colors';
import { componentSizes, radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import Badge from '../Badge';
import Button from '../Button';
import Dialog from '../Dialog';
import { SettingsSection } from './settings-section';

type LoadState = 'loading' | 'ready' | 'error';

export function SharedLinksSection() {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const locale = useLocaleStore((s) => s.locale);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  // Only whether there is one: a refreshed session is no reason to read the list again.
  const signedIn = useAuthStore((s) => s.session != null);

  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [shares, setShares] = useState<ShareLink[]>([]);
  const [usage, setUsage] = useState<ShareLinkUsage | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [extendTarget, setExtendTarget] = useState<ShareLink | null>(null);
  const [extendDays, setExtendDays] = useState<ExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const [savingExtend, setSavingExtend] = useState(false);

  const [passwordTarget, setPasswordTarget] = useState<ShareLink | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState<'save' | 'remove' | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<ShareLink | null>(null);
  const [revoking, setRevoking] = useState(false);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  // Changes are numbered apart from reads: a refresh during a change must not leave its buttons busy.
  const changeSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mutationAbortRef = useRef<AbortController | null>(null);

  const cancelAll = useCallback(() => {
    loadSeqRef.current += 1;
    changeSeqRef.current += 1;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    mutationAbortRef.current?.abort();
    mutationAbortRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelAll();
    };
  }, [cancelAll]);

  const load = useCallback(async (quiet = false) => {
    const owner = useAuthStore.getState().activeAccountId;
    if (!owner) return;

    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;

    if (!quiet) {
      setLoadState('loading');
      setLoadError(null);
    }

    try {
      const res = await listShareLinks({ signal: controller.signal });
      if (!mountedRef.current || loadSeqRef.current !== seq || loginMovedFrom(owner)) return;
      setShares(res.shares);
      setUsage(res.usage);
      setLoadError(null);
      setLoadState('ready');
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      if (!quiet) {
        setLoadError(shareErrorMessage(err, t));
        setLoadState('error');
      }
    } finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
    }
  }, [t]);

  useEffect(() => {
    cancelAll();
    setShares([]);
    setUsage(null);
    setLoadError(null);
    setActionError(null);
    setExtendTarget(null);
    setSavingExtend(false);
    setPasswordTarget(null);
    setNewPassword('');
    setShowNewPassword(false);
    setPasswordError(null);
    setPasswordBusy(null);
    setRevokeTarget(null);
    setRevoking(false);
    void load();
  }, [activeAccountId, signedIn, cancelAll, load]);

  const replaceShare = useCallback((updated: ShareLink) => {
    setShares((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  }, []);

  const handleCopy = useCallback(async (share: ShareLink) => {
    try {
      await Clipboard.setStringAsync(share.url);
      toast.success(t('files.share_links.copied_status', 'Link copied.'));
    } catch {
      toast.error(
        t('files.share_links.copy_failed', 'Could not copy link'),
        t('files.share_links.copy_fallback_status', 'Could not copy. Select and copy the link above.'),
      );
    }
  }, [t]);

  const handleSystemShare = useCallback(async (share: ShareLink) => {
    try {
      await SystemShare.share({ message: share.url });
    } catch {
      // Dismissed or unavailable; nothing to report.
    }
  }, []);

  const openExtend = useCallback((share: ShareLink) => {
    setActionError(null);
    setExtendDays(DEFAULT_EXPIRY_DAYS);
    setExtendTarget(share);
  }, []);

  const closeExtend = useCallback(() => {
    if (savingExtend) return;
    setExtendTarget(null);
  }, [savingExtend]);

  const saveExtend = useCallback(async () => {
    if (!extendTarget || savingExtend) return;
    const owner = useAuthStore.getState().activeAccountId;
    if (loginMovedFrom(owner)) return;

    const seq = changeSeqRef.current;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setSavingExtend(true);
    setActionError(null);

    try {
      const updated = await updateShareLink(
        { id: extendTarget.id, expiresDays: extendDays },
        { signal: controller.signal },
      );
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      replaceShare(updated);
      setExtendTarget(null);
      toast.success(t('files.share_links.updated_expiry', 'Expiry updated.'));
    } catch (err) {
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      setActionError(shareErrorMessage(err, t));
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = null;
      if (mountedRef.current && changeSeqRef.current === seq) setSavingExtend(false);
    }
  }, [extendTarget, savingExtend, extendDays, replaceShare, t]);

  const openPasswordModal = useCallback((share: ShareLink) => {
    setActionError(null);
    setNewPassword('');
    setShowNewPassword(false);
    setPasswordError(null);
    setPasswordTarget(share);
  }, []);

  const closePasswordModal = useCallback(() => {
    if (passwordBusy) return;
    setNewPassword('');
    setShowNewPassword(false);
    setPasswordError(null);
    setPasswordTarget(null);
  }, [passwordBusy]);

  const savePassword = useCallback(async () => {
    if (!passwordTarget || passwordBusy) return;
    const problem = validateRequiredSharePassword(newPassword, t);
    setPasswordError(problem);
    if (problem) return;

    const owner = useAuthStore.getState().activeAccountId;
    if (loginMovedFrom(owner)) return;

    const seq = changeSeqRef.current;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setPasswordBusy('save');
    setActionError(null);

    try {
      const updated = await updateShareLink(
        { id: passwordTarget.id, password: newPassword },
        { signal: controller.signal },
      );
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      replaceShare(updated);
      setNewPassword('');
      setShowNewPassword(false);
      setPasswordTarget(null);
      toast.success(t('files.share_links.updated_password_set', 'Password saved.'));
    } catch (err) {
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      setPasswordError(shareErrorMessage(err, t));
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = null;
      if (mountedRef.current && changeSeqRef.current === seq) setPasswordBusy(null);
    }
  }, [passwordTarget, passwordBusy, newPassword, replaceShare, t]);

  const removePassword = useCallback(async () => {
    if (!passwordTarget || passwordBusy) return;
    const owner = useAuthStore.getState().activeAccountId;
    if (loginMovedFrom(owner)) return;

    const seq = changeSeqRef.current;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setPasswordBusy('remove');
    setActionError(null);

    try {
      const updated = await updateShareLink(
        { id: passwordTarget.id, password: null },
        { signal: controller.signal },
      );
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      replaceShare(updated);
      setNewPassword('');
      setShowNewPassword(false);
      setPasswordTarget(null);
      toast.success(t('files.share_links.updated_password_removed', 'Password removed.'));
    } catch (err) {
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      setPasswordError(shareErrorMessage(err, t));
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = null;
      if (mountedRef.current && changeSeqRef.current === seq) setPasswordBusy(null);
    }
  }, [passwordTarget, passwordBusy, replaceShare, t]);

  const confirmRevoke = useCallback(async () => {
    if (!revokeTarget || revoking) return;
    const owner = useAuthStore.getState().activeAccountId;
    if (loginMovedFrom(owner)) return;

    const seq = changeSeqRef.current;
    const targetId = revokeTarget.id;
    mutationAbortRef.current?.abort();
    const controller = new AbortController();
    mutationAbortRef.current = controller;
    setRevoking(true);
    setActionError(null);

    try {
      await revokeShareLink(targetId, { signal: controller.signal });
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      setShares((prev) => prev.filter((s) => s.id !== targetId));
      setRevokeTarget(null);
      toast.success(t('files.share_links.revoked', 'Stopped sharing link.'));
      void load(true);
    } catch (err) {
      if (!mountedRef.current || changeSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      setRevokeTarget(null);
      setActionError(shareErrorMessage(err, t));
    } finally {
      if (mutationAbortRef.current === controller) mutationAbortRef.current = null;
      if (mountedRef.current && changeSeqRef.current === seq) setRevoking(false);
    }
  }, [revokeTarget, revoking, load, t]);

  const usagePct = usage && usage.limit > 0
    ? Math.min(100, Math.round((usage.used / usage.limit) * 100))
    : 0;

  return (
    <SettingsSection title={t('files.share_links.settings_heading', 'Shared links')}>
      <View style={styles.container}>
        {usage ? (
          <View style={styles.usageCard}>
            <View style={styles.usageRow}>
              <Text style={styles.usageText}>
                {t('files.share_links.settings_usage', '{used} of {limit} used', {
                  used: formatShareBytes(usage.used),
                  limit: formatShareBytes(usage.limit),
                })}
              </Text>
              <Button
                size="sm"
                variant="outline"
                disabled={loadState === 'loading'}
                onPress={() => void load()}
              >
                {t('files.share_links.refresh', 'Refresh')}
              </Button>
            </View>
            <View
              style={styles.progressTrack}
              accessibilityRole="progressbar"
              accessibilityLabel={t('files.share_links.settings_usage_label', 'Shared link storage usage')}
              accessibilityValue={{ min: 0, max: usage.limit, now: usage.used }}
            >
              <View style={[styles.progressFill, { width: `${usagePct}%` }]} />
            </View>
          </View>
        ) : null}

        {actionError ? (
          <View style={styles.errorBox} accessibilityLiveRegion="polite">
            <Text style={styles.errorText}>{actionError}</Text>
          </View>
        ) : null}

        {loadState === 'loading' ? (
          <View style={styles.stateBox}>
            <ActivityIndicator size="small" color={c.primary} />
            <Text style={styles.mutedText}>
              {t('files.share_links.settings_loading', 'Loading shared links...')}
            </Text>
          </View>
        ) : loadState === 'error' ? (
          <View style={styles.stateBox}>
            <Text style={styles.errorText} accessibilityLiveRegion="polite">
              {loadError ?? t('files.share_links.error_unknown', "That didn't work. Please try again in a moment.")}
            </Text>
            <Button size="sm" variant="outline" onPress={() => void load()}>
              {t('files.share_links.try_again', 'Try again')}
            </Button>
          </View>
        ) : shares.length === 0 ? (
          <Text style={styles.mutedText}>
            {t(
              'files.share_links.settings_empty',
              'You have not shared any files yet. Select files in Files and choose Share by link.',
            )}
          </Text>
        ) : (
          <View style={styles.list}>
            {shares.map((share) => {
              const title = shareDisplayTitle(share);
              const downloadsText = share.maxDownloads === null
                ? t(
                    'files.share_links.downloads_unlimited',
                    '{count, plural, one {1 download} other {# downloads}}',
                    { count: share.downloads },
                  )
                : t('files.share_links.downloads_limited', '{count} of {max} downloads', {
                    count: share.downloads,
                    max: share.maxDownloads,
                  });
              return (
                <View key={share.id} style={styles.card}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.cardTitle} numberOfLines={2}>
                      {title}
                    </Text>
                    {share.hasPassword ? (
                      <Badge variant="muted">
                        {t('files.share_links.password_badge', 'Password protected')}
                      </Badge>
                    ) : null}
                  </View>

                  <Text style={styles.metaText}>
                    {[
                      formatShareBytes(share.size),
                      downloadsText,
                      t('files.share_links.settings_expires', 'Expires {date}', {
                        date: formatShareExpiryDate(share.expires, locale),
                      }),
                    ].join(' · ')}
                  </Text>

                  <View style={styles.actionsWrap}>
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Copy size={14} color={c.text} />}
                      onPress={() => void handleCopy(share)}
                      accessibilityLabel={t('files.share_links.copy_link_for', 'Copy link for {name}', {
                        name: title,
                      })}
                    >
                      {t('files.share_links.copy_link', 'Copy link')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Share size={14} color={c.text} />}
                      onPress={() => void handleSystemShare(share)}
                      accessibilityLabel={t('files.share_links.share_for', 'Share {name}', { name: title })}
                    >
                      {t('files.share_links.share_button', 'Share')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Clock size={14} color={c.text} />}
                      onPress={() => openExtend(share)}
                      accessibilityLabel={t('files.share_links.extend_for', 'Extend {name}', { name: title })}
                    >
                      {t('files.share_links.extend', 'Extend')}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      icon={<Lock size={14} color={c.text} />}
                      onPress={() => openPasswordModal(share)}
                      accessibilityLabel={
                        share.hasPassword
                          ? t('files.share_links.manage_password_for', 'Change or remove password for {name}', {
                              name: title,
                            })
                          : t('files.share_links.set_password_for', 'Set password for {name}', { name: title })
                      }
                    >
                      {share.hasPassword
                        ? t('files.share_links.manage_password', 'Change or remove password')
                        : t('files.share_links.set_password', 'Set password')}
                    </Button>
                    <Button
                      size="sm"
                      variant="destructiveOutline"
                      icon={<Trash2 size={14} color={c.error} />}
                      onPress={() => setRevokeTarget(share)}
                      accessibilityLabel={t('files.share_links.stop_sharing_for', 'Stop sharing {name}', {
                        name: title,
                      })}
                    >
                      {t('files.share_links.stop_sharing', 'Stop sharing')}
                    </Button>
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </View>

      <ExtendExpiryModal
        target={extendTarget}
        days={extendDays}
        saving={savingExtend}
        error={actionError}
        onSelectDays={setExtendDays}
        onSave={() => void saveExtend()}
        onClose={closeExtend}
      />

      <ManagePasswordModal
        target={passwordTarget}
        password={newPassword}
        showPassword={showNewPassword}
        error={passwordError}
        busy={passwordBusy}
        onChangePassword={(v) => {
          setNewPassword(v);
          if (passwordError) setPasswordError(null);
        }}
        onToggleShow={() => setShowNewPassword((v) => !v)}
        onSave={() => void savePassword()}
        onRemove={() => void removePassword()}
        onClose={closePasswordModal}
      />

      <Dialog
        visible={revokeTarget != null}
        variant="destructive"
        title={t('files.share_links.stop_confirm_title', 'Stop sharing this link?')}
        message={t(
          'files.share_links.stop_confirm_message',
          'Anyone with this link will no longer be able to download these files.',
        )}
        confirmText={t('files.share_links.stop_confirm_button', 'Yes, stop sharing')}
        cancelText={t('files.share_links.cancel', 'Cancel')}
        busyText={revoking ? t('files.share_links.stopping', 'Stopping...') : null}
        onConfirm={() => void confirmRevoke()}
        onCancel={() => {
          if (!revoking) setRevokeTarget(null);
        }}
      />
    </SettingsSection>
  );
}

interface ExtendExpiryModalProps {
  target: ShareLink | null;
  days: ExpiryDays;
  saving: boolean;
  error: string | null;
  onSelectDays: (days: ExpiryDays) => void;
  onSave: () => void;
  onClose: () => void;
}

function ExtendExpiryModal({
  target,
  days,
  saving,
  error,
  onSelectDays,
  onSave,
  onClose,
}: ExtendExpiryModalProps) {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const sheetInsets = useSheetInsets();
  const bottomInset = useSheetBottomInset(!!target);

  if (!target) return null;

  return (
    <Modal
      supportedOrientations={MODAL_ORIENTATIONS}
      visible
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <TouchableWithoutFeedback accessible={false} onPress={onClose}>
        <View style={[styles.backdrop, { paddingLeft: sheetInsets.left, paddingRight: sheetInsets.right }]}>
          <TouchableWithoutFeedback accessible={false}>
            <View style={[styles.sheet, { paddingBottom: spacing.xxl + bottomInset }]}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle} accessibilityRole="header">
                  {t('files.share_links.extend_heading', 'Extend link expiry')}
                </Text>
                <Pressable
                  onPress={onClose}
                  disabled={saving}
                  hitSlop={10}
                  style={styles.closeBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.close', 'Close')}
                >
                  <X size={18} color={c.textSecondary} />
                </Pressable>
              </View>

              <Text style={styles.sheetSubtitle} numberOfLines={2}>
                {shareDisplayTitle(target)}
              </Text>

              <Text style={styles.fieldLabel}>
                {t('files.share_links.extend_label', 'Extend from now by')}
              </Text>

              <View
                style={styles.chipsRow}
                accessibilityRole="radiogroup"
                accessibilityLabel={t('files.share_links.extend_label', 'Extend from now by')}
              >
                {EXPIRY_DAY_OPTIONS.map((option) => {
                  const selected = days === option;
                  const label = expiryOptionLabel(option, t);
                  return (
                    <Pressable
                      key={option}
                      onPress={() => onSelectDays(option)}
                      disabled={saving}
                      hitSlop={{ top: 6, bottom: 6 }}
                      accessibilityRole="radio"
                      accessibilityLabel={label}
                      accessibilityState={{ selected, checked: selected, disabled: saving }}
                      style={[styles.chip, selected && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              {error ? (
                <Text style={styles.errorText} accessibilityLiveRegion="polite">
                  {error}
                </Text>
              ) : null}

              <View style={styles.sheetFooter}>
                <Button variant="outline" size="lg" disabled={saving} onPress={onClose}>
                  {t('files.share_links.cancel', 'Cancel')}
                </Button>
                <Button variant="default" size="lg" disabled={saving} onPress={onSave} style={styles.flexBtn}>
                  {saving
                    ? t('files.share_links.saving', 'Saving...')
                    : t('files.share_links.save_expiry', 'Save expiry')}
                </Button>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
}

interface ManagePasswordModalProps {
  target: ShareLink | null;
  password: string;
  showPassword: boolean;
  error: string | null;
  busy: 'save' | 'remove' | null;
  onChangePassword: (v: string) => void;
  onToggleShow: () => void;
  onSave: () => void;
  onRemove: () => void;
  onClose: () => void;
}

function ManagePasswordModal({
  target,
  password,
  showPassword,
  error,
  busy,
  onChangePassword,
  onToggleShow,
  onSave,
  onRemove,
  onClose,
}: ManagePasswordModalProps) {
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const sheetInsets = useSheetInsets();
  const bottomInset = useSheetBottomInset(!!target);

  if (!target) return null;

  const isBusy = busy !== null;

  return (
    <Modal
      supportedOrientations={MODAL_ORIENTATIONS}
      visible
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <TouchableWithoutFeedback accessible={false} onPress={onClose}>
        <View style={[styles.backdrop, { paddingLeft: sheetInsets.left, paddingRight: sheetInsets.right }]}>
          <TouchableWithoutFeedback accessible={false}>
            <View style={[styles.sheet, { paddingBottom: spacing.xxl + bottomInset }]}>
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle} accessibilityRole="header">
                  {target.hasPassword
                    ? t('files.share_links.manage_password', 'Change or remove password')
                    : t('files.share_links.set_password', 'Set password')}
                </Text>
                <Pressable
                  onPress={onClose}
                  disabled={isBusy}
                  hitSlop={10}
                  style={styles.closeBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.close', 'Close')}
                >
                  <X size={18} color={c.textSecondary} />
                </Pressable>
              </View>

              <ScrollView keyboardShouldPersistTaps="handled" style={styles.sheetScroll}>
                <Text style={styles.sheetSubtitle} numberOfLines={2}>
                  {shareDisplayTitle(target)}
                </Text>

                <Text style={styles.fieldLabel}>
                  {t('files.share_links.password_field_label', 'New password')}
                </Text>
                <View style={[styles.inputRow, error && styles.inputRowError]}>
                  <TextInput
                    value={password}
                    onChangeText={onChangePassword}
                    editable={!isBusy}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={t('files.share_links.password_hint', '4 to 200 characters')}
                    placeholderTextColor={c.mutedForeground}
                    accessibilityLabel={t('files.share_links.password_field_label', 'New password')}
                    style={styles.inputField}
                  />
                  <Pressable
                    onPress={onToggleShow}
                    disabled={isBusy}
                    hitSlop={10}
                    style={styles.eyeBtn}
                    accessibilityRole="button"
                    accessibilityLabel={
                      showPassword
                        ? t('files.share_links.hide_password', 'Hide password')
                        : t('files.share_links.show_password', 'Show password')
                    }
                  >
                    {showPassword ? (
                      <EyeOff size={18} color={c.textMuted} />
                    ) : (
                      <Eye size={18} color={c.textMuted} />
                    )}
                  </Pressable>
                </View>

                {error ? (
                  <Text style={styles.errorText} accessibilityLiveRegion="polite">
                    {error}
                  </Text>
                ) : null}
              </ScrollView>

              <View style={styles.sheetFooter}>
                <Button variant="outline" size="lg" disabled={isBusy} onPress={onClose}>
                  {t('files.share_links.cancel', 'Cancel')}
                </Button>
                {target.hasPassword ? (
                  <Button
                    variant="destructiveOutline"
                    size="lg"
                    disabled={isBusy}
                    onPress={onRemove}
                  >
                    {busy === 'remove'
                      ? t('files.share_links.removing_password', 'Removing...')
                      : t('files.share_links.remove_password', 'Remove password')}
                  </Button>
                ) : null}
                <Button variant="default" size="lg" disabled={isBusy} onPress={onSave} style={styles.flexBtn}>
                  {busy === 'save'
                    ? t('files.share_links.saving', 'Saving...')
                    : t('files.share_links.save_password', 'Save password')}
                </Button>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
}

function makeStyles(c: ThemePalette) {
  return StyleSheet.create({
    container: {
      gap: spacing.md,
      marginTop: spacing.xs,
    },
    usageCard: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    usageRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    usageText: {
      ...typography.bodyMedium,
      color: c.text,
      flexShrink: 1,
    },
    progressTrack: {
      height: 6,
      borderRadius: radius.full,
      backgroundColor: c.muted,
      overflow: 'hidden',
    },
    progressFill: {
      height: 6,
      backgroundColor: c.primary,
    },
    stateBox: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
    },
    mutedText: {
      ...typography.body,
      color: c.mutedForeground,
    },
    errorBox: {
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.error,
      backgroundColor: c.errorBg,
    },
    errorText: {
      ...typography.caption,
      color: c.error,
      flexShrink: 1,
    },
    list: {
      gap: spacing.sm,
    },
    card: {
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    cardHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
    },
    cardTitle: {
      ...typography.bodyMedium,
      color: c.text,
      flexShrink: 1,
    },
    metaText: {
      ...typography.caption,
      color: c.mutedForeground,
    },
    actionsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.5)',
      justifyContent: 'flex-end',
    },
    sheet: {
      backgroundColor: c.background,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.xxl,
      paddingHorizontal: spacing.lg,
      gap: spacing.md,
      maxHeight: '80%',
    },
    sheetScroll: {
      maxHeight: 280,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    sheetTitle: {
      ...typography.h3,
      color: c.text,
      flexShrink: 1,
    },
    sheetSubtitle: {
      ...typography.caption,
      color: c.mutedForeground,
    },
    closeBtn: {
      minWidth: componentSizes.buttonSm,
      minHeight: componentSizes.buttonSm,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
    },
    fieldLabel: {
      ...typography.bodyMedium,
      color: c.text,
      marginTop: spacing.xs,
    },
    chipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
    },
    chip: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    chipActive: {
      backgroundColor: c.primaryBg,
      borderColor: c.primary,
    },
    chipText: {
      ...typography.caption,
      color: c.textMuted,
    },
    chipTextActive: {
      color: c.primary,
      fontWeight: '600' as const,
    },
    inputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: componentSizes.inputHeight,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
      paddingHorizontal: spacing.md,
      gap: spacing.xs,
      marginTop: spacing.xs,
    },
    inputRowError: {
      borderColor: c.error,
    },
    inputField: {
      flex: 1,
      ...typography.body,
      color: c.text,
      paddingVertical: spacing.xs,
    },
    eyeBtn: {
      minWidth: 32,
      minHeight: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sheetFooter: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    flexBtn: {
      flex: 1,
      minWidth: 120,
    },
  });
}
