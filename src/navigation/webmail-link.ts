// Links to the build's own webmail (lib/rootiest WEBMAIL_LINKS), which Android
// hands to the app instead of the browser (the https filter in
// android/app/src/rootiest/AndroidManifest.xml). Any page or app can fire
// one, so it is checked here before anything else sees it: only the addresses
// below are opened, each part has a limit, and other parameters are dropped.
// What passes becomes a DeepLink (./linking), like every other link.
import { create } from 'zustand';
import { WEBMAIL_LINKS } from '../lib/rootiest';
import { openInBrowser } from '../lib/open-in-browser';
import { SETTINGS_SEARCH_PATHS } from '../lib/settings-search';
import { CALENDAR_LINK_VIEWS, parseCalendarLinkDate } from './pending-calendar-date';
import { APP_SCHEME, parseDeepLink, type DeepLink } from './linking';

export interface WebmailLink {
  /** The address as it came, to offer in the browser. */
  url: string;
  link: DeepLink;
  /**
   * The JMAP account holding the item (`?account=`, or the `<account>:<id>`
   * form a shared folder or contact has). Not an account of the app: every
   * account that can reach it may be the one.
   */
  jmapAccountId?: string;
}

export type ParsedWebmailLink =
  | { kind: 'open'; link: WebmailLink }
  // The webmail's, but nothing the app has a screen for.
  | { kind: 'browser'; url: string };

const MAX_LINK = 8192;
const MAX_NAME = 255;
const MAX_FOLDERS = 32;
const MAX_RECIPIENTS = 100;
const MAX_SUBJECT = 998;

const LANGUAGE = /^[a-z]{2}(-[A-Za-z]{2,4})?$/;
// A JMAP id (RFC 8620 1.2), and one with the account it is in.
const ID = /^[A-Za-z0-9_-]{1,255}$/;
const ITEM = /^(?:([A-Za-z0-9_-]{1,255}):)?([A-Za-z0-9_-]{1,255})$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function isName(value: string): boolean {
  return value.length > 0 && value.length <= MAX_NAME && value !== '.' && value !== '..' && !/[/\\]/.test(value) && !CONTROL.test(value);
}

/** The parameters of a link, the first of each name. React Native's URLSearchParams cuts a value at its second "=". */
function readQuery(query: string): Map<string, string> {
  const params = new Map<string, string>();
  for (const pair of query.split('&')) {
    const [name, ...value] = pair.split('=');
    const key = decodeURIComponent(name);
    if (!params.has(key)) params.set(key, decodeURIComponent(value.join('=').replace(/\+/g, ' ')));
  }
  return params;
}

function appLink(path: string[], query: Record<string, string | undefined> = {}): DeepLink | null {
  const search = Object.entries(query)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return parseDeepLink(`${APP_SCHEME}://${path.map(encodeURIComponent).join('/')}${search ? `?${search}` : ''}`);
}

/** The item a link names, and its JMAP account; null when either is malformed. */
function itemOf(value: string, account: string | undefined): { id: string; jmapAccountId?: string } | null {
  const match = ITEM.exec(value);
  if (!match || (account !== undefined && !ID.test(account))) return null;
  const [, prefix, id] = match;
  if (prefix && account !== undefined && prefix !== account) return null;
  const jmapAccountId = prefix ?? account;
  return { id, ...(jmapAccountId ? { jmapAccountId } : {}) };
}

function composeLink(search: Map<string, string>): DeepLink | null {
  const link = appLink(['compose'], {
    to: search.get('to'),
    cc: search.get('cc'),
    bcc: search.get('bcc'),
    subject: search.get('subject')?.replace(/\s+/g, ' '),
    body: search.get('body')?.replace(/\r\n?/g, '\n'),
  });
  if (link?.kind !== 'compose') return null;
  const recipients = [...link.to, ...link.cc, ...(link.bcc ?? [])];
  if (recipients.length > MAX_RECIPIENTS || recipients.some(({ email }) => email.length > 320 || CONTROL.test(email))) return null;
  if ((link.subject?.length ?? 0) > MAX_SUBJECT || CONTROL.test(link.subject ?? '')) return null;
  if (CONTROL.test((link.body ?? '').replace(/[\n\t]/g, ''))) return null;
  return link;
}

