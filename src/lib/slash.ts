import type { AgentChoice, SavedPrompt, SkillChoice } from './types';

/** An entry in the message box's `/` menu. */
export interface SlashItem {
  name: string;
  args: string;
  desc: string;
  /** Where it comes from, when it's not one of Graysense's commands. */
  source?: 'Agent' | 'Skill' | 'Prompt';
  /** Text it puts in the message box, instead of running a command. */
  insert?: string;
}

/** A name to type after `/` ("Review a file" → "review-a-file"). */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The `/` menu for what's typed (`/rev`): Graysense's commands, then saved prompts and skills
 * (which put their text in the message box), matching by name. With custom agents, `/agent`.
 */
export function slashItems(typed: string, builtins: SlashItem[], agents: AgentChoice[], skills: SkillChoice[], prompts: SavedPrompt[]): SlashItem[] {
  const m = /^\/([\w-]*)$/.exec(typed);
  if (!m) return [];
  const q = m[1].toLowerCase();
  const all: SlashItem[] = [
    ...builtins,
    ...(agents.length ? [{ name: 'agent', args: '<name> | default', desc: `Work as a custom agent: ${agents.map((a) => a.name).join(', ')}` }] : []),
    ...prompts.map((p): SlashItem => ({ name: slug(p.name), args: '', desc: p.text.split('\n')[0], source: 'Prompt', insert: p.text })),
    ...skills.map((s): SlashItem => ({ name: s.name, args: s.hint ?? '', desc: s.description, source: 'Skill', insert: `Use the ${s.name} skill${s.hint ? ` (${s.hint})` : ''}: ` })),
  ];
  return all.filter((c) => c.name.startsWith(q));
}

/** Where the next `{{placeholder}}` after `from` is ([start, end]), or the first one; null with none. */
export function nextPlaceholder(text: string, from: number): [number, number] | null {
  const all = [...text.matchAll(/\{\{[^{}\n]*\}\}/g)].map((m): [number, number] => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
  return all.find(([start]) => start >= from) ?? all[0] ?? null;
}

/** The custom agent `name` or `id` means (case aside), for `/agent <name>`. */
export function findAgent(agents: AgentChoice[], name: string): AgentChoice | null {
  const q = name.trim().toLowerCase();
  return agents.find((a) => a.id.toLowerCase() === q || a.name.toLowerCase() === q) ?? agents.find((a) => a.name.toLowerCase().includes(q)) ?? null;
}
