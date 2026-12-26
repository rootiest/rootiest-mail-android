import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const openInBrowser = vi.hoisted(() => vi.fn(async () => true));
const build = vi.hoisted(() => ({ links: { webmailUrl: 'https://webmail.example.org', serverUrl: 'https://mail.example.org' } as { webmailUrl: string; serverUrl: string } | null }));
vi.mock('expo-localization', () => ({ getLocales: () => [] }));
vi.mock('../../lib/open-in-browser', () => ({ openInBrowser }));
vi.mock('../../lib/rootiest', async (original) => ({
  ...(await original<typeof import('../../lib/rootiest')>()),
  get WEBMAIL_LINKS() { return build.links; },
}));

import { acceptWebmailLink, isWebLink, parseWebmailLink, usePendingWebmailLink } from '../webmail-link';

const ROOT = path.resolve(__dirname, '../../..');
const HOST = 'https://webmail.example.org';
const parse = (address: string) => parseWebmailLink(HOST + address, HOST);
const opened = (address: string) => {
  const parsed = parse(address);
  if (parsed?.kind !== 'open') throw new Error(`${address}: ${parsed?.kind}`);
  const { url, ...rest } = parsed.link;
  expect(url).toBe(HOST + address);
  return rest;
};

describe('parseWebmailLink', () => {
  it('reads messages and folders, with the mailbox a shared one is in', () => {
    expect(opened('/mail/message/M1')).toMatchObject({ link: { kind: 'message', emailId: 'M1' } });
    expect(opened('/de/mail/message/M1?account=c')).toMatchObject({ link: { kind: 'message', emailId: 'M1' }, jmapAccountId: 'c' });
    expect(opened('/zh-TW/mail/folder/inbox')).toMatchObject({ link: { kind: 'folder', ref: 'inbox' } });
    expect(opened('/mail/folder/c%3Aa')).toMatchObject({ link: { kind: 'folder', ref: 'a' }, jmapAccountId: 'c' });
  });

  it('reads calendar, contact, file and settings links', () => {
    expect(opened('/calendar/event/E1?account=c')).toEqual({ link: { kind: 'calendar', eventId: 'E1' }, jmapAccountId: 'c' });
    expect(opened('/calendar/week/2026-12-26')).toEqual({ link: { kind: 'calendar', view: 'week', date: '2026-12-26' } });
    expect(opened('/calendar/')).toEqual({ link: { kind: 'calendar' } });
    expect(opened('/contacts/C1')).toEqual({ link: { kind: 'contact', contactId: 'C1' } });
    expect(opened('/files/Work/Plans%202026?preview=a%20b.pdf')).toEqual({ link: { kind: 'files', path: '/Work/Plans 2026', preview: 'a b.pdf' } });
    expect(opened('/settings/security')).toEqual({ link: { kind: 'settings', tab: 'security' } });
  });

  it('fills in a draft and nothing else', () => {
    expect(opened('/compose?to=a%40example.org&subject=Hi%0D%0Athere&body=One%0D%0ATwo&send=1&attach=%2Fetc%2Fhosts')).toEqual({
      link: { kind: 'compose', to: [{ email: 'a@example.org' }], cc: [], subject: 'Hi there', body: 'One\nTwo' },
    });
  });

  it('keeps a value with an equals sign, and takes a name without a value as empty', () => {
    expect(opened('/compose?body=a=b&body=c&subject')).toMatchObject({ link: { body: 'a=b', subject: '' } });
    expect(parse('/mail/message/M1?account')?.kind).toBe('browser');
  });

  it('drops the other parameters: no reply, no account of the app', () => {
    expect(opened('/mail/message/M1?action=reply&slot=3&jmapAccount=x&thread=T9&appAccount=me')).toEqual({
      link: { kind: 'message', emailId: 'M1', accountId: undefined },
    });
  });

  it.each([
    '/', '/mail', '/login', '/api/auth/session', '/admin', '/mail/message/M1/attachment/2', '/mail/message/a%2Fb', '/mail/message/a%00',
    '/mail/message/%', `/mail/message/${'a'.repeat(256)}`, '/mail/message/M1?account=..%2Fx', '/mail/message/c%3AM1?account=d', '/mail/draft/M1',
    '/calendar/2026-02-31', '/calendar/week/2026-12-26/x', '/calendar/event', '/contacts/new', '/contacts/C1/edit', '/files/..%2Fx', '/files/a/%2E%2E/b',
    '/files?shared=x', `/files/${'a/'.repeat(40)}`, '/settings/plugins', '/settings/constructor', '/settings/account/x', '/compose/x',
    `/compose?to=${Array.from({ length: 101 }, (_, i) => `a${i}%40example.org`).join('%2C')}`, `/compose?subject=${'a'.repeat(999)}`,
    `/compose?body=${'a'.repeat(9000)}`, '/compose?body=a%00',
  ])('sends %s on to the browser', (address) => {
    // URL parsers resolve dot segments; the address is taken as written here.
    expect(parse(address)?.kind).toBe('browser');
  });

  it.each([
    'http://webmail.example.org/calendar', 'https://webmail.example.org.evil.test/calendar', 'https://evil.test/calendar',
    'https://webmail.example.org@evil.test/calendar', 'https://user@webmail.example.org/calendar', 'https://webmail.example.org:8443/calendar',
    'https://evil.test\\@webmail.example.org/calendar', 'https://webmail.example.org/cal endar', 'intent://webmail.example.org/calendar', 'calendar',
  ])('ignores %s', (url) => {
    expect(parseWebmailLink(url, HOST)).toBeNull();
  });
});

