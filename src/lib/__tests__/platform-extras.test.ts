// Android extras of the UI release: launcher shortcuts, the app's own
// language in Android's settings, and the Material You theme.
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('react-native', () => ({ Platform: { OS: 'android' }, NativeModules: {} }));

import { appShortcuts } from '../app-shortcuts';
import { parseDeepLink } from '../../navigation/linking';
import { materialYouTheme, mix } from '../../theme/material-you';

const ROOT = path.resolve(__dirname, '../../..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const t = (_key: string, fallback: string) => fallback;

describe('launcher shortcuts', () => {
  it('offer New Email and Search, and Calendar and New Contact where the account has them', () => {
    expect(appShortcuts(t, { calendar: true, contacts: true }).map((s) => s.label)).toEqual(['New Email', 'Search Mail', 'Calendar', 'New Contact']);
    expect(appShortcuts(t, { calendar: false, contacts: false }).map((s) => s.id)).toEqual(['compose', 'search']);
  });

  it('open links the app understands', () => {
    const kinds = appShortcuts(t, { calendar: true, contacts: true }).map((s) => parseDeepLink(s.url)?.kind);
    expect(kinds).toEqual(['compose', 'search', 'calendar', 'contact-new']);
  });

  it('have an icon each, and open in this app only', () => {
    for (const s of appShortcuts(t, { calendar: true, contacts: true })) {
      expect(fs.existsSync(path.join(ROOT, `android/app/src/main/res/drawable/${s.icon}.xml`)), s.icon).toBe(true);
      expect(fs.existsSync(path.join(ROOT, `android/app/src/main/res/drawable-anydpi-v26/${s.icon}.xml`)), s.icon).toBe(true);
    }
    expect(read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkShortcutsModule.kt')).toContain('Intent(Intent.ACTION_VIEW, Uri.parse(url), context, MainActivity::class.java)');
  });
});

describe("the app's language in Android's settings", () => {
  it('lists every language the app has', () => {
    const config = read('android/app/src/main/res/xml/locales_config.xml');
    for (const file of fs.readdirSync(path.join(ROOT, 'locales/rn')).filter((f) => f.endsWith('.json'))) {
      expect(config).toContain(`<locale android:name="${file.replace('.json', '')}"/>`);
    }
    expect(read('android/app/src/main/AndroidManifest.xml')).toContain('android:localeConfig="@xml/locales_config"');
  });

  it('switches without restarting the app', () => {
    expect(read('android/app/src/main/AndroidManifest.xml')).toMatch(/android:configChanges="[^"]*\|locale\|layoutDirection"/);
    expect(read('App.tsx')).toContain('React.useEffect(() => { useLocaleStore.getState().refreshDeviceLocale(); }, [deviceLocales]);');
  });
});

describe('Material You', () => {
  it('mixes between Android shades', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#1c1b1f', '#000000', 0)).toBe('#1c1b1f');
  });

  it('takes the primary colour from the wallpaper accent', () => {
    const shades = ['0', '10', '50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '1000'];
    const palette = (prefix: string) => Object.fromEntries(shades.map((s, i) => [s, `#${prefix}${i.toString(16).padStart(4, '0')}`]));
    const theme = materialYouTheme({
      accent1: palette('a1'), accent2: palette('a2'), accent3: palette('a3'), neutral1: palette('11'), neutral2: palette('22'),
    } as never);
    expect(theme.light.primary).toBe('#a10008');
    expect(theme.dark.primary).toBe('#a10004');
    expect(theme.id).toBe('material-you');
  });
});
