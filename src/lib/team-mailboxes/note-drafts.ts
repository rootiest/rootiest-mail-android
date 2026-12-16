// Note text not saved yet, by conversation: swiping to the next message and
// back must not lose it. In memory only.
const drafts = new Map<string, string>();

export function noteDraft(conversation: string): string {
  return drafts.get(conversation) ?? '';
}

export function keepNoteDraft(conversation: string, text: string): void {
  if (text) drafts.set(conversation, text);
  else drafts.delete(conversation);
}

export function clearNoteDrafts(): void {
  drafts.clear();
}
