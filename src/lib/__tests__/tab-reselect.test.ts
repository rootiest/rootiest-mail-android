// A second tap on the current tab takes it back to its top (lib/use-tab-reselect),
// and the theme tweaks of the UI release.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const nav = vi.hoisted(() => ({ focused: true, listener: null as null | (() => void) }));
vi.mock('react', () => ({
  useRef: (v: unknown) => ({ current: v }),
  useEffect: (fn: () => void) => { fn(); },
}));
vi.mock('@react-navigation/native', () => ({
  useNavigation: () => ({
    addListener: (_name: string, cb: () => void) => { nav.listener = cb; return () => undefined; },
    isFocused: () => nav.focused,
  }),
}));

import { useTabReselect } from '../use-tab-reselect';

const SRC = path.resolve(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8');

describe('a tap on a tab', () => {
  it('returns the current tab to its top, and only switches to another', () => {
    const onReselect = vi.fn();
    useTabReselect(onReselect);
    nav.focused = false;
    nav.listener?.();
    expect(onReselect).not.toHaveBeenCalled();
    nav.focused = true;
    nav.listener?.();
    expect(onReselect).toHaveBeenCalledOnce();
  });

  it('is handled by every tab', () => {
    for (const file of ['screens/SettingsScreen.tsx', 'screens/FilesScreen.tsx', 'screens/ContactsScreen.tsx', 'screens/CalendarScreen.tsx', 'screens/EmailListScreen.tsx', 'screens/UnifiedInboxScreen.tsx']) {
      expect(read(file), file).toContain('useTabReselect(() => {');
    }
    // Settings back to its main list, Files to its top folder, Calendar to today.
    expect(read('screens/SettingsScreen.tsx')).toMatch(/setSelectedTab\(null\);\n\s+setPendingHighlight\(null\);\n\s+return;/);
    expect(read('screens/FilesScreen.tsx')).toMatch(/setInTrash\(false\);\n\s+setPath\(\[\]\);\n\s+return;/);
    expect(read('screens/CalendarScreen.tsx')).toMatch(/if \(showBackToMonth\) backToMonth\(\);\n\s+goToday\(\);/);
  });
});

describe('themes', () => {
  it('list Rootiest first, then the upstream palettes as Bulwark', () => {
    const themes = read('components/settings/ThemesSettings.tsx');
    expect(themes).toMatch(/rootiest,\n\s+\{\n\s+id: null,\n\s+name: t\('settings\.themes\.bulwark_name', 'Bulwark'\)/);
  });

  it('are a tap away from Appearance', () => {
    expect(read('components/settings/AppearanceSettings.tsx')).toContain("onPress={() => setPendingSettingsTab('themes')}");
  });
});
