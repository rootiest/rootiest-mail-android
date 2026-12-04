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

// Reading a typed phrase (rootiest-wks docs/key-backup.md, "The recovery
// phrase"; reference tests/phrase_entry.py, vectors entry.json). Members copy
// it back from paper or a file, so it is read generously: any non-letter
// separates words, a word may be written as its first four or more letters,
// and words written together are split. The checksum decides: a phrase is
// read only when exactly one reading gives twelve words with a valid one.

const INDEX = new Map(wordlist.map((w, i) => [w, i] as [string, number]));
/** Readings of one phrase tried at most; past that it is refused, not guessed. */
const MAX_READINGS = 1024;

function pieces(input: string): string[] {
  return input.toLowerCase().split(/[^a-z]+/).filter(Boolean);
}

/** The listed word a piece is: itself, or the one word it is the first four or more letters of. */
function wordFor(piece: string): string | null {
  if (INDEX.has(piece)) return piece;
  if (piece.length >= 4) {
    const found = wordlist.filter((w) => w.startsWith(piece));
    if (found.length === 1) return found[0];
  }
  return null;
}

/** Ways to write `run` as whole listed words, at most `limit`. */
function splits(run: string, limit: number): string[][] {
  const out: string[][] = [];
  const walk = (start: number, acc: string[]) => {
    if (out.length >= limit) return;
    if (start === run.length) {
      out.push([...acc]);
      return;
    }
    for (let end = start + 3; end <= Math.min(run.length, start + 8); end++) {
      const word = run.slice(start, end);
      if (INDEX.has(word)) {
        acc.push(word);
        walk(end, acc);
        acc.pop();
      }
    }
  };
  walk(0, []);
  return out;
}

/** The phrase as twelve words joined by single spaces, or null when it can't be read as exactly one valid phrase. */
export function readPhrase(input: string): string | null {
  const options: string[][][] = [];
  for (const piece of pieces(input)) {
    const word = wordFor(piece);
    const choice = word ? [[word]] : splits(piece, MAX_READINGS);
    if (!choice.length) return null;
    options.push(choice);
  }
  let readings: string[][] = [[]];
  for (const choice of options) {
    const next: string[][] = [];
    for (const r of readings) {
      for (const c of choice) if (r.length + c.length <= PHRASE_WORDS) next.push([...r, ...c]);
    }
    if (next.length > MAX_READINGS) return null;
    readings = next;
  }
  const valid = new Set(
    readings.filter((r) => r.length === PHRASE_WORDS).map((r) => r.join(' ')).filter((p) => validateMnemonic(p, wordlist)),
  );
  return valid.size === 1 ? [...valid][0] : null;
}

/**
 * The phrase as the passphrase: as read by readPhrase when it reads, else
 * lower case with its words split by single spaces (and then it opens nothing).
 */
export function normalizePhrase(input: string): string {
  return readPhrase(input) ?? pieces(input).join(' ');
}

/** The words of a phrase, as typed (normalized). */
export function phraseWords(input: string): string[] {
  const text = normalizePhrase(input);
  return text ? text.split(' ') : [];
}

/** Is this a phrase the app could have made: twelve listed words with a valid checksum, however it was written? */
export function isValidPhrase(input: string): boolean {
  return readPhrase(input) !== null;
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
