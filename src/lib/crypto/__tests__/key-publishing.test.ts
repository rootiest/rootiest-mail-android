// Publishing your own key (rootiest-infra #235): the domain's submission
// address, the addresses of a key you can publish for, and what the key
// directory publishes for an address now.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { wkdUrls } from '../wkd';
import {
  clearSubmissionAddresses, ownAddressesOf, parseSubmissionAddress, publishNeedsAttention, publishSummary, publishTargets, publishedState,
  submissionAddressFor, submissionAddressUrls,
} from '../key-publishing';
import { formatMessage } from '../../../i18n/format';
import { useNodeCrypto } from './helpers';

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  setItemAsync: vi.fn(async () => {}),
  getItemAsync: vi.fn(async () => null),
  deleteItemAsync: vi.fn(async () => {}),
}));

beforeAll(() => {
  useNodeCrypto();
});

beforeEach(() => {
  clearSubmissionAddresses();
});

/** A fetch that answers only the given URLs. */
function fakeFetch(routes: Record<string, Uint8Array | string | 'throw'>) {
  const calls: string[] = [];
  const impl = (async (input: string) => {
    calls.push(input);
    const body = routes[input];
    if (body === 'throw') throw new TypeError('Network request failed');
    if (body === undefined) return new Response(null, { status: 404 });
    return new Response(body as BodyInit, { status: 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

async function binaryKey(emails: string[]): Promise<{ bytes: Uint8Array; fingerprint: string }> {
  const { publicKey } = await openpgp.generateKey({
    type: 'ecc', curve: 'curve25519Legacy', userIDs: emails.map((email) => ({ name: 'Test', email })), format: 'object',
  });
  return { bytes: publicKey.write(), fingerprint: publicKey.getFingerprint() };
}

const [ADVANCED, DIRECT] = submissionAddressUrls('example.org');

describe('submission address', () => {
  it('builds the advanced and direct URLs', () => {
    expect(ADVANCED).toBe('https://openpgpkey.example.org/.well-known/openpgpkey/example.org/submission-address');
    expect(DIRECT).toBe('https://example.org/.well-known/openpgpkey/submission-address');
  });

  it('reads the first line, only when it is an address', () => {
    expect(parseSubmissionAddress('Key-Submission@Example.org\n')).toBe('key-submission@example.org');
    expect(parseSubmissionAddress('\n  keys@example.org  \r\nmore\n')).toBe('keys@example.org');
    expect(parseSubmissionAddress('<html>not found</html>')).toBeNull();
    expect(parseSubmissionAddress('')).toBeNull();
  });

  it('tries the advanced URL, then the direct one, and remembers the answer', async () => {
    const f = fakeFetch({ [DIRECT]: 'keys@example.org\n' });
    expect(await submissionAddressFor('Zoe@Example.org', { fetchImpl: f.impl })).toBe('keys@example.org');
    expect(f.calls).toEqual([ADVANCED, DIRECT]);
    expect(await submissionAddressFor('amy@example.org', { fetchImpl: f.impl })).toBe('keys@example.org');
    expect(f.calls).toHaveLength(2);
  });

  it('is null for a domain without one or that cannot be reached, and asks again after an hour', async () => {
    const f = fakeFetch({ [ADVANCED]: 'throw' });
    const now = Date.now();
    expect(await submissionAddressFor('zoe@example.org', { fetchImpl: f.impl }, now)).toBeNull();
    expect(await submissionAddressFor('zoe@example.org', { fetchImpl: f.impl }, now + 1000)).toBeNull();
    expect(f.calls).toHaveLength(2);
    await submissionAddressFor('zoe@example.org', { fetchImpl: f.impl }, now + 61 * 60 * 1000);
    expect(f.calls).toHaveLength(4);
    expect(await submissionAddressFor('not-an-address')).toBeNull();
  });
});

describe('publish targets', () => {
  it('are the key addresses you send from', () => {
    expect(ownAddressesOf({ emails: ['zoe@example.org', 'zoe@elsewhere.net', 'zoe@example.org'] }, ['Zoe@Example.org', 'other@example.org']))
      .toEqual(['zoe@example.org']);
  });

  it('leave out addresses whose domain takes no submissions', async () => {
    const f = fakeFetch({ [ADVANCED]: 'keys@example.org' });
    const targets = await publishTargets({ emails: ['zoe@example.org', 'zoe@other.net'] }, ['zoe@example.org', 'zoe@other.net'], { fetchImpl: f.impl });
    expect(targets).toEqual([{ email: 'zoe@example.org', submissionAddress: 'keys@example.org' }]);
  });
});

describe('published state', () => {
  it('tells this key, another key and none apart', async () => {
    const mine = await binaryKey(['zoe@example.org']);
    const other = await binaryKey(['zoe@example.org']);
    const url = wkdUrls('zoe@example.org')!.advanced;
    expect(await publishedState('zoe@example.org', mine.fingerprint.toUpperCase(), { fetchImpl: fakeFetch({ [url]: mine.bytes }).impl })).toBe('this');
    expect(await publishedState('zoe@example.org', mine.fingerprint, { fetchImpl: fakeFetch({ [url]: other.bytes }).impl })).toBe('other');
    expect(await publishedState('zoe@example.org', mine.fingerprint, { fetchImpl: fakeFetch({}).impl })).toBe('none');
  });
});

describe('the one line for a key\'s addresses', () => {
  const t = (_key: string, fallback: string, vars?: Record<string, string | number>) => formatMessage(fallback, vars, 'en');

  it('counts the addresses that publish this key, as the webmail does', () => {
    expect(publishSummary(['this', 'this', 'this'], t)).toBe('3 addresses published');
    expect(publishSummary(['this'], t)).toBe('1 address published');
    expect(publishSummary(['this', 'none', 'none', 'none'], t)).toBe('1 of 4 addresses published');
    expect(publishSummary(['none', 'none'], t)).toBe('Not published.');
    expect(publishSummary(['this', 'other', 'sent'], t)).toBe('1 of 3 addresses published · a different key for 1 · 1 sent');
    expect(publishSummary(['this', 'checking'], t)).toBe('Checking…');
  });

  it('opens the addresses by themselves only when none publishes the key or one has a different key', () => {
    expect(publishNeedsAttention(['none', 'none'])).toBe(true);
    expect(publishNeedsAttention(['this', 'other'])).toBe(true);
    expect(publishNeedsAttention(['this', 'none'])).toBe(false);
    expect(publishNeedsAttention(['sent', 'none'])).toBe(false);
    expect(publishNeedsAttention(['none', 'checking'])).toBe(false);
    expect(publishNeedsAttention([])).toBe(false);
  });
});
