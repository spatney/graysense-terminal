import { SerializeAddon } from '@xterm/addon-serialize';
import { group, type Part } from '../components/agent/turns';
import { tryAct, writeTerminal } from '../lib/api';
import { statusClass } from '../lib/bays';
import { shortPath } from '../lib/format';
import { useUi } from '../lib/store';
import type { AgentDto, BayDto, ItemDto, RemoteReply, SubagentDto, ToolDto } from '../lib/types';
import { type Controls, type Message, type PeerView, type Preview, record, type Request, type Screen, type Source, type Workspace } from './relay';
import { useTerminals } from './terminals';

export function shareable(b: BayDto, bays: BayDto[]): boolean {
  if (b.kind === 'agent') return !!b.agent && !b.agent.incognito;
  return !b.privateShell && (b.owner == null || bays.some((owner) => owner.id === b.owner && !owner.agent?.incognito));
}

// Only the details shown for a single pending question or approval. Never offer a
// remote "Allow" when the host couldn't display the entire command or diff.
function pending(items: ItemDto[]): Request | undefined {
  const item = items.find((i) => i && 'pending' in i && i.pending);
  if (!item) return;
  const local = { type: 'local' } as const;
  if (!('requestId' in item) || !item.requestId) return local;
  const id = item.requestId;
  let request: Request;
  if (item.type === 'ask') {
    request = { type: 'ask', id, question: item.question, choices: item.choices, freeform: item.freeform };
  } else if (item.type === 'elicit' && !item.url) {
    request = { type: 'elicit', id, source: item.source, message: item.message, fields: item.fields };
  } else if (item.type === 'permission') {
    const details = [item.headline, item.intention, item.command, item.fileName, item.diff, ...item.paths, item.url, item.server, item.tool, item.toolDescription, item.args].filter(Boolean).join('\n');
    if (item.diffTruncated || /… \(\d+ more characters\)/.test(details) || (!item.command && item.kind === 'commands')) return local;
    request = { type: 'permission', id, what: item.what, warning: item.warning, details: details || item.summary };
  } else return local;
  return new TextEncoder().encode(JSON.stringify(request)).length <= 96 * 1024 ? request : local;
}

const head = (text: string, n: number) => text.length > n ? `${text.slice(0, n)}\n…` : text;
const tail = (text: string, n: number) => text.length > n ? `…${text.slice(-n)}` : text;

/** Build a preview from the display fields. Don't forward a tool's argument bag, memory or attachments. */
function preview(tool: ToolDto): Preview {
  const { family, state, elapsed, started, diff } = tool;
  const row: Preview = {
    type: 'tool', family, state, elapsed, started, label: head(tool.label, 180), target: tool.target && head(tool.target, 240), diff: null,
  };
  if (family === 'memory') return { ...row, label: tool.verb, target: null };
  if (family === 'shell' && typeof tool.args?.command === 'string') row.command = head(tool.args.command, 2048);
  if (diff) {
    row.diff = { text: head(diff.text, 6000), added: diff.added, removed: diff.removed, truncated: diff.truncated || diff.text.length > 6000 };
  }
  const output = tool.output || tool.result;
  if (output && !diff) row.output = tail(output, 3000);
  if (state === 'running' && tool.progress) row.progress = head(tool.progress, 320);
  if (tool.error) row.error = head(tool.error, 800);
  return row;
}

/** How a subagent is going, as pages opened before 0.17 read it. */
export const asBefore = ({ state, step, target }: SubagentDto) => ({ done: state === 'running' ? null : state === 'done', current: step && head([step, target].filter(Boolean).join(' '), 240) });

function step({ t, i, item }: Part): Part<Preview> | undefined {
  switch (item.type) {
    case 'assistant':
    case 'reasoning':
      return { t, i, item: { type: item.type, text: tail(item.text, 8000), done: item.done } };
    case 'tool':
      return { t, i, item: preview(item) };
    case 'subagent': {
      // This page shows what it was asked to do and how it's going, not what it said and did.
      const row = {
        ...item, id: '', parent: null, name: head(item.name, 120), description: head(item.description, 240),
        error: item.error && head(item.error, 240), step: item.step && head(item.step, 180), target: item.target && head(item.target, 240),
      };
      return { t, i, item: { ...row, ...asBefore(row) } };
    }
  }
}

