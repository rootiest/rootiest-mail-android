// Settings > Encryption > Rootiest certificate, apart from React: the
// address picker (as the webmail plugin's), which controls each state
// offers, the DNS lines and the error messages.
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-localization', () => ({ getLocales: () => [] }));
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6 }));
vi.mock('../../../api/jmap-client', () => ({ jmapClient: {} }));
vi.mock('../managed-key', () => ({ releaseStatus: async () => ({ managed: false }) }));

import { translate } from '../../../i18n';
import { SmimeCertError, type MemberCertificates } from '../../../api/smime-cert-server';
import type { RootiestCertificate } from '../rootiest-certificate';
import {
  addressSummary, canConfirm, canTick, certificateErrorText, dnsLines, dnsSummary, sectionState, selectAll, selectNone,
  startChangePicking, startGetPicking, toggleAddress, withoutRefused,
} from '../rootiest-certificate-view';

// The English the app shows: locales/rn/en.json, as the settings' t() reads it.
const t = (key: string, fallback: string, vars?: Record<string, string | number>) => translate('en', key, fallback, vars);

const DAY = 86_400_000;
const many = (n: number) => Array.from({ length: n }, (_, i) => `user${String(i).padStart(2, '0')}@rootiest.org`);

function certificate(over: Partial<RootiestCertificate> = {}, meta: Partial<RootiestCertificate['rootiest']> = {}): RootiestCertificate {
  return {
    kind: 'smime', id: 'aa', fingerprint: 'aa', emails: ['sam@rootiest.org', 'sam@rootiest.fyi'], subject: 'CN=sam@rootiest.org', issuer: 'CN=Members',
    serialNumber: '01', notBefore: new Date(Date.now() - DAY).toISOString(), notAfter: new Date(Date.now() + 300 * DAY).toISOString(),
    algorithm: 'ECDSA-P384', certificate: '', chain: [], canSign: true, canEncrypt: true, hasPrivate: true, source: 'import', addedAt: '',
    rootiest: { serial: '01', managed: false, keyId: 'k', smimea: {}, addresses: ['sam@rootiest.org', 'sam@rootiest.fyi'], issuedAt: '', ...meta },
    ...over,
  };
}

const found = (over: Partial<MemberCertificates> = {}): MemberCertificates => ({ certificates: [], chain: [], managed: false, available: ['sam@rootiest.org', 'sam@rootiest.fyi'], ...over });

