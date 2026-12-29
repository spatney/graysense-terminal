import { useMemo } from 'react';
import { create } from 'zustand';
import { tryAct } from './api';
import { plain } from './missions';
import { openOverlay, toast, useUi } from './store';
import type { MissionDto } from './types';

type Text = Pick<MissionDto, 'title' | 'notes'>;

/** What's been written in a mission, until the core says so too. */
interface Written {
  /** The mission as it was before. */
  was: MissionDto;
  /** The fields written in, as they are now. */
  text: Partial<Text>;
  /** What was sent to the core of it, the latest last. */
  sent: Text[];
  /** When the core had all of it (Unix ms; 0: it doesn't yet). */
  saved: number;
}

/** It's saved this often while it's being written (ms)... */
const EVERY = 500;
/** ...tried again this often while it can't be... */
const RETRY = 5000;
/** ...and shows over what the core says for this long after: a phone hears back before it hears of the change. */
const SETTLE = 3000;
/** How much of what was sent is remembered. */
const SENT = 20;

/** Missions whose text the core is changing: anything written in them meanwhile would go over it. */
const changing = new Set<number>();

/** A text as a number, the same as the core makes of it (`text_key` in missions.rs). */
export function textKey(text: string): number {
  let key = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) key = Math.imul(key ^ text.charCodeAt(i), 0x01000193);
  return key >>> 0;
}

const useWritten = create<{ all: Map<number, Written> }>(() => ({ all: new Map() }));
const written = () => useWritten.getState().all;
let timer: number | undefined;
let saving: Promise<void> | undefined;
let failing = false;
/** What you're being asked about (see `save`). */
let asking: Written | undefined;

function put(id: number, w: Written | null) {
  const all = new Map(written());
  if (w) all.set(id, w);
  else all.delete(id);
  useWritten.setState({ all });
}

// The id alone won't do: a phone can be on another PC by now, where it's another mission's.
const same = (m: MissionDto, w: Written) => m.id === w.was.id && m.created === w.was.created;
const over = (m: MissionDto, w: Written | undefined): MissionDto => (w && same(m, w) ? { ...m, ...w.text } : m);
const fields = (w: Written) => Object.keys(w.text) as (keyof Text)[];
const says = (m: MissionDto, w: Written) => fields(w).every((f) => m[f] === w.text[f]);
/** Someone else wrote there: it says neither what it did before nor anything that was sent. */
const changed = (m: MissionDto, w: Written) => fields(w).some((f) => ![w.was, w.text, ...w.sent].some((x) => x[f] === m[f]));

/** The missions as they've been written, also before the core has it all. */
export function useMissions(): MissionDto[] {
  const missions = useUi((s) => s.missions);
  const all = useWritten((s) => s.all);
  return useMemo(() => (all.size ? missions.map((m) => over(m, all.get(m.id))) : missions), [missions, all]);
}

/** Write in a mission. It shows at once, and is saved in a moment: there may be more to come. */
export function writeMission(m: MissionDto, change: Partial<Text> | ((now: Text) => Partial<Text>)) {
  if (changing.has(m.id)) return;
  const now = useUi.getState().missions.find((x) => x.id === m.id && x.created === m.created) ?? m;
  const before = written().get(m.id);
  const w = before && same(now, before) ? before : { was: now, text: {}, sent: [], saved: 0 };
  put(m.id, { ...w, saved: 0, text: { ...w.text, ...(typeof change === 'function' ? change(over(now, w)) : change) } });
  timer ??= window.setTimeout(() => void saveMissions(), EVERY);
}

const unsaved = () => [...written().values()].find((w) => !w.saved);

/**
 * Save what was written and isn't yet. Says whether the core has all of mission `id`'s: an agent
 * that starts on it gets what the core has.
 */
export async function saveMissions(id?: number): Promise<boolean> {
  // What you're being asked about may be yours still.
  const has = () => id != null && asking?.was.id !== id && (written().get(id)?.saved ?? 1) > 0;
  window.clearTimeout(timer);
  timer = undefined;
  if (!saving && unsaved()) saving = saveAll();
  if (saving && !has()) await saving;
  return id == null || has();
}

/** When the page has it that `when`, or a while later all the same. */
const until = (when: () => boolean) =>
  new Promise<void>((done) => {
    const end = () => {
      off();
      window.clearTimeout(late);
      done();
    };
    const off = useUi.subscribe(() => when() && end());
    const late = window.setTimeout(end, SETTLE);
    if (when()) end();
  });

