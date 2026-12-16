import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { translate } from '../../i18n';
import { SETTINGS_SEARCH_PATHS } from '../settings-search';
import { ENCRYPTION_TABS, ENCRYPTION_TAB_SETTINGS, encryptionTabFor } from '../encryption-tabs';

type Locale = Parameters<typeof translate>[0];
const locales = readdirSync(join(__dirname, '../../../locales/rn')).map((f) => f.replace('.json', '') as Locale);
const ABOVE_THE_TABS = 'encryption.check.title';

describe('encryptionTabFor', () => {
  it('knows the tab of every setting that search finds', () => {
    const inTabs = ENCRYPTION_TABS.flatMap((id) => ENCRYPTION_TAB_SETTINGS[id].map(([key]) => key));
    expect([...inTabs].sort()).toEqual(SETTINGS_SEARCH_PATHS.encryption.filter((key) => key !== ABOVE_THE_TABS).sort());
  });

  it.each(locales)('opens the right tab in %s', (locale) => {
    const t = (key: string) => translate(locale, key);
    for (const id of ENCRYPTION_TABS) {
      for (const [key] of ENCRYPTION_TAB_SETTINGS[id]) expect(encryptionTabFor(t(key), t), key).toBe(id);
    }
    expect(encryptionTabFor(t(ABOVE_THE_TABS), t)).toBeNull();
  });

  it('has the English texts of the catalog', () => {
    for (const id of ENCRYPTION_TABS) {
      for (const [key, fallback] of ENCRYPTION_TAB_SETTINGS[id]) expect(translate('en', key)).toBe(fallback);
    }
  });

  it('opens no tab for no label or another page\'s', () => {
    expect(encryptionTabFor(undefined, (_k, f) => f)).toBeNull();
    expect(encryptionTabFor('Theme', (_k, f) => f)).toBeNull();
  });
});