describe('the address picker', () => {
  it('sorts by local part, then domain, and ticks everything when there are 20 or fewer', () => {
    const picking = startGetPicking(['zed@rootiest.org', 'ann@rootiest.org', 'ann@rootiest.fyi', 'bob@rootiest.me']);
    expect(picking).toEqual({ mode: 'get', chosen: ['ann@rootiest.fyi', 'ann@rootiest.org', 'bob@rootiest.me', 'zed@rootiest.org'], capped: false });
    expect(startGetPicking(many(20)).chosen).toHaveLength(20);
    expect(startGetPicking(many(20)).capped).toBe(false);
  });

  it('ticks the first 20 of more, says why, and never lets a 21st be ticked', () => {
    const available = many(23).reverse();
    const picking = startGetPicking(available);
    expect(picking.capped).toBe(true);
    expect(picking.chosen).toEqual(many(20));
    expect(canTick(picking.chosen, 'user21@rootiest.org')).toBe(false);
    expect(toggleAddress(available, picking.chosen, 'user21@rootiest.org', true)).toEqual(picking.chosen);
    const fewer = toggleAddress(available, picking.chosen, 'user03@rootiest.org', false);
    expect(fewer).toHaveLength(19);
    expect(canTick(fewer, 'user21@rootiest.org')).toBe(true);
    expect(toggleAddress(available, fewer, 'user21@rootiest.org', true)).toContain('user21@rootiest.org');
    expect(t('encryption.rootiest_cert.pick_over', '', { total: 23, max: 20 })).toBe('You have 23 addresses, and a certificate holds up to 20. The first 20 are chosen; change them as you like.');
  });

  it('selects all (the first 20 of more) and none, counts, and can\'t confirm with none', () => {
    expect(selectAll(many(25))).toEqual(many(20));
    expect(selectAll(['b@rootiest.org', 'a@rootiest.org'])).toEqual(['a@rootiest.org', 'b@rootiest.org']);
    expect(selectNone()).toEqual([]);
    expect(canConfirm([])).toBe(false);
    expect(canConfirm(['a@rootiest.org'])).toBe(true);
    expect(canConfirm(many(21))).toBe(false);
    expect(t('encryption.rootiest_cert.pick_count', '', { chosen: 2, total: 5, max: 20 })).toBe('2 of 5 chosen; a certificate holds up to 20');
  });

  it('starts "Change addresses" from the certificate\'s addresses still available', () => {
    const picking = startChangePicking(certificate(), ['sam@rootiest.org', 'sam@rootiest.me']);
    expect(picking).toEqual({ mode: 'change', chosen: ['sam@rootiest.org'], capped: false });
  });

  it('drops the addresses the service refused from the choice', () => {
    const err = new SmimeCertError(422, 'bad_address', ['b@rootiest.org']);
    expect(withoutRefused(['a@rootiest.org', 'b@rootiest.org'], err)).toEqual(['a@rootiest.org']);
    expect(withoutRefused(['a@rootiest.org'], new SmimeCertError(429, 'rate_limited'))).toEqual(['a@rootiest.org']);
  });
});

describe('what each state offers', () => {
  it('no certificate: Get a Rootiest certificate, with the picker for more than one address', () => {
    expect(sectionState(found(), false, undefined)).toMatchObject({ get: 'get', change: false, canPick: true, keyElsewhere: false });
    expect(sectionState(found({ available: ['sam@rootiest.org'] }), false, undefined).canPick).toBe(false);
    // The service couldn't list the addresses: nothing to choose, all of them go in.
    expect(sectionState(found({ available: undefined }), false, undefined).canPick).toBe(false);
  });

  it('a certificate made elsewhere: Get a new certificate', () => {
    const held = { certificate: '', serial: '01', issued: '', notAfter: '', addresses: [], managed: false };
    expect(sectionState(found({ certificates: [held] }), false, undefined)).toMatchObject({ get: 'get_new', keyElsewhere: true });
    // A managed member's come with their keys: never "elsewhere".
    expect(sectionState(found({ certificates: [held], managed: true }), true, undefined).keyElsewhere).toBe(false);
  });

  it('a current certificate: Change addresses, its key on this device only, Publish again after a failure', () => {
    const current = certificate();
    expect(sectionState(found(), false, current)).toMatchObject({ get: null, change: true, publishAgain: false, deviceOnly: true, managedNote: false, expired: false });
    const failed = certificate({}, { smimea: { 'sam@rootiest.org': 'created', 'sam@rootiest.fyi': 'failed' } });
    expect(sectionState(found(), false, failed).publishAgain).toBe(true);
    // A failed removal of a left-out address isn't one Publish again fixes.
    const removal = certificate({}, { smimea: { 'sam@rootiest.org': 'created', 'old@rootiest.org': 'failed' } });
    expect(sectionState(found(), false, removal).publishAgain).toBe(false);
    expect(sectionState(found(), false, current, { picking: true })).toMatchObject({ change: false, get: null });
  });

  it('an expired certificate: Get a new certificate, no Change addresses', () => {
    const expired = certificate({ notAfter: new Date(Date.now() - DAY).toISOString() });
    expect(sectionState(found(), false, expired)).toMatchObject({ expired: true, get: 'get_new', change: false });
  });

  it('a managed one: the Managed note instead of the device note; an own key due for renewal waits for an unlock', () => {
    const managed = certificate({}, { managed: true });
    expect(sectionState(found({ managed: true }), true, managed)).toMatchObject({ managedNote: true, deviceOnly: false, renewOnUnlock: false });
    const due = certificate({ notAfter: new Date(Date.now() + 10 * DAY).toISOString() });
    expect(sectionState(found(), false, due).renewOnUnlock).toBe(true);
  });
});

