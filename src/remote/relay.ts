import { child, type Database, type DatabaseReference, get, goOffline, goOnline, onChildAdded, onChildRemoved, onDisconnect, onValue, ref, remove, set } from 'firebase/database';
import type { Activity } from '../components/agent/WorkLog';
import type { ToolRow, Work } from '../components/agent/turns';
import type { FormField, Level, ModelDto, RemoteReply } from '../lib/types';
import { type AppDelta, type AppInput, AppReader, type AppScreen, AppWriter, packetReader, writePacket } from './app/protocol';
import { type Pair, randomId, seal, unseal } from './pairing';

export type Request =
  | { type: 'ask'; id: string; question: string; choices: string[]; freeform: boolean }
  | { type: 'elicit'; id: string; message: string; source?: string | null; fields: FormField[] }
  | { type: 'permission'; id: string; what: string; details: string; warning: string | null }
  | { type: 'local' };

export interface Preview extends ToolRow {
  command?: string;
  output?: string;
  error?: string;
  progress?: string;
}

export interface Message {
  role: 'user' | 'assistant' | 'notice';
  text: string;
  // Older hosts send just role and text.
  key?: string;
  streaming?: boolean;
  work?: Work<Preview>;
  level?: Level;
  count?: number;
}

export interface Workspace {
  active: number | null;
  tabs: { id: number; kind: 'agent' | 'shell'; title: string; folder: string; status: string; state: string }[];
  folders: { id: number | null; label: string }[];
}

export interface Controls {
  model: string | null;
  effort: string | null;
  models: Pick<ModelDto, 'id' | 'name' | 'efforts' | 'defaultEffort' | 'multiplier'>[];
  canStop: boolean;
}

export type Screen = { workspace?: Workspace } & (
  | { kind: 'shell'; title: string; cols: number; rows: number; screen: string }
  | { kind: 'agent'; title: string; status: string; autoApprove: boolean; messages: Message[]; request?: Request; activity?: Activity; controls?: Controls }
  | { kind: 'home'; title: string; workspace: Workspace }
  | AppScreen
);

export type Input = { target?: number | null } & (
  | { type: 'keys' | 'message'; text: string }
  | { type: 'reply'; id: string; reply: RemoteReply }
  | { type: 'select'; id: number }
  | { type: 'create'; folder: number | null }
  | { type: 'stop' }
  | { type: 'model'; model: string; effort?: string }
  | AppInput
);

export interface PeerView {
  screen(): Screen;
  input(value: unknown): Promise<unknown>;
}

