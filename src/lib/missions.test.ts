import { describe, expect, it } from 'vitest';
import { findMissions, foldersOf, type Grouping, groupsOf, likelyFirst, opening, plain, progress, reportText, searchTag, snippet, tagsOf, toggleTask } from './missions';
import type { MissionDto } from './types';

const mission = (id: number, over: Partial<MissionDto> = {}): MissionDto => ({ id, title: `Mission ${id}`, notes: '', dir: null, status: 'idea', created: 0, sessionId: null, fromAgent: false, bay: null, ...over });

const notes = `**Today:** the check runs twice (\`release.yml\`).

- [x] Find out why
- [ ] Run it once
  1. [X] on Windows
- [ ]
- [link](https://example.com)

\`\`\`md
- [ ] not one of them
\`\`\`
`;

describe('mission notes', () => {
  it('are cut for a card between lines, never within their markup', () => {
    const text = 'The first line with `code that` goes on.\nThe second.\nThe third.';
    expect(opening(text, 20)).toBe('The first line with `code that` goes on.\n');
    expect(opening(text, 45)).toBe('The first line with `code that` goes on.\nThe second.\n');
    expect(opening(text)).toBe(text);
  });

  it('say how far their checklist has got, and tick the item on a line', () => {
    expect(progress(notes)).toEqual({ done: 2, all: 3 });
    expect(progress('Nothing to tick: `[ ]`')).toBeNull();
    const line = (n: string, i: number) => n.split('\n')[i - 1];
    expect(line(toggleTask(notes, 4), 4)).toBe('- [x] Run it once');
    expect(line(toggleTask(notes, 5), 5)).toBe('  1. [ ] on Windows');
    // A line that isn't one, and none at all, stay as they are.
    expect(toggleTask(notes, 1)).toBe(notes);
    expect(toggleTask(notes, 99)).toBe(notes);
  });

  it('read as plain text around what was searched for', () => {
    expect(plain('## Why\n\n**Twice**: `a_b_c` and [the run](https://x.y/z)\n- [ ] 2 * 3 * 4')).toBe('Why Twice: a_b_c and the run 2 * 3 * 4');
    const long = `${'Some words before it. '.repeat(10)}Then **the parser** fails.`;
    expect(snippet(long, ['parser'])).toMatch(/^….{20,60}Then the parser fails\.$/);
    expect(snippet('The parser fails.', ['parser'])).toBe('The parser fails.');
    // Found in its title: the notes from their start.
    expect(snippet(long, ['release'])).toBe(plain(long));
  });
});

it('finds missions by every word, in the title first and what is done last', () => {
  const all = [
    mission(1, { title: 'Port the installer', status: 'done', notes: 'release' }),
    mission(2, { title: 'Speed up the checks', notes: 'The release waits for them.' }),
    mission(3, { title: 'Release notes from the changelog' }),
    mission(4, { title: 'Tidy up', dir: 'C:\\code\\Release-tools' }),
  ];
  expect(findMissions(all, 'RELEASE').map((m) => m.id)).toEqual([3, 2, 4, 1]);
  expect(findMissions(all, 'release checks').map((m) => m.id)).toEqual([2]);
  expect(findMissions(all, '  ')).toEqual([]);
});

describe('tags', () => {
  const all = [mission(1, { tags: ['ci', 'release'] }), mission(2, { tags: ['cinema'], notes: 'ci' }), mission(3, { title: 'Release it' }), mission(4, { tags: ['ci'], status: 'done' })];

  it('are found like words, or by themselves with a #', () => {
    expect(findMissions(all, 'release').map((m) => m.id)).toEqual([3, 1]);
    expect(findMissions(all, '#release').map((m) => m.id)).toEqual([1]);
    expect(findMissions(all, '#CI it').map((m) => m.id)).toEqual([]);
    expect(tagsOf(all)).toEqual([{ tag: 'ci', open: 1, all: 2 }, { tag: 'cinema', open: 1, all: 1 }, { tag: 'release', open: 1, all: 1 }]);
  });

  it('go in and out of what is searched for', () => {
    expect(searchTag('checks', 'ci')).toBe('checks #ci');
    expect(searchTag('checks #CI', 'ci')).toBe('checks');
    expect(searchTag('#cinema', 'ci')).toBe('#cinema #ci');
  });
});

describe('groups of ideas', () => {
  const groups = (list: MissionDto[], by: Grouping) => groupsOf(list, by)?.map((g) => [g.name, ...g.missions.map((m) => m.id)]);

  it('are the folders they are for, by name, after those without one', () => {
    const list = [mission(1, { dir: 'C:\\code\\shop' }), mission(2), mission(3, { dir: 'c:/code/shop/' }), mission(4, { dir: 'C:\\code\\api' })];
    expect(groups(list, 'folder')).toEqual([['No folder', 2], ['api', 4], ['shop', 1, 3]]);
    // All in one: there's nothing to tell apart.
    expect(groups([list[0], list[2]], 'folder')).toBeUndefined();
    expect(groups(list, 'none')).toBeUndefined();
  });

  it('are the first tag they share with another, or else their first', () => {
    const list = [mission(1, { tags: ['publishing', 'tests'] }), mission(2, { tags: ['ci', 'tests'] }), mission(3, { tags: ['ci'] }), mission(4, { tags: ['design', 'keyboard'] }), mission(5)];
    expect(groups(list, 'tag')).toEqual([['No tag', 5], ['#ci', 2, 3], ['#design', 4], ['#tests', 1]]);
  });
});

it('says what Copilot did to the board', () => {
  const report = (filed: number, tagged: number, left = 0, asked = true) => reportText({ id: 1, filed, tagged, left, asked });
  expect(report(16, 24)).toBe('Copilot filed 16 missions under their projects and tagged 24.');
  expect(report(24, 24, 5)).toBe('Copilot filed and tagged 24 missions. There are 5 more: organize again for those.');
  expect(report(0, 1, 0, false)).toBe('Copilot tagged 1 new mission.');
  expect(report(1, 0)).toBe('Copilot filed 1 mission under its project.');
});

it('groups missions by folder, however its path is written', () => {
  const all = [mission(1, { dir: 'C:\\code\\shop' }), mission(2, { dir: 'c:/code/shop/' }), mission(3, { dir: 'C:\\code\\api', status: 'done' }), mission(4)];
  expect(foldersOf(all).map((p) => [p.name, p.open])).toEqual([['shop', 2], ['api', 0]]);
});

it('offers the folders a mission mentions first', () => {
  const dirs = ['C:\\code\\shop', 'C:\\code\\graytrace', 'C:\\code\\api'];
  expect(likelyFirst(dirs, mission(1, { title: 'Find out why Graytrace’s check fails', notes: 'See `api`.' }))).toEqual([dirs[1], dirs[2], dirs[0]]);
  expect(likelyFirst(dirs, mission(1, { title: 'Workshop' }))).toEqual(dirs);
});