describe('text', () => {
  it('names a certificate by its first address and how many more', () => {
    expect(addressSummary(['a@rootiest.org', 'b@rootiest.org', 'c@rootiest.org'])).toEqual({ first: 'a@rootiest.org', more: 2 });
    expect(addressSummary(['a@rootiest.org'])).toEqual({ first: 'a@rootiest.org', more: 0 });
  });

  it('sums up the DNS records in one line, removed ones included, with every address on request', () => {
    const current = certificate({}, {
      addresses: ['a@rootiest.org', 'b@rootiest.org', 'c@rootiest.dev'],
      smimea: { 'a@rootiest.org': 'created', 'b@rootiest.org': 'failed', 'c@rootiest.dev': 'no_zone', 'old@rootiest.org': 'removed' },
    });
    expect(dnsSummary(t, current.rootiest.smimea, current.rootiest.addresses))
      .toBe('1 of 3 addresses published; 1 waits for its domain\'s DNS; 1 couldn\'t be published just now; 1 removed, as it\'s no longer on your certificate');
    expect(dnsSummary(t, { 'a@rootiest.org': 'created' }, ['a@rootiest.org'])).toBe('1 address published, so other mail apps can find it');
    expect(dnsSummary(t, { 'a@rootiest.org': 'created', 'b@rootiest.org': 'unchanged' }, ['a@rootiest.org', 'b@rootiest.org']))
      .toBe('2 addresses published, so other mail apps can find them');
    expect(dnsLines(t, current).map((l) => [l.address, l.tone])).toEqual([
      ['a@rootiest.org', 'muted'], ['b@rootiest.org', 'warning'], ['c@rootiest.dev', 'muted'], ['old@rootiest.org', 'muted'],
    ]);
    expect(dnsLines(t, current)[2].text).toContain('the DNS for rootiest.dev isn\'t published yet');
    expect(dnsLines(t, current)[3].text).toBe('old@rootiest.org: removed, as it\'s no longer on your certificate');
  });

  it('explains each refusal of the service', () => {
    const text = (code: string, addresses: string[] = []) => certificateErrorText(t, new SmimeCertError(400, code, addresses));
    expect(text('rate_limited')).toBe('You\'ve asked for several certificates today. Try again tomorrow.');
    expect(text('no_addresses')).toMatch(/None of your addresses is at a Rootiest domain/);
    expect(text('bad_address', ['x@rootiest.org'])).toBe('These addresses can\'t go on your certificate: x@rootiest.org. Choose again.');
    expect(text('bad_address')).toMatch(/Some of those addresses/);
    expect(text('no_addresses_chosen')).toBe('Choose at least one address.');
    expect(text('too_many_addresses')).toBe('A certificate holds up to 20 addresses. Choose fewer.');
    expect(text('bad_challenge')).toMatch(/didn't accept the request in time/);
    expect(text('key_type')).toMatch(/can't certify this kind of key/);
    expect(text('unauthorized')).toMatch(/Sign in again/);
    expect(text('unreachable')).toMatch(/can't be reached/);
    expect(text('upstream')).toBe('The certificate couldn\'t be made (upstream). Try again later.');
    expect(certificateErrorText(t, new SmimeCertError(502, 'upstream'), 'publish')).toBe('Publishing didn\'t work (upstream). Try again later.');
    expect(certificateErrorText(t, Object.assign(new Error('x'), { code: 'bad_passphrase' }))).toBe('That passphrase is not right.');
  });
});
