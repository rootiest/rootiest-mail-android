#!/usr/bin/env node
// node scripts/calendar-interop.mjs [--write] [--plugin DIR]
//
// Calendar encryption (#95) against the webmail's Encryption plugin
// (rootiest-encryption-plugin, src/calendar/ and src/rootiest/calendar-key.ts),
// with both clients' own code: the plugin's is bundled from its checkout (DIR,
// by default ../rootiest-encryption-plugin, with its dependencies installed),
// the app's from src/lib/crypto/calendar/.
//
// - Always: the app seals a calendar key and encrypts events (fully, and
//   with reminders kept readable), and the plugin's load path and its
//   onFetchingEvents open them; the plugin seals and encrypts, and the app
//   opens. The repeating-event dates of both are compared for a set of rules.
// - --write: also (re)writes the fixtures the app's tests read
//   (src/lib/crypto/calendar/__tests__/fixtures/plugin-vectors.json): a test
//   key, and a calendar key, events and repetition dates made by the
//   plugin's code. Nothing in them belongs to a real person.
//
// Exits 1 when the two disagree.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const write = args.includes('--write');
const pluginArg = args.indexOf('--plugin');
const PLUGIN = path.resolve(ROOT, pluginArg >= 0 ? args[pluginArg + 1] : '../rootiest-encryption-plugin');
const FIXTURES = path.join(ROOT, 'src/lib/crypto/calendar/__tests__/fixtures/plugin-vectors.json');

const requirePlugin = createRequire(path.join(PLUGIN, 'package.json'));
const { build } = requirePlugin('esbuild');

// The plugin's session bus, as its tests set it up.
const NativeChannel = globalThis.BroadcastChannel;
globalThis.BroadcastChannel = class extends NativeChannel {
  constructor(name) { super(name); this.unref?.(); }
};
globalThis.parent = { frames: [globalThis] };

const outDir = path.join(PLUGIN, 'node_modules/.cache/app-calendar-interop');
await mkdir(outDir, { recursive: true });

async function bundle(name, contents, resolveDir, extra = {}) {
  const outfile = path.join(outDir, `${name}.mjs`);
  await build({
    stdin: { contents, resolveDir, loader: 'ts' },
    bundle: true,
    outfile,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
    external: ['openpgp', 'hash-wasm', '@scure/bip39'],
    ...extra,
  });
  return import(pathToFileURL(outfile).href);
}

const plugin = await bundle('plugin', [
  "export * from './src/rootiest/calendar-key.ts';",
  "export { decryptString, encryptString } from './src/calendar/crypto/encrypt.ts';",
  "export { encryptCalendarEvent } from './src/calendar/hooks/onCreatingEvent.ts';",
  "export { onFetchingEvents } from './src/calendar/hooks/onFetchingEvents.ts';",
  "export { broadcastLockKey } from './src/calendar/crypto/broadcastChannel.ts';",
  "export { expandRecurrence } from './src/calendar/expand.ts';",
  "export * as openpgp from 'openpgp';",
].join('\n'), PLUGIN, {
  alias: { '@plugin-host': path.join(PLUGIN, 'test/stubs/plugin-host.mjs') },
  plugins: [{
    name: 'storage-stub',
    setup(b) {
      b.onResolve({ filter: /\/storage\.ts$/ }, () => ({ path: path.join(PLUGIN, 'test/stubs/storage.mjs') }));
    },
  }],
});
const stub = globalThis.__pluginHostStub;
// One openpgp for both, so a key made here is one either side takes.
const { openpgp } = plugin;

// The app's code, with openpgp loaded as the plugin's checkout has it.
const app = await bundle('app', [
  "export * from './src/lib/crypto/calendar/event-crypto.ts';",
  "export * from './src/lib/crypto/calendar/calendar-key.ts';",
  "export { expandRecurrence, occurrenceCopies } from './src/lib/crypto/calendar/expand.ts';",
].join('\n'), ROOT, {
  plugins: [{
    name: 'openpgp-module',
    setup(b) {
      b.onResolve({ filter: /\/openpgp-module$/ }, () => ({ path: 'openpgp-module', namespace: 'interop' }));
      b.onLoad({ filter: /.*/, namespace: 'interop' }, () => ({
        contents: "import * as openpgp from 'openpgp'; export const loadOpenPgp = async () => openpgp;",
        loader: 'js',
      }));
    },
  }],
});

