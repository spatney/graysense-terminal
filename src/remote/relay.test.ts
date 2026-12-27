// @vitest-environment node
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectDatabaseEmulator, type Database, get, getDatabase, goOffline, goOnline, onValue, ref, set } from 'firebase/database';
import { afterEach, expect, it, vi } from 'vitest';
import { newLink, type Pair, randomId, readLink, seal, unseal } from './pairing';
import { hostRelay, joinRelay, type Screen, type Source } from './relay';
import { useUi } from '../lib/store';
import type { AppDto, Settings } from '../lib/types';
import { appSource } from './app/host';

const base = 'https://demo-graysense.web.app/';

it('keeps the secret in the fragment and binds each encrypted packet to its connection and direction', async () => {
  const link = newLink(base);
  expect(link.split('#')[0]).toBe(base);
  const pair = await readLink(base, link);
  const other = await readLink(base, newLink(base));
  await expect(readLink(base, `https://example.com/${link}`)).rejects.toThrow();
  const input = { text: 'echo hello\r' };
  const packet = await seal(pair.key, 'peer/request', input);
  expect(await unseal(pair.key, 'peer/request', packet)).toEqual(input);
  await expect(unseal(other.key, 'peer/request', packet)).rejects.toThrow();
  await expect(unseal(pair.key, 'peer/response', packet)).rejects.toThrow();
  await expect(unseal(pair.key, 'new/request', packet)).rejects.toThrow();
});

const apps: FirebaseApp[] = [];
function device(uid: string, verified = true, provider: 'google.com' | 'password' = 'google.com') {
  const projectId = 'demo-graysense';
  const app = initializeApp({ projectId }, randomId());
  apps.push(app);
  const db = getDatabase(app);
  connectDatabaseEmulator(db, '127.0.0.1', 9000, {
    mockUserToken: { sub: uid, email_verified: verified, firebase: { sign_in_provider: provider, identities: {} } },
  });
  return db;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map(deleteApp));
});

// Run with firebase emulators:exec --project demo-graysense --only database.
it.runIf(process.env.FIREBASE_DATABASE_EMULATOR_HOST === '127.0.0.1:9000')('relays only live, paired input, streams output and revokes access', async () => {
  const uid = randomId();
  const host = device(uid);
  const remote = device(uid);
  const pair = await readLink(base, newLink(base));
  const path = `remote/${uid}/${pair.room}`;
  const screen: Screen = { kind: 'shell', title: 'Test', cols: 80, rows: 24, screen: 'ready' };
  let refresh = () => {};
  const input = vi.fn(async () => {});
  const source: Source = {
    open: () => ({ screen: () => screen, input }),
    watch: (changed) => { refresh = changed; return () => {}; },
  };
  const status = vi.fn();
  const stop = hostRelay(host, uid, pair, source, status, vi.fn());
  const render = vi.fn();
  const end = vi.fn();
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
  await wait(() => expect(status).toHaveBeenLastCalledWith(0));
  await expect(get(ref(remote, `remote/${uid}`))).rejects.toThrow();
  await expect(get(ref(device(randomId()), path))).rejects.toThrow();
  await expect(get(ref(device(uid, false), path))).rejects.toThrow();
  const retired = ref(device(uid, true, 'password'), path);
  await expect(get(retired)).rejects.toThrow();
  await expect(set(retired, null)).rejects.toThrow();
  await expect(set(ref(remote, `${path}/extra`), 'x')).rejects.toThrow();
  const wrong = await readLink(base, newLink(base));
  const rejected = vi.fn();
  joinRelay(remote, uid, { room: pair.room, key: wrong.key }, render, rejected);
  await wait(() => expect(rejected).toHaveBeenCalled());
  expect(render).not.toHaveBeenCalled();
  const client = joinRelay(remote, uid, pair, render, end);
  await wait(() => expect(render).toHaveBeenCalledWith(screen));
  expect(status).toHaveBeenLastCalledWith(1);
  await expect(client.send({ type: 'message', text: 'x'.repeat(100_000) })).rejects.toThrow('too long');
  await client.send({ type: 'keys', text: 'echo welcome\r' });
  expect(input).toHaveBeenCalledExactlyOnceWith({ type: 'keys', text: 'echo welcome\r' });
  screen.screen = 'welcome';
  refresh();
  await wait(() => expect(render).toHaveBeenLastCalledWith(screen));
  const room = (await get(ref(remote, path))).val();
  expect(JSON.stringify(room)).not.toContain('welcome');
  const [slot, captured] = Object.entries<{ request: string }>(room.peers)[0];
  await client.send({ type: 'keys', text: '\x03' });
  await set(ref(remote, `${path}/peers/${slot}/request`), captured.request);
  await wait(() => expect(end).toHaveBeenCalled());
  expect(input).toHaveBeenCalledTimes(2);
  await wait(() => expect(status).toHaveBeenLastCalledWith(0));
  const drop = vi.fn();
  joinRelay(remote, uid, pair, render, drop);
  await wait(() => expect(status).toHaveBeenLastCalledWith(1));
  goOffline(host);
  await wait(() => expect(status).toHaveBeenLastCalledWith(null));
  await wait(() => expect(drop).toHaveBeenCalled());
  goOnline(host);
  await wait(() => expect(status).toHaveBeenLastCalledWith(0));
  end.mockClear();
  const again = joinRelay(remote, uid, pair, render, end);
  await wait(() => expect(status).toHaveBeenLastCalledWith(1));
  stop();
  await wait(() => expect(end).toHaveBeenCalled());
  await expect(again.send({ type: 'keys', text: 'stale' })).rejects.toThrow();
  expect((await get(ref(device(uid), path))).exists()).toBe(false);
  expect(input).toHaveBeenCalledTimes(2);
}, 30_000);