export function conversation(title: string, agent: AgentDto, items: ItemDto[], showReasoning: boolean): Extract<Screen, { kind: 'agent' }> {
  const { kind, label, attention, busy } = agent.status;
  const blocks = group(items, busy || attention || kind === 'booting', showReasoning);
  const messages: Message[] = [];
  let left = 24_000;
  // Work previews have their own budget so floods of output can't displace an answer or approval.
  let workBytes = 56 * 1024;
  const encoder = new TextEncoder();
  for (let n = blocks.length - 1; n >= 0 && messages.length < 30 && left > 0; n--) {
    const block = blocks[n];
    if (block.kind === 'user') {
      const text = tail(block.item.text, left);
      messages.unshift({ key: block.key, role: 'user', text });
      left -= text.length;
      continue;
    }
    const answer = block.answer?.item;
    const text = tail(answer?.text ?? '', left);
    left -= text.length;
    const parts: Part<Preview>[] = [];
    for (let j = block.parts.length - 1; j >= 0; j--) {
      const p = block.parts[j];
      if (p.item.type === 'notice' && left > 0 && messages.length < 29) {
        const notice = tail(p.item.text, left);
        messages.unshift({ key: `n${p.i}`, role: 'notice', text: notice, level: p.item.level, count: p.n });
        left -= notice.length;
      } else if (workBytes > 0) {
        const row = step(p);
        if (!row) continue;
        workBytes -= encoder.encode(JSON.stringify(row)).length;
        if (workBytes >= 0) parts.unshift(row);
      }
    }
    const work = parts.length || block.live ? { live: block.live, took: block.took, tokens: block.tokens, parts } : undefined;
    if (text || work) messages.unshift({ key: block.key, role: 'assistant', text, streaming: answer && !answer.done, work });
  }
  return {
    kind: 'agent', title, status: label, autoApprove: agent.autoApprove, messages, request: pending(items),
    activity: { status: { kind, label, attention }, intent: agent.intent && head(agent.intent, 180), busySince: agent.busySince },
  };
}

function checkedReply(request: Request | undefined, id: unknown, value: unknown): RemoteReply {
  if (!request || request.type === 'local' || id !== request.id || !record(value)) throw new Error('That request is no longer waiting.');
  if (request.type === 'permission' && value.kind === 'permission') {
    if (value.decision === 'once') return { kind: 'permission', decision: 'once' };
    if (value.decision === 'reject') return { kind: 'permission', decision: 'reject', feedback: typeof value.feedback === 'string' ? value.feedback : undefined };
  } else if (request.type === 'ask' && value.kind === 'ask' && typeof value.answer === 'string' && value.answer.trim()) {
    if (value.freeform === true ? request.freeform : request.choices.includes(value.answer)) {
      return { kind: 'ask', answer: value.answer, freeform: value.freeform === true };
    }
  } else if (request.type === 'elicit' && value.kind === 'elicit') {
    if (value.action === 'decline') return { kind: 'elicit', action: 'decline' };
    if (value.action === 'accept' && record(value.content)) {
      const content = value.content;
      const valid = request.fields.every((field) => {
        const k = field.kind;
        const v = content[field.key];
        if (v == null || v === '') return !field.required;
        switch (k.type) {
          case 'bool': return typeof v === 'boolean';
          case 'text': return typeof v === 'string';
          case 'number': return typeof v === 'number' && Number.isFinite(v) && (!k.integer || Number.isInteger(v)) && (k.min == null || v >= k.min) && (k.max == null || v <= k.max);
          case 'choice': return k.options.some((o) => o.value === v);
          case 'multi': return Array.isArray(v) && (!field.required || !!v.length) && v.every((x) => k.options.some((o) => o.value === x));
        }
      });
      if (valid && Object.keys(content).every((key) => request.fields.some((f) => f.key === key))) return { kind: 'elicit', action: 'accept', content };
    }
  }
  throw new Error('Invalid response to the pending request.');
}

