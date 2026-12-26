// The https filter of the rootiest manifest: which of the webmail's addresses
// Android gives to the app. Matched here as Android does it (below).
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ROOTIEST_WEBMAIL_URL } from '../../lib/rootiest';
import { parseWebmailLink } from '../webmail-link';

vi.mock('expo-localization', () => ({ getLocales: () => [] }));

const ROOT = path.resolve(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const manifest = read('android/app/src/rootiest/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
const webFilters = [...manifest.matchAll(/<intent-filter[^>]*>[\s\S]*?<\/intent-filter>/g)]
  .map((m) => m[0]).filter((filter) => /android:scheme="https?"/.test(filter));

/** android.os.PatternMatcher, PATTERN_SIMPLE_GLOB (no escapes in these patterns). */
function matchesGlob(pattern: string, text: string): boolean {
  let ip = 0;
  let im = 0;
  while (ip < pattern.length && im < text.length) {
    const c = pattern[ip];
    ip += 1;
    if (pattern[ip] !== '*') {
      if (c !== '.' && text[im] !== c) return false;
      im += 1;
    } else if (c === '.') {
      if (ip >= pattern.length - 1) return true;
      ip += 1;
      while (im < text.length && text[im] !== pattern[ip]) im += 1;
      if (im === text.length) return false;
      ip += 1;
      im += 1;
    } else {
      while (im < text.length && text[im] === c) im += 1;
      ip += 1;
    }
  }
  if (ip >= pattern.length && im >= text.length) return true;
  return ip === pattern.length - 2 && pattern.endsWith('.*');
}

function claimed(url: string): boolean {
  const pathname = decodeURIComponent(new URL(url, ROOTIEST_WEBMAIL_URL).pathname);
  return [...webFilters[0].matchAll(/android:(path\w*)="([^"]*)"/g)].some(([, kind, value]) => {
    if (kind === 'path') return value === pathname;
    if (kind === 'pathPattern') return matchesGlob(value, pathname);
    throw new Error(`android:${kind} is not handled here`);
  });
}

const SHOWN = [
  '/mail/message/eaaaab', '/mail/message/eaaaab?account=c&slot=2', '/mail/folder/inbox', '/mail/folder/c%3Aa',
  '/calendar', '/calendar/week', '/calendar/2026-12-26', '/calendar/month/2026-12-26', '/calendar/event/abc?account=d',
  '/contacts', '/contacts/abc', '/files', '/files/Work/Plans%202026?preview=a.pdf', '/settings', '/settings/security',
  '/compose?to=a%40example.org',
];

const BROWSER = [
  '/', '/mail', '/mail/', '/mail?email=x', '/login', '/login?mobile_state=x', '/logout', '/auth/callback?code=x&state=y',
  '/oauth/callback', '/callback', '/api/auth/session', '/api/settings', '/api/mail/message/x', '/api/files/x',
  '/admin', '/admin/settings', '/admin/contacts/x', '/plugins', '/plugins/calendar', '/plugin/x/settings', '/setup',
  '/mail/draft/x', '/mail/thread/x', '/mail/search?q=x', '/mail/message', '/mail/message/', '/mail/attachment/x', '/mail/messages/x',
  '/download/x', '/downloads/files/x', '/calendars', '/calendar-feed/x', '/contacts.vcf', '/filesystem', '/settings.json', '/compose/x', '/composer',
  '/.well-known/assetlinks.json', '/manifest.json', '/sw.js',
];

describe('the web link filter', () => {
  it('is one verified filter, for the host this build names', () => {
    expect(webFilters).toHaveLength(1);
    expect(webFilters[0]).toContain('android:autoVerify="true"');
    expect([...webFilters[0].matchAll(/android:scheme="([^"]*)"/g)].map((m) => m[1])).toEqual(['https']);
    expect([...webFilters[0].matchAll(/android:host="([^"]*)"/g)].map((m) => m[1])).toEqual(['${webmailHost}']);
    const host = /manifestPlaceholders\.webmailHost = '([^']*)'/.exec(read('android/app/rootiest.gradle'))?.[1];
    expect(`https://${host}`).toBe(ROOTIEST_WEBMAIL_URL);
  });

  it('is only in the rootiest build', () => {
    for (const flavor of ['main', 'github', 'debug', 'debugOptimized']) {
      const text = read(`android/app/src/${flavor}/AndroidManifest.xml`).replace(/<queries>[\s\S]*?<\/queries>/g, '');
      expect(text, flavor).not.toMatch(/android:scheme="https?"|autoVerify/);
    }
  });

  it.each(SHOWN)('takes %s, in any language, and the app can show it', (address) => {
    for (const language of ['', '/de', '/zh-TW']) {
      expect(claimed(language + address), language + address).toBe(true);
      expect(parseWebmailLink(ROOTIEST_WEBMAIL_URL + language + address, ROOTIEST_WEBMAIL_URL)?.kind, language + address).toBe('open');
    }
  });

  it.each(BROWSER)('leaves %s to the browser', (address) => {
    for (const language of ['', '/de', '/zh-TW']) expect(claimed(language + address), language + address).toBe(false);
  });

  it('names the certificate releases are signed with in assetlinks.json', () => {
    const [{ relation, target }] = JSON.parse(read('docs/webmail-assetlinks.json'));
    const pinned = /^CERT=([0-9a-f]{64})$/m.exec(read('scripts/release.sh'))?.[1];
    expect(relation).toEqual(['delegate_permission/common.handle_all_urls']);
    expect(target.package_name).toBe(/applicationId '([^']*)'/.exec(read('android/app/rootiest.gradle'))?.[1]);
    expect(target.sha256_cert_fingerprints.map((f: string) => f.replace(/:/g, '').toLowerCase())).toEqual([pinned]);
  });

  it('knows the wildcards Android knows', () => {
    expect(matchesGlob('/a/..*', '/a/')).toBe(false);
    expect(matchesGlob('/a/..*', '/a/b')).toBe(true);
    expect(matchesGlob('/a/..*', '/a/b/c')).toBe(true);
    expect(matchesGlob('/../a', '/de/a')).toBe(true);
    expect(matchesGlob('/../a', '/api/a')).toBe(false);
  });
});