function targetOf(segments: string[], search: Map<string, string>): Omit<WebmailLink, 'url'> | null {
  const [area, ...rest] = segments;
  const plain = (link: DeepLink | null) => (link ? { link } : null);
  const item = (path: string[], value: string) => {
    const found = itemOf(value, search.get('account'));
    const link = found && appLink([...path, found.id]);
    return link ? { link, ...(found.jmapAccountId ? { jmapAccountId: found.jmapAccountId } : {}) } : null;
  };
  switch (area) {
    case 'mail':
      return rest.length === 2 && (rest[0] === 'message' || rest[0] === 'folder') ? item(['mail', rest[0]], rest[1]) : null;
    case 'calendar': {
      if (rest.length === 2 && rest[0] === 'event') return item(['calendar', 'event'], rest[1]);
      const days = (CALENDAR_LINK_VIEWS as readonly string[]).includes(rest[0]) ? rest.slice(1) : rest;
      if (days.length > 1 || (days.length === 1 && !parseCalendarLinkDate(days[0]))) return null;
      return plain(appLink(segments));
    }
    case 'contacts':
      if (rest.length === 0) return plain(appLink(['contacts']));
      // The form for a new contact stays in the webmail.
      return rest.length === 1 && rest[0] !== 'new' ? item(['contacts'], rest[0]) : null;
    case 'files': {
      const preview = search.get('preview') || undefined;
      const shared = search.get('shared') || undefined;
      if (rest.length > MAX_FOLDERS || !rest.every(isName)) return null;
      if ((preview && !isName(preview)) || (shared && !/^[A-Za-z0-9_-]{1,255}:[A-Za-z0-9_-]{1,255}$/.test(shared))) return null;
      return plain(appLink(segments, { preview, shared }));
    }
    case 'settings':
      if (rest.length === 0) return plain(appLink(['settings']));
      return rest.length === 1 && Object.prototype.hasOwnProperty.call(SETTINGS_SEARCH_PATHS, rest[0]) ? plain(appLink(segments)) : null;
    case 'compose':
      return rest.length === 0 ? plain(composeLink(search)) : null;
    default:
      return null;
  }
}

/** A link to the webmail at `webmailUrl`; null for any other address. */
export function parseWebmailLink(url: string, webmailUrl: string): ParsedWebmailLink | null {
  // Printable ASCII only: what a browser hands over is encoded already.
  const match = /^https:\/\/([^/?#\\]+)([^?#\\]*)(?:\?([^#\\]*))?(?:#[^\\]*)?$/i.exec(url);
  if (!match || !/^[\x21-\x7e]+$/.test(url)) return null;
  if (`https://${match[1].toLowerCase().replace(/:443$/, '')}` !== webmailUrl) return null;
  if (url.length > MAX_LINK) return { kind: 'browser', url };
  try {
    const segments = match[2].replace(/^\//, '').replace(/\/$/, '').split('/').map(decodeURIComponent);
    if (segments.length > 1 && LANGUAGE.test(segments[0])) segments.shift();
    const target = targetOf(segments, readQuery(match[3] ?? ''));
    if (target) return { kind: 'open', link: { url, ...target } };
  } catch {
    // Broken percent-encoding.
  }
  return { kind: 'browser', url };
}

interface PendingWebmailLinkState {
  /** The link waiting to be opened. `id` tells one delivery from the next. */
  pending: { id: number; link: WebmailLink } | null;
  /** A newer link takes the place of one still waiting. */
  park: (link: WebmailLink) => void;
  /** Forget the link `id`; a newer one stays. */
  done: (id: number) => void;
}

let nextId = 1;

// A link can arrive before the app is signed in or unlocked. It is parked
// here, and App opens it once both are done (./open-webmail-link).
export const usePendingWebmailLink = create<PendingWebmailLinkState>((set) => ({
  pending: null,
  park: (link) => set({ pending: { id: nextId++, link } }),
  done: (id) => set((s) => (s.pending?.id === id ? { pending: null } : s)),
}));

/** Whether this build takes web links, and `url` is one: ./linking must not read it then. */
export function isWebLink(url: string | null | undefined): url is string {
  return WEBMAIL_LINKS !== null && /^\s*https?:/i.test(url ?? '');
}

// A browser that hands the address straight back would go back and forth
// with the app forever.
const RETURN_MS = 5000;
let sentToBrowser: { url: string; at: number } | null = null;

/**
 * Take a web link the OS delivered: park what the app can show, and send the
 * webmail's other addresses on to the browser. Anything else is ignored.
 */
export function acceptWebmailLink(url: string | null | undefined, now = Date.now()): void {
  if (!isWebLink(url) || !WEBMAIL_LINKS) return;
  const parsed = parseWebmailLink(url, WEBMAIL_LINKS.webmailUrl);
  if (parsed?.kind === 'open') {
    usePendingWebmailLink.getState().park(parsed.link);
  } else if (parsed) {
    if (sentToBrowser?.url === url && now - sentToBrowser.at < RETURN_MS) return;
    sentToBrowser = { url, at: now };
    void openInBrowser(url);
  }
}
