import React from 'react';
import { keepNoteDraft, noteDraft } from '../../lib/team-mailboxes/note-drafts';

/** The unsaved note text of a conversation, kept while the app runs. */
export function useNoteDraft(conversation: string): [string, (text: string) => void] {
  const [, bump] = React.useState(0);
  const set = React.useCallback((text: string) => {
    keepNoteDraft(conversation, text);
    bump((n) => n + 1);
  }, [conversation]);
  return [noteDraft(conversation), set];
}
