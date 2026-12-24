import type { AssistantItem, ItemDto, ToolDto, UserItem } from '../../lib/types';

// The remote view needs only the row and a bounded preview, never the raw tool arguments.
export type ToolRow = Pick<ToolDto, 'type' | 'label' | 'target' | 'state' | 'family' | 'started' | 'elapsed' | 'diff'>;

export interface Part<T extends ToolRow = ToolDto> {
  t: 'step' | 'note' | 'prompt' | 'notice' | 'memory';
  i: number;
  item: Exclude<ItemDto, ToolDto> | T;
  /** How many times a notice came in a row (it shows once, counted). */
  n?: number;
}

export interface Work<T extends ToolRow = ToolDto> {
  parts: Part<T>[];
  live: boolean;
  /** How long the agent worked on the message before it (ms), when known. */
  took: number | null;
  /** The tokens its model calls used, in and out. */
  tokens: number;
}

export interface AgentTurn extends Work {
  kind: 'agent';
  key: string;
  /** Canvas instances this turn opened; link only to ones still available in this session. */
  canvasIds?: string[];
  answer: { i: number; item: AssistantItem } | null;
}

interface UserTurn {
  kind: 'user';
  key: string;
  i: number;
  item: UserItem;
}

export type Block = AgentTurn | UserTurn;

/** Fold a transcript into turns: your message, then the agent's steps, prompts and answer. */
export function group(items: ItemDto[], busy: boolean, showReasoning: boolean): Block[] {
  const blocks: Block[] = [];
  let cur: AgentTurn | null = null;
  let took: number | null = null;
  let tokens = 0;
  const turn = (i: number): AgentTurn => {
    if (!cur) {
      cur = { kind: 'agent', key: `a${i}`, parts: [], answer: null, live: false, took, tokens };
      blocks.push(cur);
    }
    return cur;
  };
  // Text the agent wrote before more steps followed is narration, not the answer.
  const narrate = (t: AgentTurn) => {
    if (t.answer) {
      t.parts.push({ t: 'note', i: t.answer.i, item: t.answer.item });
      t.answer = null;
    }
  };
  items.forEach((item, i) => {
    if (item.type === 'user') {
      blocks.push({ kind: 'user', key: `u${i}`, i, item });
      cur = null;
      took = item.took ?? null;
      tokens = item.tokens ?? 0;
      return;
    }
    const t = turn(i);
    switch (item.type) {
      case 'assistant':
        if (!item.text.trim()) return;
        narrate(t);
        t.answer = { i, item };
        return;
      case 'reasoning':
        if (!showReasoning || !item.text.trim()) return;
        narrate(t);
        t.parts.push({ t: 'step', i, item });
        return;
      case 'tool':
      case 'subagent':
        narrate(t);
        t.parts.push({ t: 'step', i, item });
        if (item.type === 'tool' && item.name === 'open_canvas' && item.state !== 'failed' && typeof item.args?.instanceId === 'string') {
          (t.canvasIds ??= []).push(item.args.instanceId);
        }
        return;
      case 'notice': {
        // A long turn can compact its context several times: a notice that comes again is counted, not repeated.
        const prev = t.parts.findLast((p) => p.t === 'notice');
        if (prev?.item.type === 'notice' && prev.item.text === item.text && prev.item.level === item.level) prev.n = (prev.n ?? 1) + 1;
        else t.parts.push({ t: 'notice', i, item });
        return;
      }
      case 'memory':
      case 'recall':
        t.parts.push({ t: 'memory', i, item });
        return;
      default:
        // An approval that went through is the step itself; only a denial is worth a row.
        if (item.type === 'permission' && !item.pending && item.outcome !== 'denied') return;
        // A subagent asking doesn't make what the agent said narration: its own work may be over.
        if (item.type !== 'permission' || !item.agent) narrate(t);
        t.parts.push({ t: item.pending ? 'prompt' : 'step', i, item });
    }
  });
  const last = blocks[blocks.length - 1];
  if (busy) {
    if (last?.kind === 'agent') last.live = true;
    else blocks.push({ kind: 'agent', key: `a${items.length}`, parts: [], answer: null, live: true, took: null, tokens });
  }
  return blocks;
}

/** A work-log step's row: what it did, and to what. */
export function stepRow(it: ItemDto | ToolRow): { label: string; target: string | null } {
  switch (it.type) {
    case 'tool':
      return { label: it.label, target: it.target };
    case 'reasoning':
      return { label: it.done ? 'Thought it through' : 'Thinking', target: it.text.split('\n').find((l) => l.trim())?.replace(/^[#*\s]+|[*\s]+$|\*\*|`/g, '').slice(0, 120) ?? null };
    case 'subagent':
      return { label: it.name, target: it.description || null };
    case 'permission':
      return { label: it.summary, target: null };
    case 'ask':
      return { label: it.question.split('\n')[0], target: null };
    case 'elicit':
      return { label: it.message.split('\n')[0], target: null };
    case 'plan':
      return { label: 'Plan', target: null };
    case 'switch':
      return { label: 'Model fallback', target: null };
    default:
      return { label: '', target: null };
  }
}