it.runIf(process.env.FIREBASE_DATABASE_EMULATOR_HOST === '127.0.0.1:9000')('holds a connection only while something is shared or joined, and one window can do both', async () => {
  const uid = randomId();
  const [here, there, phone] = [device(uid), device(uid), device(uid)];
  const [mine, theirs, next] = await Promise.all([1, 2, 3].map(() => readLink(base, newLink(base))));
  const online = [here, there, phone].map((db) => {
    const seen = vi.fn();
    onValue(ref(db, '.info/connected'), (s) => seen(s.val()));
    return seen;
  });
  const source: Source = { open: () => ({ screen: () => ({ kind: 'shell', title: '', cols: 80, rows: 24, screen: '' }), input: async () => {} }), watch: () => () => {} };
  const share = (db: Database, pair: Pair) => {
    const status = vi.fn();
    return { status, stop: hostRelay(db, uid, pair, source, status, vi.fn()) };
  };
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
  const settle = () => new Promise((r) => setTimeout(r, 300));
  const mineShared = share(here, mine);
  const theirsShared = share(there, theirs);
  await wait(() => expect(theirsShared.status).toHaveBeenLastCalledWith(0));
  const visit = joinRelay(here, uid, theirs, vi.fn(), vi.fn());
  await wait(() => expect(theirsShared.status).toHaveBeenLastCalledWith(1));
  // Leaving the other PC doesn't cut off what this one shares.
  visit.close();
  await wait(() => expect(theirsShared.status).toHaveBeenLastCalledWith(0));
  await settle();
  expect(online[0]).toHaveBeenLastCalledWith(true);
  const guest = joinRelay(phone, uid, mine, vi.fn(), vi.fn());
  await wait(() => expect(mineShared.status).toHaveBeenLastCalledWith(1));
  guest.close();
  theirsShared.stop();
  await wait(() => [online[1], online[2]].forEach((o) => expect(o).toHaveBeenLastCalledWith(false)));
  // Stopping and sharing again at once stays connected, and the old link is gone.
  mineShared.stop();
  const again = share(here, next);
  await wait(() => expect(again.status).toHaveBeenLastCalledWith(0));
  await settle();
  expect(online[0]).toHaveBeenLastCalledWith(true);
  expect((await get(ref(here, `remote/${uid}/${mine.room}`))).exists()).toBe(false);
  again.stop();
  await wait(() => expect(online[0]).toHaveBeenLastCalledWith(false));
}, 30_000);

it.runIf(process.env.FIREBASE_DATABASE_EMULATOR_HOST === '127.0.0.1:9000')('delivers a multi-packet full app, typed results, incremental updates and a fresh view after pause', async () => {
  const uid = randomId();
  const pair = await readLink(base, newLink(base));
  const text = Array.from({ length: 140 }, () => randomId(4096)).join('');
  useUi.setState({ ready: true, app: { focused: null, split: [] } as Partial<AppDto> as AppDto, settings: {} as Settings, drafts: { 0: text } });
  const source = appSource();
  const status = vi.fn();
  const stop = hostRelay(device(uid), uid, pair, {
    ...source,
    open() {
      const view = source.open();
      return { ...view, input: async (value) => { await view.input(value); return 27; } };
    },
  }, status, vi.fn());
  let active: Screen | undefined;
  const wait = (check: () => void) => vi.waitFor(check, { timeout: 8000 });
  await wait(() => expect(status).toHaveBeenLastCalledWith(0));
  const client = joinRelay(device(uid), uid, pair, (s) => { active = s; }, vi.fn());
  const content = () => active?.kind === 'app' ? active.state?.drafts[0] : undefined;
  try {
    await wait(() => expect(content()?.length).toBe(text.length));
    if (active?.kind !== 'app') throw new Error('Expected app');
    const result = await client.send({ type: 'app', epoch: active.epoch, call: { kind: 'ui', changes: [{ key: 'drafts', bay: 0, before: text, value: 'typed' }] } });
    expect(result).toBe(27);
    expect(content()).toBe('typed');
    useUi.setState({ overlay: { kind: 'setup' } });
    await wait(() => expect(content()).toBeUndefined());
    useUi.setState({ overlay: null, drafts: { 0: 'back on host' } });
    await wait(() => expect(content()).toBe('back on host'));
  } finally {
    client.close();
    stop();
    useUi.setState(useUi.getInitialState(), true);
  }
}, 30_000);
