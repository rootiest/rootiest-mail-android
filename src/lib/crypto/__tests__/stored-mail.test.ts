// "Also encrypt my stored mail" (rootiest/rootiest-wks#12) against a small
// stand-in for Stalwart 1.2's x:PublicKey and x:AccountSettings, which
// answers as the live server did when checked on a test account: the key's
// fingerprints and expiry are server-set, `headerProtection` defaults to
// `noConfidentiality`, and a selected key cannot be destroyed.
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Key = { id: string; description: string; key: string; fingerprints: string[]; expiresAt: string | null; warnings: string[] };

const { server, member } = vi.hoisted(() => ({
  server: {
    atRest: { '@type': 'Disabled' } as Record<string, unknown>,
    keys: [] as Key[],
    nextId: 1,
    calls: [] as string[],
    // What the server reads from an armored key: "fp:<fingerprint>:<expiry>".
    parse(armored: string) {
      const [, fp, ...exp] = armored.split(':');
      return { fingerprints: [fp.toUpperCase()], expiresAt: exp.join(':') || null };
    },
  },
  member: {
    current: undefined as Record<string, unknown> | undefined,
    all: [] as Record<string, unknown>[],
  },
}));

vi.mock('../../../api/jmap-client', () => ({
  jmapClient: {
    accountId: 'r',
    isConnected: true,
    currentSession: {},
    username: 'sam@example.org',
    serverUrl: 'https://mail.example.org',
    hasAccountCapability: (cap: string) => cap === 'urn:stalwart:jmap',
    async request(calls: [string, Record<string, any>, string][]) {
      return {
        methodResponses: calls.map(([name, args, id]) => {
          server.calls.push(name);
          if (name === 'x:AccountSettings/get') return [name, { list: [{ id: 'singleton', encryptionAtRest: server.atRest }] }, id];
          if (name === 'x:AccountSettings/set') {
            const next = { ...args.update.singleton.encryptionAtRest };
            if (next['@type'] === 'Enabled') {
              if (!server.keys.some((k) => k.id === next.publicKey)) {
                return [name, { notUpdated: { singleton: { type: 'invalidProperties', description: 'The selected public key does not exist.' } } }, id];
              }
              next.headerProtection ??= 'noConfidentiality';
            } else if (next['@type'] !== 'Disabled') {
              return [name, { notUpdated: { singleton: { type: 'invalidPatch', description: 'Invalid @type' } } }, id];
            }
            server.atRest = next;
            return [name, { updated: { singleton: null } }, id];
          }
          if (name === 'x:PublicKey/query') return [name, { ids: server.keys.map((k) => k.id) }, id];
          if (name === 'x:PublicKey/get') return [name, { list: server.keys.filter((k) => args.ids.includes(k.id)) }, id];
          if (name === 'x:PublicKey/set') {
            if (args.create) {
              const [tmp, payload] = Object.entries(args.create as Record<string, { description: string; key: string }>)[0];
              const created = { id: `k${server.nextId++}`, description: payload.description, key: payload.key, warnings: [], ...server.parse(payload.key) };
              server.keys.push(created);
              return [name, { created: { [tmp]: { id: created.id } } }, id];
            }
            if (args.update) {
              const [keyId, patch] = Object.entries(args.update as Record<string, { key: string; description?: string }>)[0];
              const target = server.keys.find((k) => k.id === keyId)!;
              Object.assign(target, patch, server.parse(patch.key));
              return [name, { updated: { [keyId]: null } }, id];
            }
            if (args.destroy) {
              const [keyId] = args.destroy as string[];
              if (server.atRest.publicKey === keyId) return [name, { notDestroyed: { [keyId]: { type: 'objectIsLinked' } } }, id];
              server.keys = server.keys.filter((k) => k.id !== keyId);
              return [name, { destroyed: [keyId] }, id];
            }
          }
          return ['error', { type: 'unknownMethod' }, id];
        }),
      };
    },
  },
}));

vi.mock('../../oauth-native', () => ({
  // A Stalwart 1.0.3+ discovery document: encryption at rest is `Enabled`, no cipher.
  discoverOAuthMetadata: vi.fn(async () => ({ scopes_supported: ['urn:stalwart:oauth:scope:settings'] })),
}));

