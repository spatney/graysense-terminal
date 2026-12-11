import { describe, expect, it } from 'vitest';
import { findAgent, nextPlaceholder, slashItems, slug } from './slash';

const builtins = [
  { name: 'model', args: '<name>', desc: 'Switch the model' },
  { name: 'rename', args: '<name>', desc: 'Name this session' },
];
const agents = [{ id: 'reviewer', name: 'Code Reviewer', description: 'Reviews changes' }];
const skills = [{ name: 'release-notes', description: 'Write release notes', hint: '<version>' }];
const prompts = [{ id: 1, name: 'Review a file', text: 'Review {{file}} for {{what}}' }];

describe('the / menu', () => {
  it('has Graysense commands, /agent, saved prompts and skills, matching what is typed', () => {
    const all = slashItems('/', builtins, agents, skills, prompts);
    expect(all.map((c) => [c.name, c.source ?? ''])).toEqual([
      ['model', ''],
      ['rename', ''],
      ['agent', ''],
      ['review-a-file', 'Prompt'],
      ['release-notes', 'Skill'],
    ]);
    expect(slashItems('/re', builtins, agents, skills, prompts).map((c) => c.name)).toEqual(['rename', 'review-a-file', 'release-notes']);
    expect(slashItems('/re', builtins, [], [], []).map((c) => c.insert)).toEqual([undefined]);
    expect(slashItems('/release-notes', builtins, agents, skills, prompts)[0].insert).toBe('Use the release-notes skill (<version>): ');
    expect(slashItems('hello /re', builtins, agents, skills, prompts)).toEqual([]);
  });

  it('moves from one {{placeholder}} to the next, back to the first after the last', () => {
    const text = prompts[0].text;
    expect(nextPlaceholder(text, 0)).toEqual([7, 15]);
    expect(nextPlaceholder(text, 15)).toEqual([20, 28]);
    expect(nextPlaceholder(text, 28)).toEqual([7, 15]);
    expect(nextPlaceholder('no blanks', 0)).toBeNull();
  });

  it('finds an agent by its id or name', () => {
    expect(findAgent(agents, 'reviewer')?.id).toBe('reviewer');
    expect(findAgent(agents, 'code reviewer')?.id).toBe('reviewer');
    expect(findAgent(agents, 'review')?.id).toBe('reviewer');
    expect(findAgent(agents, 'tester')).toBeNull();
    expect(slug('  Fix: the build!  ')).toBe('fix-the-build');
  });
});
