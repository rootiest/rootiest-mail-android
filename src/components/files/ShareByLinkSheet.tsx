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
import { Copy, Eye, EyeOff, Link2, Share, X } from '../icons';

import { SessionSupersededError } from '../../api/jmap-client';
import {
  createShareLink,
  ShareLinksServerError,
  type ExpiryDays,
  type ShareLink,
} from '../../api/share-links-server';
import type { FileNode } from '../../api/types';
import { loginMovedFrom } from '../../lib/compose-login';
import { MODAL_ORIENTATIONS } from '../../lib/modal-orientations';
import {
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_DAY_OPTIONS,
  expiryOptionLabel,
  formatShareBytes,
  formatShareExpiryDate,
  parseShareMaxDownloads,
  shareErrorMessage,
  validateOptionalSharePassword,
  validateShareFiles,
} from '../../lib/share-links';
import { useSheetBottomInset } from '../../lib/sheet-bottom-inset';
import { useSheetInsets } from '../../lib/use-layout';
import { useAuthStore } from '../../stores/auth-store';
import { useLocaleStore } from '../../stores/locale-store';
import { useColors } from '../../theme/colors';
import { componentSizes, radius, spacing, typography, type ThemePalette } from '../../theme/tokens';
import Button from '../Button';

export interface ShareByLinkFileItem {
  id: string;
  name: string;
  size?: number;
  nodeType?: FileNode['nodeType'];
  blobId?: string | null;
  isShared?: boolean;
  trash?: unknown;
}

interface ShareByLinkSheetProps {
  files: ReadonlyArray<ShareByLinkFileItem> | null;
  onClose: () => void;
  onCreated?: (share: ShareLink) => void;
}