vi.mock('../keyring', () => ({
  currentRecoveryKey: () => member.current,
  recoveryKeys: () => member.all,
}));

vi.mock('../pgp', () => ({
  inspectKey: async (armored: string) => {
    if (!armored.startsWith('fp:')) throw new Error('Misformed armored text');
    const { fingerprints, expiresAt } = server.parse(armored.trim());
    return { fingerprint: fingerprints[0], expiration: expiresAt };
  },
}));

import {
  addPublicKey,
  encryptStoredMail,
  keepStoredMailKeyCurrent,
  readStoredMail,
  readStoredMailAmong,
  stopEncryptingStoredMail,
  storedMailState,
} from '../stored-mail';

const NOW = Date.parse('2027-01-01T00:00:00Z');
const key = (fingerprint: string, expiration: string | null, extra: Record<string, unknown> = {}) => ({
  kind: 'pgp', id: fingerprint, fingerprint, expiration, hasPrivate: true, recovery: true,
  publicKeyArmored: `fp:${fingerprint}:${expiration ?? ''}`, ...extra,
});

describe('storedMailState', () => {
  const serverKey = (id: string, fp: string, expiresAt: string | null, warnings: string[] = []) => ({
    id, description: '', emailAddresses: [], createdAt: null, expiresAt, fingerprints: [fp], warnings,
  });
  const member = { current: { fingerprint: 'aaaa', expiration: '2029-01-01T00:00:00Z' }, all: ['aaaa', 'bbbb'] };

  it('is off while the setting is Disabled, whatever keys the account has', () => {
    expect(storedMailState({ type: 'Disabled', publicKeyId: null }, [serverKey('k1', 'AAAA', null)], member, NOW).state).toBe('off');
  });

  it('is on with the current key, matching fingerprints in any case and grouping', () => {
    const status = storedMailState({ type: 'Enabled', publicKeyId: 'k1' }, [serverKey('k1', 'AA AA', '2029-01-01T00:00:00Z')], member, NOW);
    expect(status).toEqual({ state: 'on', publicKeyId: 'k1' });
  });

  it('is behind with the replaced key, or with the key before a renewal it missed', () => {
    expect(storedMailState({ type: 'Enabled', publicKeyId: 'k1' }, [serverKey('k1', 'BBBB', '2029-01-01T00:00:00Z')], member, NOW).state).toBe('outdated');
    expect(storedMailState({ type: 'Enabled', publicKeyId: 'k1' }, [serverKey('k1', 'AAAA', '2027-03-01T00:00:00Z')], member, NOW).state).toBe('outdated');
  });

  it('is behind when the server copy expired but the current key was renewed', () => {
    expect(storedMailState({ type: 'Enabled', publicKeyId: 'k1' }, [serverKey('k1', 'AAAA', '2026-12-01T00:00:00Z', ['unusable'])], member, NOW).state).toBe('outdated');
  });

  it('is expired when the member\'s key itself has expired: new mail is stored unencrypted', () => {
    const lapsed = { current: { fingerprint: 'aaaa', expiration: '2026-12-01T00:00:00Z' }, all: ['aaaa'] };
    expect(storedMailState({ type: 'Enabled', publicKeyId: 'k1' }, [serverKey('k1', 'AAAA', '2026-12-01T00:00:00Z')], lapsed, NOW).state).toBe('expired');
  });

  it('leaves a key the member chose by hand alone', () => {
    expect(storedMailState({ type: 'Aes256', publicKeyId: 'k9' }, [serverKey('k9', 'CCCC', null)], member, NOW).state).toBe('other');
    expect(storedMailState({ type: 'Enabled', publicKeyId: 'gone' }, [], member, NOW).state).toBe('other');
  });
});