const closed = 'The selected terminal or session is not available.';

function chatScreen(b: BayDto) {
  const s = useUi.getState();
  return conversation(head(b.title, 160), b.agent!, s.transcripts[b.id] ?? [], s.settings?.show_reasoning === true);
}

async function chatInput(b: BayDto, value: unknown, workspace: boolean) {
  const bay = b.id;
  const agent = b.agent;
  if (!agent || agent.incognito || !record(value)) throw new Error(closed);
  if (value.type === 'reply' && typeof value.id === 'string') {
    const reply = checkedReply(pending(useUi.getState().transcripts[bay] ?? []), value.id, value.reply);
    return tryAct<void>({ type: 'remoteReply', bay, requestId: value.id, reply });
  }
  if (value.type === 'message' && typeof value.text === 'string' && value.text.length <= 8192 && value.text.trim()) {
    return tryAct<void>({ type: 'remoteSend', bay, text: value.text });
  }
  if (workspace && value.type === 'stop' && canStop(agent)) return tryAct<void>({ type: 'abort', bay });
  if (workspace && value.type === 'model') {
    const model = useUi.getState().app?.models.find((m) => m.id === value.model);
    const effort = value.effort;
    if (!model || (effort !== undefined && (typeof effort !== 'string' || (effort !== 'auto' && !model.efforts.includes(effort))))) {
      throw new Error('That model or thinking level is not available.');
    }
    return tryAct<void>({ type: 'setModel', bay, model: model.id, effort });
  }
  throw new Error('Invalid input for this session.');
}

/** Bind a single-session link to one live bay. Switching or creating sessions is never allowed here. */
export function sourceFor(id: number): Source {
  const original = useUi.getState().bays.find((b) => b.id === id);
  const terminal = useTerminals.getState()[id];
  const serializer = terminal ? new SerializeAddon() : null;
  let session = original?.agent?.sessionId;
  function current() {
    const bays = useUi.getState().bays;
    const b = bays.find((b) => b.id === id);
    if (!b || b.kind !== original?.kind || !shareable(b, bays)) return;
    if (b.kind === 'shell') return terminal && useTerminals.getState()[id] === terminal ? b : undefined;
    session ??= b.agent?.sessionId;
    return session === b.agent?.sessionId ? b : undefined;
  }
  if (!current()) throw new Error(closed);
  const view: PeerView = {
    screen() {
      const b = current();
      if (!b) throw new Error(closed);
      if (b.agent) return chatScreen(b);
      if (!terminal || !serializer) throw new Error(closed);
      return { kind: 'shell', title: head(b.title, 160), cols: terminal.cols, rows: terminal.rows, screen: serializer.serialize({ scrollback: 50 }) };
    },
    async input(value) {
      const b = current();
      if (!b) throw new Error(closed);
      if (b.agent) return chatInput(b, value, false);
      if (record(value) && value.type === 'keys' && typeof value.text === 'string' && value.text.length && value.text.length <= 8192) {
        return writeTerminal(id, value.text);
      }
      throw new Error('Invalid input for this session.');
    },
  };
  return {
    open: () => view,
    watch(changed, ended) {
      const off = useUi.subscribe((s, prev) => {
        if (!current()) return ended();
        if (s.transcripts[id] !== prev.transcripts[id] || s.settings?.show_reasoning !== prev.settings?.show_reasoning ||
            s.bays.find((b) => b.id === id) !== prev.bays.find((b) => b.id === id)) changed();
      });
      if (!terminal || !serializer) return off;
      terminal.loadAddon(serializer);
      const write = terminal.onWriteParsed(changed);
      const resize = terminal.onResize(changed);
      const scroll = terminal.onScroll(changed);
      const unregister = useTerminals.subscribe(() => { if (!current()) ended(); });
      return () => {
        off();
        unregister();
        write.dispose();
        resize.dispose();
        scroll.dispose();
        serializer.dispose();
      };
    },
  };
}

const canStop = (a: AgentDto) => !a.deferred && (a.status.busy || a.status.attention);

