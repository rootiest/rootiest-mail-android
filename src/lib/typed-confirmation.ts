// Comparing a typed confirmation ("I understand", translated) with the words
// asked for. What matters is that the member typed the words, not how their
// keyboard spells a letter: case, accents and other marks, the Romanian
// cedilla against comma letters (ţ ş against ț ș), Turkish dotless and dotted
// i, and spacing are all ignored. Japanese and Chinese words compare as typed
// after the same width folding (NFKC).

function fold(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[ıİ]/g, 'i')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Did the member type `words`? */
export function typedMatches(typed: string, words: string): boolean {
  const want = fold(words);
  return want.length > 0 && fold(typed) === want;
}
