import { baseName, pathKey } from './format';
import type { MissionDto, MissionStatus, OrganizerReport } from './types';

/** The board's columns, left to right: the way a mission goes. */
export const STATUSES: MissionStatus[] = ['idea', 'active', 'review', 'done'];

/** What one mission is said to be. */
export const STATUS_NAMES: Record<MissionStatus, string> = { idea: 'Idea', active: 'In progress', review: 'Ready for review', done: 'Done' };

/** The start of a mission's notes, enough for a card. Whole lines: markup that's cut in two shows. */
export function opening(notes: string, enough = 320): string {
  let end = 0;
  while (end < notes.length && end < enough) {
    const line = notes.indexOf('\n', end);
    end = line < 0 ? notes.length : line + 1;
  }
  return notes.slice(0, end);
}

/** A checklist item, up to the mark in its box. */
const TASK = /^([\s>]*(?:[-*+]|\d+[.)])\s+\[)([ xX])(?=\]\s+\S)/;
const FENCE = /^\s*(`{3,}|~{3,})/;

/** How far a mission's checklist has got, or null if its notes have none. */
export function progress(notes: string): { done: number; all: number } | null {
  let fence = '';
  let done = 0;
  let all = 0;
  for (const line of notes.split('\n')) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence)) fence = '';
    } else if (mark) fence = mark;
    else {
      const task = TASK.exec(line);
      if (!task) continue;
      all++;
      if (task[2] !== ' ') done++;
    }
  }
  return all ? { done, all } : null;
}

/** `notes` with the checklist item on `line` (from 1) ticked, or not anymore. */
export function toggleTask(notes: string, line: number): string {
  const lines = notes.split('\n');
  if (!lines[line - 1]) return notes;
  lines[line - 1] = lines[line - 1].replace(TASK, (_, before: string, mark: string) => before + (mark === ' ' ? 'x' : ' '));
  return lines.join('\n');
}

/** Some markdown as plain text on one line. */
export function plain(text: string): string {
  return text
    .replace(/^\s*(`{3,}|~{3,}).*$/gm, '')
    .replace(/^[\s>]*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/gm, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`+)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What's searched for, a word at a time. */
export const wordsOf = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** The mission says every one of `words`, or its folder or a tag is called so (`#ci` finds the tag). */
export function says(m: MissionDto, words: string[]): boolean {
  if (!words.length) return true;
  const tags = m.tags?.map((t) => `#${t}`).join(' ') ?? '';
  const text = `${m.title}\n${m.notes}\n${m.dir ? baseName(m.dir) : ''}\n${tags}`.toLowerCase();
  return words.every((w) => text.includes(w));
}

/** A search with a tag in it, or without it if it was there. */
export function searchTag(query: string, tag: string): string {
  const words = query.split(/\s+/).filter(Boolean);
  const kept = words.filter((w) => w.toLowerCase() !== `#${tag}`);
  return (kept.length < words.length ? kept : [...words, `#${tag}`]).join(' ');
}

/** The missions `query` finds, those that have it in their title first and what's done last. */
export function findMissions(missions: MissionDto[], query: string): MissionDto[] {
  const words = wordsOf(query);
  if (!words.length) return [];
  const rank = (m: MissionDto) => (m.status === 'done' ? 2 : 0) + (words.every((w) => m.title.toLowerCase().includes(w)) ? 0 : 1);
  return missions.filter((m) => says(m, words)).sort((a, b) => rank(a) - rank(b));
}

/** Around where the notes first have one of `words`, for a mission that was searched for. */
export function snippet(notes: string, words: string[], around = 48): string {
  const text = plain(notes);
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0));
  if (at === Infinity || at <= around) return text;
  const start = text.indexOf(' ', at - around) + 1;
  return `…${text.slice(start > 0 && start <= at ? start : at)}`;
}

export interface MissionFolder {
  key: string;
  dir: string;
  name: string;
  /** Missions that aren't done. */
  open: number;
}