describe('acceptWebmailLink', () => {
  beforeEach(() => {
    openInBrowser.mockClear();
    usePendingWebmailLink.setState({ pending: null });
    build.links = { webmailUrl: HOST, serverUrl: 'https://mail.example.org' };
  });

  it('parks a link, and a newer one takes its place', () => {
    acceptWebmailLink(`${HOST}/contacts/C1`);
    const first = usePendingWebmailLink.getState().pending!;
    acceptWebmailLink(`${HOST}/contacts/C2`);
    // Finishing the older one leaves the newer one waiting.
    usePendingWebmailLink.getState().done(first.id);
    const { pending } = usePendingWebmailLink.getState();
    expect(pending?.link.url).toBe(`${HOST}/contacts/C2`);
    usePendingWebmailLink.getState().done(pending!.id);
    expect(usePendingWebmailLink.getState().pending).toBeNull();
    expect(openInBrowser).not.toHaveBeenCalled();
  });

  it('sends what the app cannot show to the browser, once when it comes straight back', () => {
    const url = `${HOST}/contacts/new`;
    acceptWebmailLink(url, 100_000);
    acceptWebmailLink(url, 101_000);
    expect(openInBrowser).toHaveBeenCalledTimes(1);
    acceptWebmailLink(url, 110_000);
    expect(openInBrowser).toHaveBeenCalledTimes(2);
    expect(usePendingWebmailLink.getState().pending).toBeNull();
  });

  it('ignores addresses of other sites, which no other link handler may read either', () => {
    acceptWebmailLink('https://evil.test/mail/message/M1');
    expect(isWebLink('https://evil.test/mail/message/M1')).toBe(true);
    expect(isWebLink('bulwarkmobile://mail/message/M1')).toBe(false);
    expect(isWebLink(null)).toBe(false);
    expect(openInBrowser).not.toHaveBeenCalled();
    expect(usePendingWebmailLink.getState().pending).toBeNull();
  });

  it('does nothing in a build without a webmail of its own', () => {
    build.links = null;
    acceptWebmailLink(`${HOST}/calendar`);
    acceptWebmailLink(`${HOST}/login`);
    expect(isWebLink(`${HOST}/calendar`)).toBe(false);
    expect(usePendingWebmailLink.getState().pending).toBeNull();
    expect(openInBrowser).not.toHaveBeenCalled();
  });
});

describe('how a link reaches the screen', () => {
  const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

  it('waits for the sign-in and the app lock', () => {
    expect(read('App.tsx')).toContain('if (!isAuthenticated || !appUnlocked || !webmailLink || !WEBMAIL_LINKS) return;');
    const gate = read('src/components/AppLockGate.tsx');
    expect(gate).toContain('const open = known && !locked && !privacyCover;');
    expect(gate).toContain('React.useEffect(() => { setAppLockOpen(open); }, [open]);');
  });

  it('opens the browser by a selector only browsers match', () => {
    const module = read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkBrowserModule.kt');
    expect(module).toContain('intent.selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("http", "", null))');
    expect(read('android/app/src/main/java/com/anonymous/bulwarkmobile/BulwarkFcmPackage.kt')).toContain('add(BulwarkBrowserModule(reactContext))');
  });

  it('has its texts in every language', () => {
    for (const file of fs.readdirSync(path.join(ROOT, 'locales/rn'))) {
      const texts = JSON.parse(read(`locales/rn/${file}`)).deep_link;
      expect(Object.keys(texts), file).toEqual(expect.arrayContaining(['not_in_accounts', 'open_in_browser']));
    }
  });
});