const ACCOUNT = 'sam@mail.example';
const EVENT = {
  uid: 'interop-1',
  title: 'Dentist',
  description: 'Bring the form',
  start: '2027-03-17T09:30:00',
  duration: 'PT1H',
  timeZone: 'Europe/Paris',
  showWithoutTime: false,
  calendarIds: { c1: true },
  keywords: { work: true },
  locations: { l1: { '@type': 'Location', name: 'Rue de Rivoli 1' } },
  participants: { p: { '@type': 'Participant', email: 'dr@example.org', name: 'Dr Example' } },
};
const WITH_REMINDER = { ...EVENT, title: 'Train', alerts: { a: { '@type': 'Alert', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' } } } };
const RULES = [
  { name: 'daily, no end', event: { start: '2027-01-01T10:00:00', recurrenceRules: [{ frequency: 'daily', interval: 1, count: null, until: null }] } },
  { name: 'weekly on Monday and Thursday, 10 times', event: { start: '2027-01-04T08:00:00', recurrenceRules: [{ frequency: 'weekly', interval: 1, byDay: [{ day: 'mo' }, { day: 'th' }], count: 10, until: null }] } },
  { name: 'every two weeks until a date', event: { start: '2027-02-02T18:30:00', recurrenceRules: [{ frequency: 'weekly', interval: 2, count: null, until: '2027-06-30' }] } },
  { name: 'monthly on the 31st', event: { start: '2027-01-31T12:00:00', recurrenceRules: [{ frequency: 'monthly', interval: 1, count: 12, until: null }] } },
  { name: 'monthly on the last Friday', event: { start: '2027-01-29T09:00:00', recurrenceRules: [{ frequency: 'monthly', interval: 1, byDay: [{ day: 'fr', nthOfPeriod: -1 }], count: 8, until: null }] } },
  { name: 'yearly, all day, from 29 February', event: { start: '2028-02-29', showWithoutTime: true, recurrenceRules: [{ frequency: 'yearly', interval: 1, count: 5, until: null }] } },
];

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok    ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message.split('\n').join('\n      ') : err}`);
  }
}

// The member's key: the fixtures' when they exist (so --write keeps it), else a new one.
let fixture = null;
try {
  fixture = JSON.parse(await readFile(FIXTURES, 'utf8'));
} catch {
  fixture = null;
}
let privateKey;
if (fixture && !write) {
  privateKey = await openpgp.readPrivateKey({ armoredKey: fixture.key.private });
} else {
  ({ privateKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519', userIDs: [{ name: 'Sam Example', email: ACCOUNT }], format: 'object' }));
}
const publicKey = privateKey.toPublic().armor();

/** The plugin's session reading `message` from a stand-in server. */
function pluginServer(message) {
  stub.accounts = [{ id: ACCOUNT, isActive: true, username: 'sam' }];
  stub.settings = {};
  stub.alerts = [];
  plugin.broadcastLockKey();
  plugin.setCalendarKeyDeps({
    currentAccount: async () => ACCOUNT,
    encryptTo: async () => [publicKey],
    unlockedKeys: async () => [privateKey],
    legacyEnvelope: async () => null,
    fetch: async () => ({ message, updated: '2027-01-01T00:00:00Z' }),
    store: async () => { throw new Error('the plugin should not store anything here'); },
  });
}

// ── the app writes, the plugin reads ──

const appPayload = app.newCalendarKeyPayload();
const appSealed = await app.sealCalendarKey(appPayload, [publicKey]);
const appKey = await app.importCalendarKey(appPayload);
const appFull = await app.encryptCalendarEvent(EVENT, appKey);
const appClear = await app.encryptCalendarEvent(WITH_REMINDER, appKey, { keepClear: true });

await check('the plugin opens the calendar key the app sealed', async () => {
  const opened = await plugin.openCalendarKey(appSealed, [privateKey]);
  assert.deepEqual(opened, appPayload);
});

await check('the plugin decrypts the events the app encrypted', async () => {
  pluginServer(appSealed);
  const [full, clear] = await plugin.onFetchingEvents([
    { ...appFull, id: 'e1', accountName: 'sam' },
    { ...appClear, id: 'e2', accountName: 'sam' },
  ]);
  assert.equal(stub.alerts.length, 0, 'the plugin could not open them');
  for (const [got, want] of [[full, EVENT], [clear, WITH_REMINDER]]) {
    for (const field of ['title', 'description', 'start', 'duration', 'timeZone', 'keywords', 'locations', 'participants']) {
      assert.deepEqual(got[field], want[field], field);
    }
  }
  assert.equal(appFull.title, 'Encrypted');
  assert.equal(appFull.start, '2027-03-01T00:00:00');
  assert.equal(appClear.title, 'Train');
});

// ── the plugin writes, the app reads ──

const pluginPayload = await plugin.newCalendarKeyPayload();
const pluginSealed = await plugin.sealCalendarKey(pluginPayload, [publicKey]);
const pluginKeys = await plugin.importCalendarKeys(pluginPayload);
const pluginFull = await plugin.encryptCalendarEvent({ ...EVENT }, pluginKeys.dekAes);
const pluginClear = await plugin.encryptCalendarEvent({ ...WITH_REMINDER }, pluginKeys.dekAes, { keepClear: true });

await check('the app opens the calendar key the plugin sealed', async () => {
  assert.deepEqual(await app.openCalendarKey(pluginSealed, [privateKey]), pluginPayload);
});

await check('the app decrypts the events the plugin encrypted', async () => {
  const key = await app.importCalendarKey(await app.openCalendarKey(pluginSealed, [privateKey]));
  const full = await app.decryptCalendarEvent({ ...pluginFull, id: 'e1' }, key);
  const clear = await app.decryptCalendarEvent({ ...pluginClear, id: 'e2' }, key);
  for (const [got, want] of [[full, EVENT], [clear, WITH_REMINDER]]) {
    for (const field of ['title', 'description', 'start', 'duration', 'timeZone', 'keywords', 'locations', 'participants']) {
      assert.deepEqual(got[field], want[field], field);
    }
  }
});

await check('both put the same fields on the server', async () => {
  const strip = (e) => ({ ...e, description: '<payload>' });
  assert.deepEqual(strip(appFull), strip(pluginFull));
  assert.deepEqual(strip(appClear), strip(pluginClear));
});

await check('both encrypt the same payload', async () => {
  const appPlain = JSON.parse(await plugin.decryptString(appFull.description, appKey));
  const pluginPlain = JSON.parse(await plugin.decryptString(pluginFull.description, pluginKeys.dekAes));
  assert.deepEqual(Object.keys(appPlain), Object.keys(pluginPlain));
  assert.deepEqual(appPlain, pluginPlain);
});

await check('both repeat events on the same dates', async () => {
  for (const { name, event } of RULES) {
    assert.deepEqual(app.expandRecurrence(event), plugin.expandRecurrence(event), name);
  }
});

if (write) {
  const vectors = {
    comment: 'Made by scripts/calendar-interop.mjs --write with the code of rootiest-encryption-plugin (src/rootiest/calendar-key.ts, src/calendar/). Test data only.',
    key: { private: privateKey.armor(), public: publicKey },
    calendarKey: { payload: pluginPayload, message: pluginSealed },
    events: {
      input: EVENT,
      withReminder: WITH_REMINDER,
      encrypted: pluginFull,
      encryptedWithReminder: pluginClear,
    },
    repetitions: RULES.map(({ name, event }) => ({ name, event, dates: plugin.expandRecurrence(event) })),
  };
  await mkdir(path.dirname(FIXTURES), { recursive: true });
  await writeFile(FIXTURES, JSON.stringify(vectors, null, 2) + '\n');
  console.log(`wrote ${path.relative(ROOT, FIXTURES)}`);
}

if (failures) {
  console.log(`${failures} check(s) failed`);
  process.exit(1);
}
process.exit(0);