describe('turning it on and off', () => {
  beforeEach(() => {
    server.atRest = { '@type': 'Disabled' };
    server.keys = [];
    server.calls = [];
    const current = key('aaaa', '2029-12-01T00:00:00Z');
    member.current = current;
    member.all = [current];
  });

  it('uploads the member key and selects it with noConfidentiality, nothing on append or for spam training', async () => {
    await encryptStoredMail();
    expect(server.keys).toHaveLength(1);
    expect(server.keys[0].key).toBe('fp:aaaa:2029-12-01T00:00:00Z');
    expect(server.atRest).toEqual({
      '@type': 'Enabled', publicKey: server.keys[0].id, headerProtection: 'noConfidentiality', encryptOnAppend: false, allowSpamTraining: false,
    });
    expect((await readStoredMail()).state).toBe('on');
  });

  it('reuses the server copy of the same key when turned on again, instead of adding another', async () => {
    await encryptStoredMail();
    await stopEncryptingStoredMail();
    expect(server.atRest).toEqual({ '@type': 'Disabled' });
    expect((await readStoredMail()).state).toBe('off');
    await encryptStoredMail();
    expect(server.keys).toHaveLength(1);
    expect((await readStoredMail()).state).toBe('on');
  });

  it('needs a member key', async () => {
    member.current = undefined;
    await expect(encryptStoredMail()).rejects.toThrow(/Set up encryption first/);
    expect(server.calls).toEqual([]);
  });
});

describe('keeping the server copy current after a renewal or a replacement', () => {
  beforeEach(async () => {
    server.atRest = { '@type': 'Disabled' };
    server.keys = [];
    const current = key('aaaa', '2027-03-01T00:00:00Z');
    member.current = current;
    member.all = [current];
    await encryptStoredMail();
    server.calls = [];
  });

  it('puts the renewed key in place of the selected copy, keeping the account setting', async () => {
    const renewed = key('aaaa', '2030-01-01T00:00:00Z');
    member.current = renewed;
    member.all = [renewed];
    const selected = server.atRest.publicKey;
    expect(await keepStoredMailKeyCurrent(renewed as never)).toBe('updated');
    expect(server.atRest.publicKey).toBe(selected);
    expect(server.keys.find((k) => k.id === selected)?.expiresAt).toBe('2030-01-01T00:00:00Z');
    expect(server.calls).not.toContain('x:AccountSettings/set');
    expect((await readStoredMail()).state).toBe('on');
  });

  it('switches stored mail to the new key after a replacement', async () => {
    const old = { ...(member.current as object), revoked: true };
    const replacement = key('dddd', '2030-01-01T00:00:00Z');
    member.current = replacement;
    member.all = [replacement, old];
    expect((await readStoredMail()).state).toBe('outdated');
    expect(await keepStoredMailKeyCurrent(replacement as never)).toBe('updated');
    expect(server.keys.find((k) => k.id === server.atRest.publicKey)?.fingerprints).toEqual(['DDDD']);
    expect((await readStoredMail()).state).toBe('on');
  });

  it('changes nothing when it is off, already current, or on with another key', async () => {
    expect(await keepStoredMailKeyCurrent(member.current as never)).toBe('unchanged');
    await stopEncryptingStoredMail();
    const renewed = key('aaaa', '2030-01-01T00:00:00Z');
    member.current = renewed;
    member.all = [renewed];
    expect(await keepStoredMailKeyCurrent(renewed as never)).toBe('unchanged');
    server.keys.push({ id: 'k9', description: 'S/MIME', key: 'fp:cccc:', fingerprints: ['CCCC'], expiresAt: null, warnings: [] });
    server.atRest = { '@type': 'Enabled', publicKey: 'k9' };
    expect(await keepStoredMailKeyCurrent(renewed as never)).toBe('unchanged');
    expect(server.keys.find((k) => k.id === 'k9')?.key).toBe('fp:cccc:');
  });

  it('never puts a revoked key on the server', async () => {
    expect(await keepStoredMailKeyCurrent({ ...(member.current as object), revoked: true } as never)).toBe('unchanged');
  });
});