export default function ShareByLinkSheet({ files, onClose, onCreated }: ShareByLinkSheetProps) {
  const sheetInsets = useSheetInsets();
  const bottomInset = useSheetBottomInset(!!files);
  const c = useColors();
  const styles = useMemo(() => makeStyles(c), [c]);
  const t = useLocaleStore((s) => s.t);
  const locale = useLocaleStore((s) => s.locale);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);

  const [expiresDays, setExpiresDays] = useState<ExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [maxDownloads, setMaxDownloads] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [maxDownloadsError, setMaxDownloadsError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [createdShare, setCreatedShare] = useState<ShareLink | null>(null);
  const [hadPassword, setHadPassword] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed' | null>(null);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    submittingRef.current = false;
  }, []);

  const resetForm = useCallback(() => {
    cancelInFlight();
    setExpiresDays(DEFAULT_EXPIRY_DAYS);
    setPassword('');
    setShowPassword(false);
    setMaxDownloads('');
    setPasswordError(null);
    setMaxDownloadsError(null);
    setSubmitError(null);
    setSubmitting(false);
    setCreatedShare(null);
    setHadPassword(false);
    setCopyStatus(null);
  }, [cancelInFlight]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelInFlight();
    };
  }, [cancelInFlight]);

  useEffect(() => {
    resetForm();
  }, [files, activeAccountId, resetForm]);

  const handleClose = useCallback(() => {
    resetForm();
    onClose();
  }, [resetForm, onClose]);

  const totalSize = useMemo(
    () => (files ? files.reduce((sum, f) => sum + (f.size ?? 0), 0) : 0),
    [files],
  );

  const handleSubmit = useCallback(async () => {
    if (!files || submittingRef.current) return;

    const filesProblem = validateShareFiles(files, t);
    const pwProblem = validateOptionalSharePassword(password, t);
    const dlParsed = parseShareMaxDownloads(maxDownloads, t);

    setPasswordError(pwProblem);
    setMaxDownloadsError(dlParsed.valid ? null : dlParsed.error);
    setSubmitError(filesProblem);
    if (filesProblem || pwProblem || !dlParsed.valid) return;

    const owner = useAuthStore.getState().activeAccountId;
    if (loginMovedFrom(owner)) return;

    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);

    const usedPassword = password.length > 0;
    const passwordToSend = usedPassword ? password : undefined;
    const maxDlToSend = dlParsed.value;
    const fileIds = files.map((f) => f.id);

    try {
      const share = await createShareLink(
        {
          fileIds,
          expiresDays,
          password: passwordToSend,
          maxDownloads: maxDlToSend,
        },
        { signal: controller.signal },
      );
      if (!mountedRef.current || requestSeqRef.current !== seq || loginMovedFrom(owner)) return;
      setCreatedShare(share);
      setHadPassword(usedPassword);
      setPassword('');
      setShowPassword(false);
      onCreated?.(share);
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current !== seq || loginMovedFrom(owner)) return;
      if (err instanceof SessionSupersededError) return;
      if (err instanceof ShareLinksServerError && err.code === 'aborted') return;
      setSubmitError(shareErrorMessage(err, t));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current && requestSeqRef.current === seq) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }, [files, password, maxDownloads, expiresDays, onCreated, t]);

  const handleCopy = useCallback(async () => {
    if (!createdShare) return;
    try {
      await Clipboard.setStringAsync(createdShare.url);
      if (mountedRef.current) setCopyStatus('copied');
    } catch {
      if (mountedRef.current) setCopyStatus('failed');
    }
  }, [createdShare]);

  const handleSystemShare = useCallback(async () => {
    if (!createdShare) return;
    try {
      await SystemShare.share({ message: createdShare.url });
    } catch {
      // User dismissed or system share unavailable; keep the link on screen.
    }
  }, [createdShare]);

  if (!files) return null;

  return (
    <Modal
      supportedOrientations={MODAL_ORIENTATIONS}
      visible
      transparent
      animationType="slide"
      onRequestClose={handleClose}
    >
      <TouchableWithoutFeedback accessible={false} onPress={handleClose}>
        <View style={[styles.backdrop, { paddingLeft: sheetInsets.left, paddingRight: sheetInsets.right }]}>
          <TouchableWithoutFeedback accessible={false}>
            <View style={[styles.sheet, { paddingBottom: spacing.xxl + bottomInset }]}>
              <View style={styles.headerRow}>
                <View style={styles.titleRow}>
                  <Link2 size={18} color={c.textMuted} />
                  <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
                    {t('files.share_links.title', 'Share by link')}
                  </Text>
                </View>
                <Pressable
                  onPress={handleClose}
                  hitSlop={10}
                  style={styles.closeBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.close', 'Close')}
                >
                  <X size={18} color={c.textSecondary} />
                </Pressable>
              </View>

              <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
                {createdShare ? (
                  <View style={styles.section}>
                    <Text style={styles.createdHeading} accessibilityRole="header">
                      {t('files.share_links.created_heading', 'Your link is ready')}
                    </Text>

                    <View style={styles.urlBox}>
                      <Text
                        selectable
                        style={styles.urlText}
                        accessibilityLabel={t('files.share_links.link_label', 'Share link')}
                      >
                        {createdShare.url}
                      </Text>
                    </View>

                    <View style={styles.createdActions}>
                      <Button
                        variant="default"
                        size="md"
                        icon={<Copy size={16} color={c.primaryForeground} />}
                        onPress={() => void handleCopy()}
                        style={styles.actionFlex}
                      >
                        {t('files.share_links.copy_button', 'Copy link')}
                      </Button>
                      <Button
                        variant="outline"
                        size="md"
                        icon={<Share size={16} color={c.text} />}
                        onPress={() => void handleSystemShare()}
                        style={styles.actionFlex}
                      >
                        {t('files.share_links.share_button', 'Share')}
                      </Button>
                    </View>

                    {copyStatus ? (
                      <Text style={styles.statusText} accessibilityLiveRegion="polite">
                        {copyStatus === 'copied'
                          ? t('files.share_links.copied_status', 'Link copied.')
                          : t(
                              'files.share_links.copy_fallback_status',
                              'Could not copy. Select and copy the link above.',
                            )}
                      </Text>
                    ) : null}

                    <Text style={styles.metaText}>
                      {t('files.share_links.expires_on', 'Expires on {date}', {
                        date: formatShareExpiryDate(createdShare.expires, locale),
                      })}
                    </Text>

                    {hadPassword ? (
                      <Text style={styles.passwordNote}>
                        {t('files.share_links.password_note', 'Send the password separately.')}
                      </Text>
                    ) : null}
                  </View>
                ) : (
                  <>
                    <View style={styles.summaryRow}>
                      <Text style={styles.summaryCount}>
                        {t(
                          'files.share_links.selected_files',
                          '{count, plural, one {1 file selected} other {# files selected}}',
                          { count: files.length },
                        )}
                      </Text>
                      <Text style={styles.summarySize}>
                        {t('files.share_links.total_size', '{size} total', {
                          size: formatShareBytes(totalSize),
                        })}
                      </Text>
                    </View>

                    <View style={styles.fileList}>
                      {files.map((file) => (
                        <View key={file.id} style={styles.fileRow}>
                          <Text style={styles.fileName} numberOfLines={1}>
                            {file.name}
                          </Text>
                          <Text style={styles.fileSize}>
                            {formatShareBytes(file.size ?? 0)}
                          </Text>
                        </View>
                      ))}
                    </View>

                    <View style={styles.section}>
                      <Text style={styles.fieldLabel}>
                        {t('files.share_links.expires_label', 'Link expires after')}
                      </Text>
                      <View
                        style={styles.chipsRow}
                        accessibilityRole="radiogroup"
                        accessibilityLabel={t('files.share_links.expires_label', 'Link expires after')}
                      >
                        {EXPIRY_DAY_OPTIONS.map((days) => {
                          const selected = expiresDays === days;
                          const label = expiryOptionLabel(days, t);
                          return (
                            <Pressable
                              key={days}
                              onPress={() => setExpiresDays(days)}
                              disabled={submitting}
                              hitSlop={{ top: 6, bottom: 6 }}
                              accessibilityRole="radio"
                              accessibilityLabel={label}
                              accessibilityState={{ selected, checked: selected, disabled: submitting }}
                              style={[styles.chip, selected && styles.chipActive]}
                            >
                              <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                                {label}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>

                    <View style={styles.section}>
                      <Text style={styles.fieldLabel}>
                        {t('files.share_links.password_label', 'Password (optional)')}
                      </Text>
                      <View style={[styles.inputRow, passwordError && styles.inputRowError]}>
                        <TextInput
                          value={password}
                          onChangeText={(value) => {
                            setPassword(value);
                            if (passwordError) setPasswordError(null);
                          }}
                          editable={!submitting}
                          secureTextEntry={!showPassword}
                          autoCapitalize="none"
                          autoCorrect={false}
                          placeholder={t('files.share_links.password_hint', '4 to 200 characters')}
                          placeholderTextColor={c.mutedForeground}
                          accessibilityLabel={t('files.share_links.password_label', 'Password (optional)')}
                          style={styles.inputField}
                        />
                        <Pressable
                          onPress={() => setShowPassword((v) => !v)}
                          disabled={submitting}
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
                      {passwordError ? (
                        <Text style={styles.errorText} accessibilityLiveRegion="polite">
                          {passwordError}
                        </Text>
                      ) : null}
                    </View>

                    <View style={styles.section}>
                      <Text style={styles.fieldLabel}>
                        {t('files.share_links.max_downloads_label', 'Download limit (optional)')}
                      </Text>
                      <View style={[styles.inputRow, maxDownloadsError && styles.inputRowError]}>
                        <TextInput
                          value={maxDownloads}
                          onChangeText={(value) => {
                            setMaxDownloads(value);
                            if (maxDownloadsError) setMaxDownloadsError(null);
                          }}
                          editable={!submitting}
                          keyboardType="number-pad"
                          placeholder={t(
                            'files.share_links.max_downloads_hint',
                            'Leave blank for unlimited (1 to 10,000)',
                          )}
                          placeholderTextColor={c.mutedForeground}
                          accessibilityLabel={t(
                            'files.share_links.max_downloads_label',
                            'Download limit (optional)',
                          )}
                          style={styles.inputField}
                        />
                      </View>
                      {maxDownloadsError ? (
                        <Text style={styles.errorText} accessibilityLiveRegion="polite">
                          {maxDownloadsError}
                        </Text>
                      ) : null}
                    </View>

                    {submitError ? (
                      <View style={styles.errorBox} accessibilityLiveRegion="polite">
                        <Text style={styles.errorText}>{submitError}</Text>
                      </View>
                    ) : null}
                  </>
                )}
              </ScrollView>

              <View style={styles.footer}>
                {createdShare ? (
                  <Button variant="default" size="lg" onPress={handleClose} style={styles.actionFlex}>
                    {t('files.share_links.done_button', 'Done')}
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" size="lg" onPress={handleClose} style={styles.cancelBtn}>
                      {t('files.share_links.cancel_button', 'Cancel')}
                    </Button>
                    <Pressable
                      onPress={() => void handleSubmit()}
                      disabled={submitting}
                      accessibilityRole="button"
                      accessibilityLabel={
                        submitting
                          ? t('files.share_links.creating_button', 'Creating link...')
                          : t('files.share_links.create_button', 'Create link')
                      }
                      accessibilityState={{ disabled: submitting, busy: submitting }}
                      style={({ pressed }) => [
                        styles.createBtn,
                        submitting && styles.createBtnDisabled,
                        pressed && !submitting && styles.createBtnPressed,
                      ]}
                    >
                      {submitting ? (
                        <>
                          <ActivityIndicator size="small" color={c.primaryForeground} />
                          <Text style={styles.createBtnText} numberOfLines={1}>
                            {t('files.share_links.creating_button', 'Creating link...')}
                          </Text>
                        </>
                      ) : (
                        <Text style={styles.createBtnText} numberOfLines={1}>
                          {t('files.share_links.create_button', 'Create link')}
                        </Text>
                      )}
                    </Pressable>
                  </>
                )}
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
      paddingHorizontal: spacing.md,
      maxHeight: '85%',
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      paddingHorizontal: spacing.sm,
    },
    titleRow: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minWidth: 0,
    },
    title: {
      ...typography.h3,
      color: c.text,
      flexShrink: 1,
    },
    closeBtn: {
      minWidth: componentSizes.buttonSm,
      minHeight: componentSizes.buttonSm,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
    },
    scroll: {
      marginTop: spacing.sm,
    },
    summaryRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      marginTop: spacing.xs,
    },
    summaryCount: {
      ...typography.bodyMedium,
      color: c.text,
    },
    summarySize: {
      ...typography.caption,
      color: c.textMuted,
    },
    fileList: {
      marginTop: spacing.sm,
      marginHorizontal: spacing.sm,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      backgroundColor: c.surface,
      overflow: 'hidden',
    },
    fileRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.md,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    fileName: {
      ...typography.body,
      color: c.text,
      flex: 1,
      minWidth: 0,
    },
    fileSize: {
      ...typography.caption,
      color: c.textMuted,
    },
    section: {
      marginTop: spacing.md,
      paddingHorizontal: spacing.sm,
      gap: spacing.xs,
    },
    fieldLabel: {
      ...typography.bodyMedium,
      color: c.text,
    },
    chipsRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.xs,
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
    errorBox: {
      marginTop: spacing.md,
      marginHorizontal: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.error,
      backgroundColor: c.errorBg,
    },
    errorText: {
      ...typography.caption,
      color: c.error,
    },
    createdHeading: {
      ...typography.h3,
      color: c.text,
    },
    urlBox: {
      marginTop: spacing.xs,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    urlText: {
      ...typography.body,
      color: c.text,
    },
    createdActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    actionFlex: {
      flex: 1,
      minWidth: 120,
    },
    statusText: {
      ...typography.caption,
      color: c.primary,
      marginTop: spacing.xs,
    },
    metaText: {
      ...typography.caption,
      color: c.textMuted,
      marginTop: spacing.xs,
    },
    passwordNote: {
      ...typography.bodyMedium,
      color: c.text,
      marginTop: spacing.xs,
    },
    footer: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.lg,
      paddingHorizontal: spacing.sm,
    },
    cancelBtn: {
      flexShrink: 0,
    },
    createBtn: {
      flex: 1,
      minWidth: 140,
      minHeight: componentSizes.buttonLg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.lg,
      borderRadius: radius.sm,
      backgroundColor: c.primary,
    },
    createBtnDisabled: {
      opacity: 0.7,
    },
    createBtnPressed: {
      opacity: 0.9,
    },
    createBtnText: {
      ...typography.bodyMedium,
      color: c.primaryForeground,
    },
  });
}