function controls(agent: AgentDto): Controls {
  const { app, settings } = useUi.getState();
  return {
    model: agent.model ?? settings?.default_model ?? app?.runtimeModel ?? null,
    effort: agent.effort,
    models: (app?.models ?? []).map(({ id, name, efforts, defaultEffort, multiplier }) => ({ id, name, efforts, defaultEffort, multiplier })),
    canStop: canStop(agent),
  };
}

function navigation(available: BayDto[], active: number | null): Workspace {
  const { app } = useUi.getState();
  const folders: Workspace['folders'] = [{ id: null, label: app?.defaultDir ? `Default · ${shortPath(app.defaultDir, app.home)}` : 'Default folder' }];
  const seen = new Set([app?.defaultDir?.toLowerCase()]);
  const tabs = available.map((b) => {
    const a = b.agent;
    if (a && !a.deferred && !a.worktree?.busy && !a.worktree?.pending && !seen.has(b.cwd.toLowerCase())) {
      seen.add(b.cwd.toLowerCase());
      folders.push({ id: b.id, label: shortPath(b.cwd, app?.home) });
    }
    return {
      id: b.id, kind: b.kind, title: head(b.title, 120), state: statusClass(b),
      folder: a?.deferred ? '' : head(a?.worktree?.branch ?? b.copyBranch ?? b.folder, 96),
      status: a?.status.label ?? 'Terminal',
    };
  });
  return { tabs, folders, active };
}

/** The workspace is live, but the optional terminal is pinned to this shell's lifetime. */
export function workspaceSource(terminal: number | null, onTerminalClosed?: () => void): Source {
  if (terminal != null && !useTerminals.getState()[terminal]) throw new Error(closed);
  const shell = terminal == null ? null : sourceFor(terminal);
  let pinned = terminal;
  const available = () => {
    const { bays } = useUi.getState();
    return bays.filter((b) => (b.kind === 'agent' || b.id === pinned) && shareable(b, bays));
  };
  return {
    open() {
      const tabs = available();
      const shellView = shell?.open();
      let active: number | null = tabs.find((b) => b.id === useUi.getState().app?.focused)?.id ?? tabs[0]?.id ?? null;
      return {
        screen() {
          const bays = available();
          const b = bays.find((b) => b.id === active);
          // A closed chat goes to the picker. Never redirect input to a different session.
          if (!b) active = null;
          const workspace = navigation(bays, active);
          if (b?.agent) return { ...chatScreen(b), workspace, controls: controls(b.agent) };
          if (b && b.id === pinned && shellView) return { ...shellView.screen(), workspace };
          return { kind: 'home', title: 'Workspace', workspace };
        },
        async input(value) {
          if (!record(value) || value.target !== active) throw new Error('That view changed. Select the session again.');
          const bays = available();
          if (value.type === 'select') {
            const tab = bays.find((b) => b.id === value.id);
            if (!tab) throw new Error(closed);
            active = tab.id;
            return;
          }
          if (value.type === 'create') {
            const folder = navigation(bays, active).folders.find((f) => f.id === value.folder);
            if (!folder) throw new Error('That session folder is no longer available.');
            const id = await tryAct<number>({ type: 'remoteNewSession', folder: folder.id });
            if (!available().some((b) => b.id === id && b.kind === 'agent')) throw new Error(closed);
            active = id;
            return;
          }
          const b = bays.find((b) => b.id === active);
          if (!b) throw new Error(closed);
          if (b.agent) return chatInput(b, value, true);
          if (b.id === pinned && shellView) return shellView.input(value);
          throw new Error(closed);
        },
      };
    },
    watch(changed) {
      const stop = useUi.subscribe((s, prev) => {
        if (s.bays !== prev.bays || s.transcripts !== prev.transcripts || s.app !== prev.app || s.settings !== prev.settings) changed();
      });
      let stopShell = shell?.watch(changed, () => {
        pinned = null;
        stopShell?.();
        stopShell = undefined;
        onTerminalClosed?.();
        changed();
      });
      return () => {
        stop();
        stopShell?.();
      };
    },
  };
}
