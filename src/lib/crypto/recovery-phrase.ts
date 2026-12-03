// The recovery phrase that protects a member's key backup (rootiest-wks
// docs/key-backup.md): twelve words from the BIP-39 English list, 128 random
// bits and a checksum. The phrase itself is the OpenPGP passphrase, as typed
// here: lower case, single spaces. It is not turned into a BIP-39 seed.

import { entropyToMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { randomBytes } from '../random';

export const PHRASE_WORDS = 12;

/** A new phrase from 128 bits of the platform's secure random source. */
export function newRecoveryPhrase(): string {
  return entropyToMnemonic(randomBytes(16), wordlist);
}

/** The phrase as the passphrase: trimmed, lower case, words split by single spaces. */
export function normalizePhrase(input: string): string {
  return input.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/** The words of a phrase, as typed (normalized). */
export function phraseWords(input: string): string[] {
  const text = normalizePhrase(input);
  return text ? text.split(' ') : [];
}

/** Is this a phrase the app could have made: twelve listed words with a valid checksum? */
export function isValidPhrase(input: string): boolean {
  const words = phraseWords(input);
  return words.length === PHRASE_WORDS && validateMnemonic(words.join(' '), wordlist);
}

/** Is this word on the list? */
export function isPhraseWord(word: string): boolean {
  return wordlist.includes(word.trim().toLowerCase());
}

/**
 * The listed words that start with what was typed, for autocomplete. Every
 * word is fixed by its first four letters, so four letters give at most one.
 */
export function completeWord(prefix: string, limit = 4): string[] {
  const p = prefix.trim().toLowerCase();
  if (!p) return [];
  const out: string[] = [];
  for (const word of wordlist) {
    if (word.startsWith(p)) {
      out.push(word);
      if (out.length >= limit) break;
    }
  }
  return out;
}
