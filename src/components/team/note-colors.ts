import { useResolvedTheme } from '../../theme/colors';

// The webmail's --color-note* (app/globals.css): notes look like paper in
// every theme, so they are never taken for part of the mail or the reply.
const LIGHT = { background: '#fefce8', text: '#0a0a0a', muted: '#57534e', border: '#fde68a' };
const DARK = { background: '#2b250f', text: '#fafafa', muted: '#c9c2a8', border: '#574818' };

export type NoteColors = typeof LIGHT;

export function useNoteColors(): NoteColors {
  return useResolvedTheme() === 'dark' ? DARK : LIGHT;
}