describe('stored mail with an imported key', () => {
  const recovery = key('aaaa', '2029-12-01T00:00:00Z');
  const imported = key('cccc', '2029-12-01T00:00:00Z', { recovery: undefined });
  const among = (...records: unknown[]) => readStoredMailAmong(records as never);

  beforeEach(() => {
    server.atRest = { '@type': 'Disabled' };
    server.keys = [];
    member.current = recovery;
    member.all = [recovery];
  });

  it('turns on with it, with or without a recovery key, and finds which key is in use', async () => {
    expect(await among(recovery, imported)).toEqual({ state: 'off' });
    await encryptStoredMail(imported as never);
    expect(await among(recovery, imported)).toEqual({ state: 'on', record: imported });
    expect(await among(recovery)).toEqual({ state: 'other' });
    member.current = undefined;
    member.all = [];
    expect(await among(imported)).toEqual({ state: 'on', record: imported });
  });

  it('changes from one key to another and keeps the account\'s other options', async () => {
    await encryptStoredMail(imported as never);
    Object.assign(server.atRest, { encryptOnAppend: true, allowSpamTraining: true });
    await encryptStoredMail(recovery as never);
    expect(await among(recovery, imported)).toEqual({ state: 'on', record: recovery });
    expect(server.atRest).toMatchObject({ encryptOnAppend: true, allowSpamTraining: true });
  });

  it('warns when it expires, and updates the server once a renewed copy is here', async () => {
    const lapsed = key('cccc', '2020-01-01T00:00:00Z', { recovery: undefined });
    await encryptStoredMail(lapsed as never);
    expect((await among(recovery, lapsed)).state).toBe('expired');
    expect((await among(recovery, imported)).state).toBe('outdated');
    expect(await keepStoredMailKeyCurrent(imported as never)).toBe('updated');
    expect(await among(recovery, imported)).toEqual({ state: 'on', record: imported });
  });

  it('is on, and keeps the server\'s copy, when only the copy here is from before a renewal', async () => {
    await encryptStoredMail(imported as never);
    const lapsed = key('cccc', '2020-01-01T00:00:00Z', { recovery: undefined });
    expect((await among(lapsed)).state).toBe('on');
    await encryptStoredMail(lapsed as never);
    expect(server.keys).toHaveLength(1);
    expect(server.keys[0].expiresAt).toBe('2029-12-01T00:00:00Z');
  });
});

describe('addPublicKey', () => {
  beforeEach(() => {
    server.atRest = { '@type': 'Disabled' };
    server.keys = [];
    server.nextId = 1;
  });

  it('adds a new key, and takes the same key again where it is, under its new name', async () => {
    expect(await addPublicKey({ description: 'Work', key: 'fp:aaaa:2029-01-01T00:00:00Z' })).toBe('k1');
    expect(await addPublicKey({ description: 'Renewed', key: 'fp:aaaa:2031-01-01T00:00:00Z' })).toBe('k1');
    expect(server.keys).toHaveLength(1);
    expect(server.keys[0]).toMatchObject({ description: 'Renewed', expiresAt: '2031-01-01T00:00:00Z' });
    expect(await addPublicKey({ description: 'Other', key: 'fp:bbbb:' })).toBe('k2');
  });

  it('keeps the server\'s text when the key given is from before a renewal', async () => {
    await addPublicKey({ description: 'Work', key: 'fp:aaaa:2031-01-01T00:00:00Z' });
    await addPublicKey({ description: 'Old copy', key: 'fp:aaaa:2029-01-01T00:00:00Z' });
    expect(server.keys).toHaveLength(1);
    expect(server.keys[0].expiresAt).toBe('2031-01-01T00:00:00Z');
  });

  it('with several copies, updates the one that encrypts stored mail', async () => {
    const copy = { description: '', key: 'fp:aaaa:', fingerprints: ['AAAA'], expiresAt: null, warnings: [] };
    server.keys = [{ id: 'x1', ...copy }, { id: 'x2', ...copy }];
    server.atRest = { '@type': 'Enabled', publicKey: 'x2' };
    expect(await addPublicKey({ description: 'Mine', key: 'fp:aaaa:' })).toBe('x2');
  });

  it('matches a certificate by its text, whatever the line breaks', async () => {
    const id = await addPublicKey({ description: 'Cert', key: 'CERT:cccc\n:' });
    expect(await addPublicKey({ description: 'Cert', key: 'CERT:cccc\r\n:' })).toBe(id);
    expect(server.keys).toHaveLength(1);
  });
});
