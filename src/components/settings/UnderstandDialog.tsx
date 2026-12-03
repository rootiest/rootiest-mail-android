import React from 'react';
import Dialog from '../Dialog';
import { useLocaleStore } from '../../stores/locale-store';
import { typedMatches } from '../../lib/typed-confirmation';

/**
 * Asks the member to type "I understand" before going without a server copy
 * of their key backup (rootiest/rootiest-wks#7): a lost key with no backup
 * is gone, and so is the mail encrypted to it.
 */
export function UnderstandDialog({ visible, title, confirmText, onConfirm, onCancel }: {
  visible: boolean;
  title: string;
  confirmText: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useLocaleStore((s) => s.t);
  const [typed, setTyped] = React.useState('');
  React.useEffect(() => { if (visible) setTyped(''); }, [visible]);
  const words = t('encryption.backup_understand_words', 'I understand');
  const matches = typedMatches(typed, words);
  return (
    <Dialog
      visible={visible}
      variant="destructive"
      title={title}
      message={[
        t('encryption.backup_server_off_warning', 'Lost keys without backups cannot be recovered. Encrypted mail will be unreadable if the key is lost.'),
        t('encryption.backup_understand_prompt', 'Type "{words}" to go on.', { words }),
      ].join('\n\n')}
      confirmText={confirmText}
      confirmDisabled={!matches}
      input={{ value: typed, onChangeText: setTyped, placeholder: words, props: { autoCapitalize: 'none', autoCorrect: false } }}
      onConfirm={() => { if (matches) onConfirm(); }}
      onCancel={onCancel}
    />
  );
}