/**
 * Have the core change what missions say, once it has all that was written in them. Nothing can be
 * written in them until the page shows the change (`shown`). Undefined: nothing was changed.
 */
export async function changeMissions<T>(ids: number[], change: () => Promise<T | undefined>, shown: () => boolean): Promise<T | undefined> {
  // A second tap, before the first is answered.
  if (ids.some((id) => changing.has(id))) return undefined;
  ids.forEach((id) => changing.add(id));
  try {
    const saved = await Promise.all(ids.map((id) => saveMissions(id)));
    const result = saved.every(Boolean) ? await change() : undefined;
    if (result === undefined) return undefined;
    await until(shown);
    // What was written is in what they say now, or they're gone.
    ids.forEach((id) => put(id, null));
    return result;
  } finally {
    ids.forEach((id) => changing.delete(id));
  }
}

/** One at a time and always the latest, or they'd pile up on a slow connection. */
async function saveAll() {
  for (let w = unsaved(); w && (await save(w)); w = unsaved());
  saving = undefined;
}

/** Later, then. */
function again() {
  timer ??= window.setTimeout(() => void saveMissions(), RETRY);
  return false;
}

/** Send the core what was written. Says whether to go on with what else there is. */
async function save(w: Written): Promise<boolean> {
  const { ready, missions, overlay } = useUi.getState();
  const id = w.was.id;
  const m = missions.find((x) => same(x, w));
  const name = w.text.title ?? w.was.title;
  if (ready && !m) {
    put(id, null);
    toast('warn', `Your last changes to “${name}” weren’t saved: it isn’t on the board anymore.`);
    return true;
  }
  if (m && changed(m, w)) {
    // Which is right? Only you know, and it can wait for what else is open.
    if (overlay) return again();
    put(id, null);
    openOverlay({
      kind: 'confirm',
      title: `Use what you wrote in “${name}”?`,
      body: `It was changed elsewhere before this could be saved. You wrote: “${plain(w.text.notes ?? name).slice(-160)}”`,
      confirm: 'Use mine',
      onConfirm: () => writeMission(m, w.text),
    });
    asking = w;
    return true;
  }
  let done: false | null;
  try {
    if (!m) throw new Error('Not connected to Graysense.');
    const { title, notes } = over(m, w);
    const sent = [...w.sent, { title, notes }].slice(-SENT);
    put(id, { ...w, sent });
    const known = (f: keyof Text) => [...new Set([w.was, m, ...sent].map((x) => textKey(x[f])))];
    done = await tryAct({ type: 'missionEdit', id, title, notes, over: Object.fromEntries(fields(w).map((f) => [f, known(f)])) });
  } catch (e) {
    if (!failing) toast('error', `“${name}” isn’t saved yet: ${e}`);
    failing = true;
    return again();
  }
  if (done === false) {
    // It says something else by now, or is gone, and the page is about to hear of that.
    failing = false;
    await until(() => {
      const now = useUi.getState().missions.find((x) => same(x, w));
      return !now || changed(now, w);
    });
    return true;
  }
  const now = written().get(id);
  // There can be more of it by now.
  if (now) put(id, { ...now, saved: now.text === w.text ? Date.now() : 0 });
  if (failing) toast('ok', 'Your changes are saved');
  failing = false;
  window.setTimeout(settle, SETTLE + 100);
  return true;
}

/** What the core says too by now, or was changed there since, needn't show over it. */
function settle() {
  const { ready, missions } = useUi.getState();
  if (!ready) return;
  const left = [...written()].filter(([, w]) => {
    if (!w.saved || Date.now() - w.saved < SETTLE) return true;
    const m = missions.find((x) => same(x, w));
    return !!m && !says(m, w) && !changed(m, w);
  });
  if (left.length < written().size) useWritten.setState({ all: new Map(left) });
}

useUi.subscribe((s, prev) => {
  if (asking && s.overlay !== prev.overlay) {
    // The connection was lost before you answered: you're asked again once it's back.
    if (!s.ready) put(asking.was.id, asking);
    asking = undefined;
  }
  if (s.missions !== prev.missions) settle();
  // A phone is back with its PC.
  if (s.ready && !prev.ready) void saveMissions();
});