export interface Source {
  /** Each paired device navigates independently of the host and the other devices. */
  open(): PeerView;
  watch(changed: () => void, ended: () => void): () => void;
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const TIMEOUT = 15_000;
// Maximum encoded lengths accepted by database.rules.json.
const MAX_REQUEST = 98_304;
const MAX_RESPONSE = 524_288;
const unavailable = 'The host is unavailable. Check that sharing is on and you used the same account and private link.';
const disconnected = 'Connection lost. Check the host before resending anything.';

// Register server-side removal before publishing. On a clean close also release the
// disconnect hook; removal of the parent may already have removed this slot.
function discard(path: DatabaseReference) {
  return remove(path).then(() => onDisconnect(path).cancel()).catch(() => console.warn('Remote cleanup deferred to Firebase disconnect.'));
}

// Even an idle connection counts towards the plan's limit, so there's one only while something is
// shared or joined. A window can do both at once.
const uses = new WeakMap<Database, number>();
function connect(db: Database) {
  uses.set(db, (uses.get(db) ?? 0) + 1);
  goOnline(db);
  return () => {
    const left = uses.get(db)! - 1;
    uses.set(db, left);
    if (!left) goOffline(db);
  };
}

function clock(db: Database) {
  let offset = 0;
  const off = onValue(ref(db, '.info/serverTimeOffset'), (s) => { offset = s.val() ?? 0; });
  return { now: () => Date.now() + offset, off };
}

type Peer = { ready: boolean; refresh: () => void; close: () => void };

// One request and one replaceable snapshot per connected device, not a command log.
// Each new connection starts with a hello and a fresh host challenge. Neither old
// Firebase writes nor a repeated snapshot can re-run a command.
function servePeer(path: DatabaseReference, pair: Pair, lane: string, source: PeerView, now: () => number, joined: () => void): Peer {
  const challenge = randomId();
  let closed = false;
  let busy = false;
  let ack = 0;
  let error = '';
  let revision = 0;
  let previous = '';
  const desktop = new AppWriter();
  let result: unknown;
  let lastAck = -1;
  let paused = false;
  let lastEpoch = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let writing = false;
  const peer: Peer = {
    ready: false,
    refresh: () => {
      if (closed || !peer.ready) return;
      dirty = true;
      if (!writing && !timer) timer = setTimeout(publish, 120);
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      off();
    },
  };
  const drop = () => {
    if (closed) return;
    peer.close();
    void discard(path);
  };
  async function publish() {
    clearTimeout(timer);
    timer = undefined;
    if (closed) return;
    if (writing) {
      dirty = true;
      return;
    }
    writing = true;
    dirty = false;
    try {
      const screen = source.screen();
      const full = screen.kind === 'app';
      const sending = full ? desktop.encode(screen) : screen;
      if (sending.kind === 'app') {
        if (lastAck === ack && lastEpoch === sending.epoch && paused === !sending.changes && !sending.changes?.length) return;
        lastEpoch = sending.epoch;
        paused = !sending.changes;
        if (paused) result = undefined;
      } else {
        const next = JSON.stringify({ ack, screen });
        if (next === previous) return;
        previous = next;
      }
      lastAck = ack;
      const envelope = { challenge, revision: ++revision, ack, error: paused ? '' : error, result, screen: sending };
      result = undefined;
      let packet = await seal(pair.key, `${lane}/response`, envelope, full);
      if (!full && packet.length > MAX_RESPONSE) packet = await seal(pair.key, `${lane}/response`, 'oversize');
      await writePacket(packet, MAX_RESPONSE, async (part) => {
        if (!closed) await set(child(path, 'response'), part);
      });
    } catch {
      drop();
    } finally {
      writing = false;
      if (dirty) peer.refresh();
    }
  }
  async function receive(packet: string) {
    const request = await unseal(pair.key, `${lane}/request`, packet);
    if (closed) return;
    if (!peer.ready) {
      if (request !== 'hello') return drop();
      peer.ready = true;
      joined();
    } else {
      if (busy || !record(request) || request.challenge !== challenge || request.seq !== ack + 1 ||
          typeof request.at !== 'number' || Math.abs(now() - request.at) > TIMEOUT) return drop();
      busy = true;
      try {
        result = await source.input(request.input);
        error = '';
      } catch (e) {
        result = undefined;
        error = e instanceof Error ? e.message : String(e);
      }
      ack++;
      busy = false;
    }
    await publish();
  }
  const read = packetReader();
  const off = onValue(child(path, 'request'), (s) => {
    if (!s.exists()) return;
    try {
      const packet = read(s.val());
      if (packet) void receive(packet).catch(drop);
    } catch {
      drop();
    }
  }, drop);
  return peer;
}

/** null = offline; otherwise the number of paired devices. A link survives a network interruption, but its outstanding inputs do not. */
export function hostRelay(db: Database, uid: string, pair: Pair, source: Source, status: (count: number | null) => void, end: (reason: string) => void) {
  const release = connect(db);
  const room = ref(db, `remote/${uid}/${pair.room}`);
  const peers = new Map<string, Peer>();
  const time = clock(db);
  const report = () => status([...peers.values()].filter((p) => p.ready).length);
  let generation = 0;
  let stopped = false;
  let listeners: (() => void)[] = [];
  function reset() {
    generation++;
    listeners.forEach((off) => off());
    listeners = [];
    peers.forEach((p) => p.close());
    peers.clear();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    reset();
    unwatch();
    offline();
    time.off();
    void discard(room).then(release);
  }
  function finish(reason: string) {
    if (stopped) return;
    stop();
    end(reason);
  }
  async function online(gen: number) {
    const epoch = randomId();
    const fail = () => {
      if (gen === generation) finish('Firebase refused the relay. Check your sign-in and Realtime Database rules.');
    };
    try {
      await onDisconnect(room).remove();
      if (gen !== generation) return;
      await set(room, { epoch });
      if (gen !== generation) return;
      const clients = child(room, 'peers');
      listeners = [
        onChildAdded(clients, (s) => {
          if (gen !== generation) return;
          const lane = `${uid}/${pair.room}/${epoch}/${s.key}`;
          peers.set(s.key!, servePeer(s.ref, pair, lane, source.open(), time.now, report));
        }, fail),
        onChildRemoved(clients, (s) => {
          if (gen !== generation) return;
          peers.get(s.key!)?.close();
          peers.delete(s.key!);
          report();
        }, fail),
        onValue(child(room, 'epoch'), (s) => {
          if (gen === generation && s.val() !== epoch) finish('The remote share ended.');
        }, fail),
      ];
      report();
    } catch {
      fail();
    }
  }
  const unwatch = source.watch(() => peers.forEach((p) => p.refresh()), () => finish('The shared session closed.'));
  const offline = onValue(ref(db, '.info/connected'), (s) => {
    if (stopped) return;
    reset();
    if (s.val()) void online(generation);
    else status(null);
  });
  return stop;
}

export interface Client {
  send(input: Input): Promise<unknown>;
  close(): void;
}

export function joinRelay(db: Database, uid: string, pair: Pair, render: (screen: Screen) => void, end: (reason: string, interrupted?: boolean) => void): Client {
  const release = connect(db);
  const room = ref(db, `remote/${uid}/${pair.room}`);
  const peer = child(room, `peers/${randomId()}`);
  const time = clock(db);
  let closed = false;
  let connected = false;
  let challenge = '';
  let lane = '';
  let seq = 0;
  let revision = 0;
  const desktop = new AppReader();
  let pending: { resolve: (result: unknown) => void; reject: (e: Error) => void } | undefined;
  let unwatch: (() => void) | undefined;
  let timer = setTimeout(() => finish(unavailable, true), TIMEOUT);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    unwatch?.();
    offline();
    time.off();
    pending?.reject(new Error(disconnected));
    if (lane) void discard(peer).then(release);
    else release();
  }
  function finish(reason: string, interrupted = false) {
    if (closed) return;
    close();
    end(reason, interrupted);
  }
  async function receive(packet: string) {
    const value = await unseal(pair.key, `${lane}/response`, packet);
    if (closed) return;
    if (value === 'oversize') return finish('The host view is too large to relay. Reduce the terminal size or the number of open sessions, then reconnect.');
    if (!record(value) || typeof value.challenge !== 'string' || typeof value.revision !== 'number' || !record(value.screen) ||
        (value.screen.kind !== 'agent' && value.screen.kind !== 'shell' && value.screen.kind !== 'home' && value.screen.kind !== 'app')) return finish(unavailable);
    if (value.revision <= revision) return;
    revision = value.revision;
    if (!challenge) {
      clearTimeout(timer);
      challenge = value.challenge;
    } else if (value.challenge !== challenge) return finish(disconnected);
    const screen = value.screen.kind === 'app' ? desktop.decode(value.screen as AppDelta, revision) : value.screen as Screen;
    // As with the desktop core, the view changes before the action resolves.
    render(screen);
    if (pending && value.ack === seq) {
      clearTimeout(timer);
      if (value.error) pending.reject(new Error(String(value.error)));
      else pending.resolve(value.result);
      pending = undefined;
    }
  }
  async function start() {
    const epoch = (await get(child(room, 'epoch'))).val();
    if (closed) return;
    if (typeof epoch !== 'string') return finish(unavailable);
    lane = `${uid}/${pair.room}/${epoch}/${peer.key}`;
    const request = await seal(pair.key, `${lane}/request`, 'hello');
    if (closed) return;
    await onDisconnect(peer).remove();
    if (closed) return;
    const hello = set(peer, { epoch, request });
    let last: string | undefined;
    const read = packetReader();
    let incoming = Promise.resolve();
    unwatch = onValue(peer, (s) => {
      if (!s.exists()) return finish(challenge ? 'The share ended.' : unavailable);
      const packet = s.child('response').val();
      if (packet && packet !== last) {
        last = packet;
        // Decryption and decompression can complete out of order. Apply each
        // delta before decoding the next, including the initial snapshot.
        incoming = incoming.then(async () => {
          if (closed) return;
          const complete = read(packet);
          if (complete) await receive(complete);
        }).catch(() => finish(challenge ? disconnected : unavailable));
      }
    }, () => finish(unavailable));
    await hello;
  }
  const offline = onValue(ref(db, '.info/connected'), (s) => {
    if (closed) return;
    if (!s.val()) {
      if (connected) finish(disconnected, true);
    } else if (!connected) {
      connected = true;
      void start().catch(() => finish(unavailable));
    }
  });
  return {
    close,
    send(input) {
      if (closed || !challenge) return Promise.reject(new Error(disconnected));
      if (pending) return Promise.reject(new Error('Wait for the previous input.'));
      return new Promise<unknown>((resolve, reject) => {
        pending = { resolve, reject };
        const full = input.type === 'app';
        timer = setTimeout(() => finish(disconnected, true), full ? 60_000 : TIMEOUT);
        void seal(pair.key, `${lane}/request`, { challenge, seq: ++seq, at: time.now(), input }, full)
          .then((packet) => {
            if (closed) return;
            if (!full && packet.length > MAX_REQUEST) {
              clearTimeout(timer);
              pending = undefined;
              seq--;
              reject(new Error('The response is too long. Shorten it or answer on the host.'));
              return;
            }
            return writePacket(packet, MAX_REQUEST, async (part) => {
              if (!closed) await set(child(peer, 'request'), part);
            });
          })
          .catch(() => finish(disconnected));
      });
    },
  };
}
