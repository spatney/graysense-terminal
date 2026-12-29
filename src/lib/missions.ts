import { baseName, pathKey } from './format';
import type { MissionDto, MissionStatus } from './types';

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

/** The mission says every one of `words`, or its folder is called so. */
export function says(m: MissionDto, words: string[]): boolean {
  if (!words.length) return true;
  const text = `${m.title}\n${m.notes}\n${m.dir ? baseName(m.dir) : ''}`.toLowerCase();
  return words.every((w) => text.includes(w));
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

/** `dirs`, the ones a mission mentions by name first. */
export function likelyFirst(dirs: string[], m: MissionDto): string[] {
  const text = `${m.title}\n${m.notes}`.toLowerCase().split(/[^\p{L}\p{N}._-]+/u).map((w) => w.replace(/^[._-]+|[._-]+$/g, ''));
  const said = new Set(text);
  const named = (dir: string) => said.has(baseName(dir).toLowerCase());
  return [...dirs.filter(named), ...dirs.filter((d) => !named(d))];
}
