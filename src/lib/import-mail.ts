// Importing mail files (.eml, or a .zip of them) into a folder, from the
// folder's menu in the sidebar (components/SidebarDrawer) and the mail list's
// More menu.

import { Alert } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { useEmailStore } from '../stores/email-store';
import { useLocaleStore } from '../stores/locale-store';

let importing = false;

/**
 * Lets the user pick mail files, imports them into the folder and says how
 * it went. `setBusy` is on while it imports.
 */
export async function importMailInto(mailboxId: string, setBusy: (busy: boolean) => void): Promise<void> {
  if (importing) return;
  let result: DocumentPicker.DocumentPickerResult;
  try {
    result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
      type: [
        'message/rfc822',
        'application/zip',
        'application/x-zip-compressed',
        'application/octet-stream',
      ],
    });
  } catch {
    return; // picker dismissed / unavailable
  }
  if (result.canceled || result.assets.length === 0) return;
  const { t } = useLocaleStore.getState();
  importing = true;
  setBusy(true);
  try {
    const files = result.assets.map((a) => ({ uri: a.uri, name: a.name, mimeType: a.mimeType }));
    const { imported, failed } = await useEmailStore.getState().importEmails(files, mailboxId);
    Alert.alert(
      t('email_list.import.title', 'Import'),
      failed > 0
        ? t('email_list.import.partial', '{imported} imported, {failed} failed.', { imported, failed })
        : imported === 0
          ? t('email_list.import.none', 'No messages were imported.')
          : t('email_list.import.success', '{count, plural, one {# message imported.} other {# messages imported.}}', { count: imported }),
    );
  } catch (err) {
    Alert.alert(
      t('email_list.import.title', 'Import'),
      err instanceof Error ? err.message : t('email_list.import.none', 'No messages were imported.'),
    );
  } finally {
    importing = false;
    setBusy(false);
  }
}
