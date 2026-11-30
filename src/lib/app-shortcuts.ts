// The launcher shortcuts (long-press the app icon): set by the native
// BulwarkShortcuts module, with labels in the app's language. Each opens a
// deep link (navigation/linking); Calendar and New Contact only where the
// account has them and the organisation allows them.

import { NativeModules, Platform } from 'react-native';

export interface AppShortcut {
  id: string;
  label: string;
  url: string;
  /** An Android drawable (res/drawable/shortcut_*). */
  icon: string;
}

type T = (key: string, fallback: string) => string;

export function appShortcuts(t: T, areas: { calendar: boolean; contacts: boolean }): AppShortcut[] {
  return [
    { id: 'compose', label: t('email_list.new_email', 'New Email'), url: 'bulwarkmobile://compose', icon: 'shortcut_compose' },
    { id: 'search', label: t('shortcuts.search', 'Search Mail'), url: 'bulwarkmobile://mail/search', icon: 'shortcut_search' },
    ...(areas.calendar ? [{ id: 'calendar', label: t('sidebar.calendar', 'Calendar'), url: 'bulwarkmobile://calendar', icon: 'shortcut_calendar' }] : []),
    ...(areas.contacts ? [{ id: 'contact-new', label: t('shortcuts.new_contact', 'New Contact'), url: 'bulwarkmobile://contacts/new', icon: 'shortcut_contact' }] : []),
  ];
}

let last = '';

/** Hand the shortcuts to the launcher when they changed (it rate-limits updates). */
export function syncAppShortcuts(list: AppShortcut[]): void {
  const native = NativeModules.BulwarkShortcuts as { set?: (items: AppShortcut[]) => void } | undefined;
  if (Platform.OS !== 'android' || !native?.set) return;
  const key = JSON.stringify(list);
  if (key === last) return;
  last = key;
  native.set(list);
}