/** The folders missions are for, the ones with the most to do first. */
export function foldersOf(missions: MissionDto[]): MissionFolder[] {
  const found = new Map<string, MissionFolder>();
  for (const m of missions) {
    if (!m.dir) continue;
    const key = pathKey(m.dir);
    let p = found.get(key);
    if (!p) found.set(key, (p = { key, dir: m.dir, name: baseName(m.dir), open: 0 }));
    if (m.status !== 'done') p.open++;
  }
  return [...found.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name));
}

/** The tags missions have, and how many that aren't done have each, the most used first. */
export function tagsOf(missions: MissionDto[]): { tag: string; open: number }[] {
  const found = new Map<string, { tag: string; open: number; all: number }>();
  for (const m of missions) {
    for (const tag of m.tags ?? []) {
      let t = found.get(tag);
      if (!t) found.set(tag, (t = { tag, open: 0, all: 0 }));
      t.all++;
      if (m.status !== 'done') t.open++;
    }
  }
  return [...found.values()].sort((a, b) => b.open - a.open || b.all - a.all || a.tag.localeCompare(b.tag));
}

/** What ideas are put together by on the board. */
export const GROUPINGS = { folder: 'Folder', tag: 'Tag', none: 'Nothing' } as const;
export type Grouping = keyof typeof GROUPINGS;

export interface MissionGroup {
  /** The folder's key, or the tag ('': missions without one). */
  key: string;
  name: string;
  dir: string | null;
  missions: MissionDto[];
}

/** The key of the folder a mission is for ('': none). */
export const folderKey = (dir: string | null) => (dir ? pathKey(dir) : '');

/**
 * `missions` by folder, or by the first of their tags that another one has too: those without one
 * first, then by name. Null when they'd all be in one.
 */
export function groupsOf(missions: MissionDto[], by: Grouping): MissionGroup[] | null {
  if (by === 'none') return null;
  const having = new Map<string, number>();
  for (const tag of missions.flatMap((m) => m.tags ?? [])) having.set(tag, (having.get(tag) ?? 0) + 1);
  const found = new Map<string, MissionGroup>();
  for (const m of missions) {
    const key = by === 'folder' ? folderKey(m.dir) : (m.tags?.find((t) => having.get(t)! > 1) ?? m.tags?.[0] ?? '');
    let g = found.get(key);
    if (!g) {
      const name = !key ? (by === 'folder' ? 'No folder' : 'No tag') : by === 'folder' ? baseName(m.dir!) : `#${key}`;
      found.set(key, (g = { key, name, dir: by === 'folder' ? m.dir : null, missions: [] }));
    }
    g.missions.push(m);
  }
  if (found.size < 2) return null;
  return [...found.values()].sort((a, b) => Number(!!a.key) - Number(!!b.key) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

/** What Copilot did to the board, in a sentence. */
export function reportText({ filed, tagged, left, asked }: OrganizerReport): string {
  const count = (n: number) => `${n} ${asked ? '' : 'new '}${n === 1 ? 'mission' : 'missions'}`;
  const all = filed === tagged && filed > 0;
  const did = [
    filed > 0 && `${all ? 'filed and tagged' : 'filed'} ${count(filed)}${all ? '' : ` under ${filed === 1 ? 'its project' : 'their projects'}`}`,
    tagged > 0 && !all && `tagged ${filed ? tagged : count(tagged)}`,
  ].filter(Boolean);
  return `Copilot ${did.join(' and ')}.${left ? ` There are ${left} more: organize again for those.` : ''}`;
}

/** `dirs`, the ones a mission mentions by name first. */
export function likelyFirst(dirs: string[], m: MissionDto): string[] {
  const text = `${m.title}\n${m.notes}`.toLowerCase().split(/[^\p{L}\p{N}._-]+/u).map((w) => w.replace(/^[._-]+|[._-]+$/g, ''));
  const said = new Set(text);
  const named = (dir: string) => said.has(baseName(dir).toLowerCase());
  return [...dirs.filter(named), ...dirs.filter((d) => !named(d))];
}
