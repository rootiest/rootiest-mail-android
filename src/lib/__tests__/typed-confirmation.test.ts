// Typing "I understand" in any language the app speaks: the keyboard's way of
// spelling a letter must not stop the member (UnderstandDialog).
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { typedMatches } from '../typed-confirmation';

describe('typedMatches', () => {
  it('ignores case, ends and inner spacing', () => {
    expect(typedMatches('  i  UNDERSTAND ', 'I understand')).toBe(true);
    expect(typedMatches('I understan', 'I understand')).toBe(false);
    expect(typedMatches('', '')).toBe(false);
  });

  it('ignores accents and the way a keyboard spells a letter', () => {
    expect(typedMatches('Am înţeles', 'Am înțeles')).toBe(true); // cedilla ţ for comma ț
    expect(typedMatches('am inteles', 'Am înțeles')).toBe(true);
    expect(typedMatches('Anladim', 'Anladım')).toBe(true);
    expect(typedMatches('Rozumim', 'Rozumím')).toBe(true);
    expect(typedMatches('toi hieu', 'Tôi hiểu')).toBe(true);
    expect(typedMatches('Καταλαβαινω', 'Καταλαβαίνω')).toBe(true);
    expect(typedMatches('Je comprends pas', 'Je comprends')).toBe(false);
  });

  it('folds full-width forms', () => {
    expect(typedMatches('Ｉ ｕｎｄｅｒｓｔａｎｄ', 'I understand')).toBe(true);
    expect(typedMatches('理解しました', '理解しました')).toBe(true);
  });

  it('accepts every translation typed as written', () => {
    const dir = path.join(__dirname, '../../../locales/rn');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const words = JSON.parse(readFileSync(path.join(dir, file), 'utf-8'))?.encryption?.backup_understand_words;
      if (!words) continue;
      expect(typedMatches(words, words), file).toBe(true);
      expect(typedMatches(words.toUpperCase(), words), file).toBe(true);
    }
  });
});
