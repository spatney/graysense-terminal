import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { act, captureNote, revealMemory } from '../../lib/api';
import { agoLong, baseName, duration, human, plural } from '../../lib/format';
import { langOf } from '../../lib/highlight';
import { isImagePath } from '../../lib/images';
import { chipName, quoteFor } from '../../lib/lines';
import { reducedMotion, useSmoothText } from '../../lib/motion';
import { setDraft, fillDraft, focusComposer, openOverlay, revealPrompt, setDock, useUi } from '../../lib/store';
import type { AgentDto, AssistantItem, BayDto, CanvasDto, FileEdit, HandoffDto, ItemDto, MemoryItem, NoticeItem, QueuedMessage, RecallItem, ToolDto, UserItem } from '../../lib/types';
import { ImageThumb } from '../ImageThumb';
import { CodeBlock, Markdown } from '../Markdown';
import { Icon, copyText, showMenu } from '../ui';
import { filesChanged, missingFrom } from './diff';
import { DiffView, Stats } from './DiffView';
import { FilesChanged } from './FilesChanged';
import { findHits, matcher, paint, rangesIn, reveal, stepRow } from './find';
import { isPrompt } from './Prompts';

// ------------------------------------------------------------------ grouping

type Part = {
  t: 'step' | 'note' | 'prompt' | 'notice' | 'memory';
  i: number;
  item: ItemDto;
  /** How many times a notice came in a row (it shows once, counted). */
  n?: number;
};

interface AgentTurn {
  kind: 'agent';
  key: string;
  parts: Part[];
  /** Canvas instances this turn opened; link only to ones still available in this session. */
  canvasIds?: string[];
  answer: { i: number; item: AssistantItem } | null;
  live: boolean;
  /** How long the agent worked on the message before it (ms), when known. */
  took: number | null;
  /** The tokens its model calls used, in and out. */
  tokens: number;
}

interface UserTurn {
  kind: 'user';
  key: string;
  i: number;
  item: UserItem;
}

export type Block = AgentTurn | UserTurn;

/** The step a find is on: its work log opens, and so does the step when the match is inside it. */
const FindReveal = createContext<{ i: number; detail: boolean } | null>(null);
const AvailableCanvases = createContext<CanvasDto[]>([]);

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
        if (isPrompt(item)) {
          // An approval that went through is the step itself; only a denial is worth a row.
          if (item.type === 'permission' && !item.pending && item.outcome !== 'denied') return;
          narrate(t);
          t.parts.push({ t: item.pending ? 'prompt' : 'step', i, item });
        }
    }
  });
  const last = blocks[blocks.length - 1];
  if (busy) {
    if (last?.kind === 'agent') last.live = true;
    else blocks.push({ kind: 'agent', key: `a${items.length}`, parts: [], answer: null, live: true, took: null, tokens });
  }
  return blocks;
}

// ------------------------------------------------------------------ small parts

/** Re-render every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

const FAMILY_ICON: Record<ToolDto['family'], string> = {
  read: 'eye',
  edit: 'edit',
  create: 'new-file',
  shell: 'terminal',
  search: 'search',
  web: 'globe',
  task: 'hubot',
  canvas: 'layout',
  memory: 'lightbulb-sparkle',
  skill: 'mortar-board',
  sql: 'database',
  graysense: 'settings-gear',
  other: 'tools',
};

/** old → new as removed and added lines (before the edit reports its diff). */
function Diff({ before, after }: { before: string; after: string }) {
  const del = before.split('\n');
  const add = after.split('\n');
  return (
    <div className="well">
      <div className="line-diff selectable">
        {del.map((l, i) => (
          <div key={`d${i}`} className="del">
            - {l}
          </div>
        ))}
        {add.map((l, i) => (
          <div key={`a${i}`} className="add">
            + {l}
          </div>
        ))}
      </div>
    </div>
  );
}

function Well({ title, text, cmd, actions }: { title?: string; text: string; cmd?: boolean; actions?: React.ReactNode }) {
  return (
    <div className="well">
      {(title || actions) && (
        <div className="well-head">
          <span className="ellipsis grow">{title}</span>
          {actions}
          <button type="button" className="icon-btn sm" aria-label="Copy" data-tip="Copy" onClick={() => void copyText(text)}>
            <Icon name="copy" />
          </button>
        </div>
      )}
      <pre className={cmd ? 'cmd' : ''}>{text}</pre>
    </div>
  );
}

function FileChips({ files }: { files: FileEdit[] }) {
  if (!files.length) return null;
  return (
    <div className="changed-files">
      {files.map(({ path, kind }) =>
        kind === 'delete' ? (
          <button key={path} type="button" className="file-chip" disabled data-tip={`${path} · deleted`}>
            <Icon name="trash" /> <span className="ellipsis">{baseName(path)}</span>
          </button>
        ) : (
          <button key={path} type="button" className="file-chip" data-tip={`${path} · open`} onClick={() => void act({ type: 'openPath', path })}>
            <Icon name="file" /> <span className="ellipsis">{baseName(path)}</span>
          </button>
        ),
      )}
    </div>
  );
}

function CanvasLinks({ bay, ids }: { bay: number; ids: string[] }) {
  const views = useContext(AvailableCanvases).filter((c) => ids.includes(c.instanceId));
  if (!views.length) return null;
  return (
    <div className="changed-files">
      {views.map((c) => (
        <button key={c.instanceId} type="button" className="file-chip" data-tip={`Open ${c.title} in the side panel`} onClick={() => setDock(bay, { open: true, tab: `canvas:${c.instanceId}` })}>
          <Icon name="open-preview" />
          <span className="ellipsis">Open {c.canvasId === 'document' ? 'report' : c.canvasId}{c.title && c.title.toLowerCase() !== c.canvasId ? `: ${c.title}` : ''}</span>
        </button>
      ))}
    </div>
  );
}

function ToolDetail({ tool, cwd }: { tool: ToolDto; cwd: string | null }) {
  const a = tool.args ?? {};
  const output = tool.output || tool.result || '';
  // A diff names its files, each with a button to open it; the rest get chips (files past where a long diff was cut).
  const chips = useMemo(() => {
    const files: FileEdit[] = tool.files.length ? tool.files : (tool.family === 'edit' || tool.family === 'create' || tool.family === 'read') && a.path ? [{ path: String(a.path), kind: tool.family === 'create' ? 'create' : 'edit' }] : [];
    return tool.diff ? missingFrom(tool.diff.text, files, cwd) : files;
  }, [tool.files, tool.family, tool.diff, a.path, cwd]);
  const blocks: React.ReactNode[] = [];
  switch (tool.family) {
    case 'shell':
      if (a.command) blocks.push(<Well key="cmd" title={a.description && a.description !== tool.label ? a.description : 'Command'} text={String(a.command)} cmd />);
      if (output) blocks.push(<Well key="out" title="Output" text={output} />);
      break;
    case 'edit':
      if (tool.diff) blocks.push(<DiffView key="diff" diff={tool.diff.text} truncated={tool.diff.truncated} cwd={cwd} />);
      else if (a.old_str != null || a.new_str != null) blocks.push(<Diff key="diff" before={String(a.old_str ?? '')} after={String(a.new_str ?? '')} />);
      else if (a.input || a.patch) blocks.push(<Well key="patch" title="Patch" text={String(a.input ?? a.patch)} />);
      if (tool.state === 'failed' && output) blocks.push(<Well key="out" title="Result" text={output} />);
      break;
    case 'create':
      if (tool.diff) blocks.push(<DiffView key="diff" diff={tool.diff.text} truncated={tool.diff.truncated} cwd={cwd} />);
      else if (a.file_text != null) blocks.push(<CodeBlock key="file" code={String(a.file_text)} lang={langOf(a.path)} maxHeight={320} />);
      break;
    case 'task':
      if (a.prompt) blocks.push(<Markdown key="prompt" className="worklog-note" text={String(a.prompt)} />);
      if (output) blocks.push(<Well key="out" title="Result" text={output} />);
      break;
    default:
      if (tool.family === 'other' || tool.family === 'graysense' || tool.family === 'canvas' || tool.family === 'sql') {
        const shown = Object.keys(a).length ? JSON.stringify(a, null, 2) : '';
        if (shown) blocks.push(<Well key="args" title={tool.mcpServer ? `${tool.mcpServer} · arguments` : 'Arguments'} text={shown} />);
      }
      if (output) blocks.push(<Well key="out" title={tool.family === 'read' ? (a.path ? baseName(String(a.path)) : 'Contents') : 'Result'} text={output} />);
  }
  if (tool.progress && tool.state === 'running') blocks.push(<div key="prog" className="faint">{tool.progress}</div>);
  if (tool.error) blocks.push(<div key="err" className="step-error selectable">{tool.error}</div>);
  if (chips.length) blocks.push(<FileChips key="files" files={chips} />);
  if (!blocks.length) blocks.push(<div key="none" className="faint no-find">No details.</div>);
  return <div className="step-detail">{blocks}</div>;
}

function Step({ part, now, cwd }: { part: Part; now: number; cwd: string | null }) {
  const [userOpen, setOpen] = useState(false);
  const found = useContext(FindReveal);
  const revealed = found?.i === part.i && found.detail;
  useEffect(() => {
    if (revealed) setOpen(true);
  }, [revealed]);
  const open = userOpen || revealed;
  const it = part.item;
  if (part.t === 'note' && it.type === 'assistant') {
    return (
      <div className="worklog-note" data-find={part.i}>
        <Markdown text={it.text} streaming={!it.done} />
      </div>
    );
  }
  const { label, target } = stepRow(it);
  // What the agent thought, or a subagent's task, reads as words; paths and commands as code.
  const prose = it.type === 'reasoning' || it.type === 'subagent';
  let icon = 'circle-small';
  let meta: string | null = null;
  let metaTip: string | undefined;
  let stats: React.ReactNode = null;
  let state: 'running' | 'ok' | 'failed' = 'ok';
  let detail: React.ReactNode = null;
  let sub: React.ReactNode = null;
  switch (it.type) {
    case 'tool':
      icon = FAMILY_ICON[it.family];
      state = it.state;
      meta = it.state === 'running' ? duration(now - it.started) : it.state === 'failed' ? 'failed' : it.elapsed != null && it.elapsed >= 1 ? duration(it.elapsed * 1000) : null;
      if (it.diff) stats = <Stats added={it.diff.added} removed={it.diff.removed} />;
      detail = <ToolDetail tool={it} cwd={cwd} />;
      break;
    case 'reasoning':
      icon = 'lightbulb';
      state = it.done ? 'ok' : 'running';
      detail = (
        <div className="step-detail">
          <Markdown className="worklog-note" text={it.text} streaming={!it.done} />
        </div>
      );
      break;
    case 'subagent':
      icon = 'hubot';
      state = it.done == null ? 'running' : it.done ? 'ok' : 'failed';
      meta = plural(it.tools, 'step');
      if (it.done == null && it.current) sub = <div className="step-sub mono ellipsis">{it.current}</div>;
      break;
    case 'permission':
      icon = 'shield';
      meta = it.outcome;
      state = it.outcome === 'denied' ? 'failed' : 'ok';
      break;
    case 'ask':
      icon = 'question';
      meta = it.outcome;
      metaTip = it.outcome ?? undefined;
      break;
    case 'elicit':
      icon = 'edit';
      meta = it.outcome;
      metaTip = it.outcome ?? undefined;
      break;
    case 'plan':
      icon = 'checklist';
      meta = it.outcome;
      detail = (
        <div className="step-detail">
          <Markdown className="worklog-note" text={it.plan ?? it.summary} />
        </div>
      );
      break;
    case 'switch':
      icon = 'arrow-swap';
      meta = it.outcome;
      break;
  }
  return (
    <div className={`step ${state} ${open ? 'open' : ''}`} data-find={part.i}>
      <button type="button" className="step-row" onClick={() => detail && setOpen(!open)} aria-expanded={detail ? open : undefined}>
        <span className="step-ico">{state === 'running' ? <span className="spinner sm" /> : <Icon name={state === 'failed' ? 'error' : icon} />}</span>
        <span className="step-label">{label}</span>
        {target && <span className={`step-target${prose ? ' prose' : ''}`}>{target}</span>}
        {stats}
        {meta && <span className="step-meta" data-tip={metaTip}>{meta}</span>}
        {detail && <Icon name="chevron-right" className="step-caret" />}
      </button>
      {sub}
      {open && detail}
    </div>
  );
}

function kinds(steps: Part[]): { icon: string; n: number; tip: string }[] {
  const count = (f: (it: ItemDto) => boolean) => steps.filter((p) => f(p.item)).length;
  const out = [
    { icon: 'edit', n: count((it) => it.type === 'tool' && (it.family === 'edit' || it.family === 'create')), tip: 'files changed' },
    { icon: 'terminal', n: count((it) => it.type === 'tool' && it.family === 'shell'), tip: 'commands' },
    { icon: 'eye', n: count((it) => it.type === 'tool' && (it.family === 'read' || it.family === 'search')), tip: 'reads and searches' },
    { icon: 'globe', n: count((it) => it.type === 'tool' && it.family === 'web'), tip: 'web' },
    { icon: 'hubot', n: count((it) => it.type === 'subagent'), tip: 'subagents' },
  ];
  return out.filter((k) => k.n > 0);
}

/** What a prompt waiting for you says on the timeline. */
const WAITING: Partial<Record<ItemDto['type'], { icon: string; meta: string }>> = {
  permission: { icon: 'shield', meta: 'Waiting for your approval' },
  ask: { icon: 'question', meta: 'Waiting for your answer' },
  elicit: { icon: 'edit', meta: 'Waiting for your answer' },
  plan: { icon: 'checklist', meta: 'Waiting for your review' },
  switch: { icon: 'arrow-swap', meta: 'Waiting for you' },
};

/** A prompt waiting for you, where it came in the work: it sits above the message box, and this goes to it. */
function WaitingStep({ bay, part }: { bay: number; part: Part }) {
  const it = part.item;
  const row = stepRow(it);
  const [label, target] = it.type === 'permission' ? [it.what || row.label, it.command ?? it.fileName ?? it.url ?? it.paths[0] ?? (it.what ? it.summary : null)] : [row.label, row.target];
  const w = WAITING[it.type] ?? { icon: 'bell', meta: 'Waiting for you' };
  return (
    <div className="step waiting">
      <button type="button" className="step-row" data-tip="Go to it" onClick={() => revealPrompt(bay, part.i)}>
        <span className="step-ico">
          <Icon name={w.icon} />
        </span>
        <span className="step-label">{label}</span>
        {target && <span className="step-target">{target}</span>}
        <span className="step-meta">{w.meta}</span>
      </button>
    </div>
  );
}

function WorkLog({ bay, turn, agent, now, cwd }: { bay: number; turn: AgentTurn; agent: AgentDto | null; now: number; cwd: string | null }) {
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const [all, setAll] = useState(false);
  const steps = turn.parts.filter((p) => p.t === 'step' || p.t === 'note' || p.t === 'prompt');
  const found = useContext(FindReveal);
  const revealed = found != null && steps.some((p) => p.i === found.i);
  useEffect(() => {
    if (!revealed) return;
    setUserOpen(true);
    setAll(true);
  }, [revealed]);
  if (!steps.length && !turn.live) return null;
  const open = revealed || (userOpen ?? turn.live);
  const tools = steps.map((p) => p.item).filter((it): it is ToolDto => it.type === 'tool');
  const startedAt = tools.length ? Math.min(...tools.map((t) => t.started)) : null;
  const endedAt = tools.length ? Math.max(...tools.map((t) => t.started + (t.elapsed ?? 0) * 1000)) : null;
  const running = [...tools].reverse().find((t) => t.state === 'running');
  const waiting = turn.live && !!agent?.status.attention;
  // A tool's status names the tool ("Running powershell"); its step says it better.
  const phase = agent && agent.status.kind !== 'tool' ? agent.status.label : 'Working';
  const title = waiting
    ? 'Waiting for you'
    : turn.live
    ? // Open, the running step shows below: the head says what the turn is about.
      open
      ? (agent?.intent ?? phase)
      : (running?.label ?? agent?.intent ?? phase)
    : turn.took != null && turn.took > 1500
      ? `Worked for ${duration(turn.took)}`
      : startedAt && endedAt && endedAt - startedAt > 1500
        ? `Worked for ${duration(endedAt - startedAt)}`
        : 'Worked';
  const n = steps.filter((p) => p.t === 'step').length;
  const LIMIT = 8;
  const shown = open && !all && !revealed && turn.live && steps.length > LIMIT ? steps.slice(-LIMIT) : steps;
  return (
    <div className={`worklog ${turn.live ? 'live' : ''} ${open ? 'open' : ''}`}>
      <button type="button" className="worklog-head" onClick={() => setUserOpen(!open)} aria-expanded={open}>
        {waiting ? <Icon name="debug-pause" className="worklog-wait" /> : turn.live ? <span className="spinner sm" /> : <Icon name="pass" />}
        <span className={`worklog-title ${turn.live && !waiting ? 'shimmer' : ''}`}>{title}</span>
        {turn.live && agent?.busySince && <span className="live-time">{duration(now - agent.busySince)}</span>}
        {n > 0 && <span className="worklog-count">{plural(n, 'step')}</span>}
        {turn.tokens > 0 && <span className="worklog-count" data-tip="Tokens its model calls used, in and out">{human(turn.tokens)} tokens</span>}
        {!turn.live && (
          <span className="worklog-kinds">
            {kinds(steps).map((k) => (
              <span key={k.icon} data-tip={`${k.n} ${k.tip}`}>
                <Icon name={k.icon} />
                {k.n}
              </span>
            ))}
          </span>
        )}
        {n > 0 && <Icon name="chevron-right" className="worklog-caret" />}
      </button>
      {open && steps.length > 0 && (
        <div className="worklog-body">
          {shown.length < steps.length && (
            <button type="button" className="worklog-earlier" onClick={() => setAll(true)}>
              Show {plural(steps.length - shown.length, 'earlier step')}
            </button>
          )}
          {shown.map((p) => (p.t === 'prompt' ? <WaitingStep key={p.i} bay={bay} part={p} /> : <Step key={p.i} part={p} now={now} cwd={cwd} />))}
        </div>
      )}
    </div>
  );
}

function RecallChip({ item }: { item: RecallItem }) {
  const [open, setOpen] = useState(false);
  const notes = item.entries.filter((e) => e.kind === 'note').length;
  const others = item.entries.length - notes;
  const what = [notes ? plural(notes, 'note') : null, others ? plural(others, 'memory', 'memories') : null].filter(Boolean).join(' and ');
  return (
    <div className={`recall${open ? ' open' : ''}`}>
      <button type="button" className="memory-chip" aria-expanded={open} data-tip={open ? undefined : 'What the agent was given'} onClick={() => setOpen((o) => !o)}>
        <Icon name={notes && !others ? 'bookmark' : 'lightbulb-sparkle'} /> Used {what}
        <Icon name="chevron-right" className="worklog-caret" />
      </button>
      {open && <RecallList item={item} />}
    </div>
  );
}

/** What an agent was given from memory, each with a way to fix it. */
function RecallList({ item }: { item: RecallItem }) {
  const memories = useUi((s) => s.memory.memories);
  return (
    <ul className="recall-list">
      {item.entries.map((e) => {
        const m = memories.find((x) => x.id === e.id);
        const live = m && m.state !== 'archived';
        const note = e.kind === 'note';
        const edited = live && (m.text !== e.text || m.next !== e.next);
        return (
          <li key={e.id} className={live ? undefined : 'gone'}>
            <Icon name={note ? 'bookmark' : 'lightbulb'} />
            <span className="recall-copy">
              <span className="recall-reason">{e.reason}</span>
              <span className="recall-text selectable">{e.text}</span>
              {e.next && <span className="recall-text selectable">Next step: {e.next}</span>}
              {edited && <button type="button" className="link-btn" onClick={() => revealMemory(e.id)}>Edited since · Show current version</button>}
              {!live && <span className="recall-status">{m?.archivedReason ?? 'No longer saved'}</span>}
            </span>
            <span className="recall-actions">
              {m && (
                <button type="button" className="icon-btn sm" data-tip="Show in Memory" aria-label="Show in Memory" onClick={() => revealMemory(e.id)}>
                  <Icon name="go-to-file" />
                </button>
              )}
              {live && !note && (
                <button type="button" className="icon-btn sm" data-tip="Edit" aria-label="Edit" onClick={() => revealMemory(e.id, true)}>
                  <Icon name="edit" />
                </button>
              )}
              {live && m.state === 'active' && m.kind !== 'rule' && (
                <button
                  type="button"
                  className={`icon-btn sm${m.pinned ? ' active' : ''}`}
                  data-tip={m.pinned ? 'Unpin' : note ? 'Pin to the top of Notes' : 'Pin: always give agents this'}
                  aria-label={m.pinned ? 'Unpin' : 'Pin'}
                  aria-pressed={m.pinned}
                  onClick={() => void act({ type: 'memoryPin', id: e.id, pinned: !m.pinned })}
                >
                  <Icon name={m.pinned ? 'pinned' : 'pin'} />
                </button>
              )}
              {live && !note && !edited && (
                <button
                  type="button"
                  className="icon-btn sm"
                  data-tip="Wrong or outdated: forget it, and tell the agent"
                  aria-label="Wrong or outdated"
                  onClick={() => void act({ type: 'memoryFlag', id: e.id })}
                >
                  <Icon name="thumbsdown" />
                </button>
              )}
              {m?.state === 'archived' && m.archivedReason === 'Marked wrong' && (
                <button type="button" className="btn ghost sm" onClick={() => void act({ type: 'memoryRestore', id: e.id })}>
                  Undo
                </button>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function MemoryChip({ bay, i, item }: { bay: number; i: number; item: MemoryItem | RecallItem }) {
  if (item.type === 'recall') return <RecallChip item={item} />;
  return (
    <span className={`memory-chip ${item.undone ? 'undone' : ''}`} data-find={i}>
      <Icon name={item.learned ? 'sparkle' : 'lightbulb-sparkle'} />
      <span className="ellipsis">
        <b>{item.learned ? 'Learned' : 'Remembered'}</b> {item.text}
      </span>
      {!item.undone && (
        <>
          <button type="button" className="btn ghost sm" onClick={() => item.ids[0] && revealMemory(item.ids[0])}>
            View
          </button>
          <button type="button" className="btn ghost sm" onClick={() => void act({ type: 'forgetMemories', bay, index: i })}>
            Undo
          </button>
        </>
      )}
    </span>
  );
}

function Notice({ item, count = 1, find }: { item: NoticeItem; count?: number; find?: number }) {
  const icon = { info: 'info', ok: 'pass', warn: 'warning', error: 'error' }[item.level];
  return (
    <div className={`notice ${item.level} selectable`} data-find={find}>
      <Icon name={icon} />
      <span>{item.text}</span>
      {count > 1 && <span className="notice-count">×{count}</span>}
    </div>
  );
}

interface AgentTurnProps {
  bayId: number;
  turn: AgentTurn;
  /** Only for the live turn (its status and timing change constantly). */
  agent: AgentDto | null;
  sessionId: string | null;
  sessionTitle: string;
  /** The session's folder, which file paths show relative to. */
  cwd: string | null;
  /** The message this turn answered, when it can be retried (the last turn, settled). */
  retry: number | null;
  /** The conversation's last turn, settled: its actions stay in sight. */
  last: boolean;
  /** It came after the conversation was shown (it fades in). */
  fresh: boolean;
}

const sameTurn = (a: AgentTurnProps, b: AgentTurnProps) =>
  a.bayId === b.bayId &&
  a.agent === b.agent &&
  a.sessionId === b.sessionId &&
  a.sessionTitle === b.sessionTitle &&
  a.cwd === b.cwd &&
  a.retry === b.retry &&
  a.last === b.last &&
  a.fresh === b.fresh &&
  a.turn.live === b.turn.live &&
  a.turn.took === b.turn.took &&
  a.turn.tokens === b.turn.tokens &&
  a.turn.answer?.item === b.turn.answer?.item &&
  a.turn.parts.length === b.turn.parts.length &&
  a.turn.parts.every((p, i) => p.item === b.turn.parts[i].item && p.t === b.turn.parts[i].t && p.n === b.turn.parts[i].n);

const AgentTurnView = memo(function AgentTurnView({ bayId, turn, agent, sessionId, sessionTitle, cwd, retry, last, fresh }: AgentTurnProps) {
  const now = useNow(turn.live);
  const notices = turn.parts.filter((p) => p.t === 'notice');
  const memories = turn.parts.filter((p) => p.t === 'memory');
  const answer = turn.answer;
  const streaming = answer && !answer.item.done;
  const changed = useMemo(
    () =>
      turn.live
        ? []
        : filesChanged(
            turn.parts.map((p) => p.item).filter((it): it is ToolDto => it.type === 'tool'),
            cwd,
          ),
    [turn, cwd],
  );
  // Prompts waiting for you show above the message box (PromptDock); the work log marks where they came.
  return (
    <div className={`turn${last ? ' turn--last' : ''}${fresh ? ' turn--new' : ''}`}>
      <WorkLog bay={bayId} turn={turn} agent={agent} now={now} cwd={cwd} />
      {answer && (
        <div className="answer" data-find={answer.i}>
          <Answer text={answer.item.text} done={answer.item.done} />
          {streaming && <span className="stream-caret" />}
        </div>
      )}
      {turn.canvasIds && <CanvasLinks bay={bayId} ids={turn.canvasIds} />}
      {notices.map((p) => (
        <Notice key={p.i} item={p.item as NoticeItem} count={p.n} find={p.i} />
      ))}
      {changed.length > 0 && <FilesChanged files={changed} cwd={cwd} />}
      {memories.map((p) => (
        <MemoryChip key={p.i} bay={bayId} i={p.i} item={p.item as MemoryItem | RecallItem} />
      ))}
      {(answer?.item.done || retry !== null) && (
        <div className="msg-actions">
          {answer?.item.done && (
            <>
              <button type="button" className="icon-btn sm" data-tip="Copy" aria-label="Copy" onClick={() => void copyText(answer.item.text)}>
                <Icon name="copy" />
              </button>
              <button type="button" className="icon-btn sm" data-tip="Save to notes" aria-label="Save to notes" onClick={() => captureNote({ text: answer.item.text, session: sessionId, title: sessionTitle })}>
                <Icon name="bookmark" />
              </button>
            </>
          )}
          {retry !== null && (
            <span className="msg-retry">
              <button type="button" className="icon-btn sm" data-tip="Retry" aria-label="Retry" onClick={() => void act({ type: 'rewindStart', bay: bayId, index: retry, then: 'retry' })}>
                <Icon name="refresh" />
              </button>
              <button type="button" className="icon-btn sm" data-tip="Retry with another model" aria-label="Retry with another model" onClick={(e) => retryMenu(e.currentTarget, bayId, retry)}>
                <Icon name="chevron-down" />
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}, sameTurn);

/** Your message folds past this height (px), with Show more; a little over isn't worth folding. */
const FOLD = 320;

function UserMessage({ text, files, queued, find }: { text: string; files: string[]; queued?: boolean; find?: number }) {
  const images = files.filter(isImagePath);
  const others = files.filter((f) => !isImagePath(f));
  const bubble = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  // Find opens a folded message when what it found is in it.
  const found = useContext(FindReveal);
  const folded = long && !open && !(find != null && found?.i === find);
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!el) return;
    // Its text's whole height, folded or not.
    const measure = () => setLong(el.scrollHeight > FOLD + 80);
    measure();
    // A conversation that was hidden when it drew is measured once it shows.
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  const chip = (f: string) => (
    <span key={f} className="file-chip" data-tip={f !== baseName(f) ? f : undefined}>
      <Icon name="file" /> <span className="ellipsis">{chipName(f)}</span>
    </span>
  );
  return (
    <div className="user-msg">
      {images.length > 0 && (
        <div className="user-images">
          {images.map((f) => (
            <ImageThumb key={f} path={f} fallback={chip(f)} />
          ))}
        </div>
      )}
      <div className={`user-bubble${queued ? ' queued' : ''}${folded ? ' folded' : ''}`} data-find={find}>
        <div ref={bubble} className="user-text">
          {text}
        </div>
      </div>
      {long && (
        <button type="button" className="user-more" aria-expanded={!folded} onClick={() => setOpen(folded)}>
          {folded ? 'Show more' : 'Show less'}
        </button>
      )}
      {others.length > 0 && <div className="user-files">{others.map(chip)}</div>}
    </div>
  );
}

const UserTurnView = memo(function UserTurnView({
  bayId,
  i,
  it,
  canRewind,
  sessionId,
  sessionTitle,
  fresh,
}: {
  bayId: number;
  i: number;
  it: UserItem;
  canRewind: boolean;
  sessionId: string | null;
  sessionTitle: string;
  fresh: boolean;
}) {
  const rewindable = canRewind && !!it.eventId;
  const forkable = !!sessionId && !!it.eventId;
  const more = (anchor: Element) =>
    showMenu(anchor, [
      ...(rewindable ? [{ label: 'Undo from here', icon: 'discard', tip: 'Go back to just before this message; it returns to the message box', onSelect: () => void act({ type: 'rewindStart', bay: bayId, index: i, then: 'undo' }) }] : []),
      ...(forkable
        ? [
            { label: 'Fork into a new session', icon: 'repo-forked', tip: 'A new session with the conversation up to this message, which goes in its message box', onSelect: () => void act({ type: 'fork', bay: bayId, index: i }) },
            { label: 'Fork into a separate copy', icon: 'git-branch', tip: 'Continue in a Git worktree with the files as they are now, including uncommitted edits', onSelect: () => void act({ type: 'fork', bay: bayId, index: i, worktree: true }) },
          ]
        : []),
      ...(rewindable || forkable ? [{ sep: true } as const] : []),
      { label: 'Save as a prompt…', icon: 'symbol-snippet', onSelect: () => openOverlay({ kind: 'savePrompt', text: it.text }) },
      { label: 'Save to notes', icon: 'bookmark', onSelect: () => captureNote({ text: it.text, session: sessionId, title: sessionTitle }) },
    ]);
  return (
    <div className={fresh ? 'turn turn--user turn--new' : 'turn turn--user'}>
      <UserMessage text={it.text} files={it.files} find={i} />
      <div className="msg-actions">
        <button type="button" className="icon-btn sm" data-tip="Copy" aria-label="Copy" onClick={() => void copyText(it.text)}>
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="icon-btn sm"
          data-tip={rewindable ? 'Edit and send again' : 'Copy to the message box'}
          aria-label={rewindable ? 'Edit and send again' : 'Copy to the message box'}
          onClick={() => {
            if (rewindable) {
              void act({ type: 'rewindStart', bay: bayId, index: i, then: 'edit' });
              return;
            }
            setDraft(bayId, it.text);
            focusComposer(bayId);
          }}
        >
          <Icon name="edit" />
        </button>
        <button type="button" className="icon-btn sm" data-tip="More" aria-label="More" aria-haspopup="menu" onClick={(e) => more(e.currentTarget)}>
          <Icon name="ellipsis" />
        </button>
      </div>
    </div>
  );
});

/** Pick a model to retry a message on. */
function retryMenu(anchor: Element, bay: number, index: number) {
  const { app, bays } = useUi.getState();
  const current = bays.find((b) => b.id === bay)?.agent?.model ?? app?.runtimeModel ?? null;
  const models = app?.models ?? [];
  showMenu(
    anchor,
    [
      { section: 'Retry with' },
      ...(models.length
        ? models.map((m) => ({
            label: m.name,
            detail: m.multiplier != null ? `${Number(m.multiplier.toFixed(2))}×` : undefined,
            checked: m.id === current,
            onSelect: () => void act({ type: 'rewindStart', bay, index, then: 'retry', model: m.id }),
          }))
        : [{ label: 'Loading models…', disabled: true, onSelect: () => {} }]),
    ],
    { above: true },
  );
}

/** A message sent mid-turn, until the agent reads it. */
/** A message waiting for the agent: change it, send it at its next step, or take it back while it waits. */
function QueuedTurnView({ bayId, m }: { bayId: number; m: QueuedMessage }) {
  const key = m.key;
  return (
    <div className="turn turn--user turn--new">
      <UserMessage text={m.text} files={m.files} queued />
      <span className="turn-queued">{m.steer ? 'Steering: Copilot reads this at its next step' : 'Queued: sends when the agent is ready'}</span>
      {key != null && (
        <div className="msg-actions">
          <button type="button" className="icon-btn sm" data-tip="Edit" aria-label="Edit" onClick={() => void act({ type: 'queueEdit', bay: bayId, key })}>
            <Icon name="edit" />
          </button>
          {!m.steer && (
            <button type="button" className="icon-btn sm" data-tip="Send now: Copilot reads it at its next step" aria-label="Send now" onClick={() => void act({ type: 'queueSendNow', bay: bayId, key })}>
              <Icon name="arrow-up" />
            </button>
          )}
          <button type="button" className="icon-btn sm" data-tip="Remove" aria-label="Remove" onClick={() => void act({ type: 'queueRemove', bay: bayId, key })}>
            <Icon name="trash" />
          </button>
        </div>
      )}
    </div>
  );
}

/** Where a resumed session left off, from what was learned when it was last used. */
function HandoffCard({ bayId, handoff }: { bayId: number; handoff: HandoffDto }) {
  const dismiss = () => void act({ type: 'handoffDismiss', bay: bayId });
  const next = handoff.next;
  return (
    <section className="handoff" aria-label="Where you left off">
      <div className="handoff-head">
        <Icon name="history" />
        <b>Where you left off</b>
        <span className="faint">{agoLong(handoff.at / 1000)}</span>
        <button type="button" className="icon-btn sm" data-tip="Dismiss" aria-label="Dismiss" onClick={dismiss}>
          <Icon name="close" />
        </button>
      </div>
      <p>{handoff.summary}</p>
      {next && (
        <div className="handoff-next">
          <span>
            <span className="faint">Next: </span>
            {next}
          </span>
          <button
            type="button"
            className="btn sm ghost"
            data-tip="Remove this from Next up and keep the session summary"
            onClick={() => void act({ type: 'handoffDismiss', bay: bayId, complete: true })}
          >
            Clear next step
          </button>
          <button
            type="button"
            className="btn sm"
            data-tip="Put this in the message box"
            onClick={() => {
              const draft = useUi.getState().drafts[bayId];
              if (draft === next || draft?.startsWith(`${next}\n\n`)) focusComposer(bayId);
              else fillDraft(bayId, next);
              dismiss();
            }}
          >
            Continue
          </button>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ transcript

const PAGE = 60;
/** How many earlier items to ask the core for at a time. */
const EARLIER = 300;

/** More items than this arriving at once is the conversation being read in, not a new turn. */
const BURST = 20;

/**
 * Where turns that fade in start: the conversation's length when it was first shown. What's read in
 * at once (a resumed session's history) or taken back (undo) moves it, so only turns that come as
 * you watch fade in.
 */
function useFreshFrom(len: number): number {
  const from = useRef(len);
  const last = useRef(len);
  if (len - last.current > BURST || len < last.current) from.current = len;
  last.current = len;
  return from.current;
}

/** An answer as it streams in, revealed smoothly (Settings › Appearance › Smooth streaming). */
function Answer({ text, done }: { text: string; done: boolean }) {
  const smooth = useUi((s) => s.settings?.smooth_streaming ?? true);
  const shown = useSmoothText(text, smooth && !done && !reducedMotion());
  return <Markdown text={shown} streaming={!done} />;
}

/** Where a reply can quote from: answers, and the details and notes of steps (diffs attach lines instead). */
const QUOTABLE = '.answer, .step-detail, .worklog-note';

/** What a selection in the transcript gives a reply to quote (prose quoted, code and output fenced), and where it ends on screen. */
export function quotable(root: Element, sel: Selection | null): { text: string; rect: DOMRect | null } | null {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  const at = (n: Node) => (n instanceof Element ? n : n.parentElement);
  const a = at(r.startContainer);
  const b = at(r.endContainer);
  if (!a || !b || !root.contains(a) || !root.contains(b)) return null;
  if (!a.closest(QUOTABLE) || !b.closest(QUOTABLE) || a.closest('.diff-view') || b.closest('.diff-view')) return null;
  const text = sel.toString();
  if (!text.trim()) return null;
  const pre = a.closest('pre');
  const rects = r.getClientRects?.();
  const rect = rects?.length ? rects[rects.length - 1] : (r.getBoundingClientRect?.() ?? null);
  return { text: quoteFor(text, !!pre && pre === b.closest('pre')), rect };
}

/** Selecting text in an answer or a step offers to quote it in your reply. */
function QuoteSelection({ bay, scroller }: { bay: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const [quote, setQuote] = useState<{ text: string; x: number; y: number } | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const pick = () => {
      const q = quotable(el, window.getSelection());
      setQuote(q ? { text: q.text, x: q.rect?.right ?? 0, y: q.rect?.bottom ?? 0 } : null);
    };
    const changed = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed) setQuote(null);
    };
    const away = () => setQuote(null);
    el.addEventListener('mouseup', pick);
    el.addEventListener('keyup', pick);
    el.addEventListener('scroll', away, { passive: true });
    document.addEventListener('selectionchange', changed);
    return () => {
      el.removeEventListener('mouseup', pick);
      el.removeEventListener('keyup', pick);
      el.removeEventListener('scroll', away);
      document.removeEventListener('selectionchange', changed);
    };
  }, [scroller]);
  if (!quote) return null;
  return createPortal(
    <button
      type="button"
      className="quote-btn"
      style={{ left: Math.min(Math.max(8, quote.x - 60), window.innerWidth - 160), top: Math.min(quote.y + 6, window.innerHeight - 40) }}
      // Keep the selection while clicking.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        // Below the quote is where you write, unless you'd started already.
        fillDraft(bay, useUi.getState().drafts[bay]?.trim() ? quote.text : `${quote.text}\n\n`);
        window.getSelection()?.removeAllRanges();
        setQuote(null);
      }}
    >
      <Icon name="quote" /> Quote in reply
    </button>,
    document.body,
  );
}

export function Transcript({ bay, items, visible }: { bay: BayDto; items: ItemDto[]; visible: boolean }) {
  const agent = bay.agent!;
  const showReasoning = useUi((s) => s.settings?.show_reasoning ?? true);
  // A long conversation's earlier items stay in the core until asked for.
  const from = useUi((s) => s.transcriptFrom[bay.id] ?? 0);
  const live = agent.status.busy || agent.status.attention || agent.status.kind === 'booting';
  const blocks = useMemo(() => group(items, live, showReasoning), [items, live, showReasoning]);
  const since = useFreshFrom(items.length);
  const [limit, setLimit] = useState(PAGE);
  const scroller = useRef<HTMLDivElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const saved = useRef(0);
  const [away, setAway] = useState(false);

  // Find: every match in the conversation; the one it's on (from the latest, at first) is shown.
  const [find, setFind] = useState<string | null>(null);
  const [cur, setCur] = useState(-1);
  const [nudge, setNudge] = useState(0);
  const findBox = useRef<HTMLInputElement>(null);
  const shownAt = useRef('');
  const cwd = bay.cwd || null;
  const hits = useMemo(() => (find ? findHits(blocks, find, cwd) : []), [blocks, find, cwd]);
  const at = hits.length ? (cur < 0 ? hits.length - 1 : Math.min(cur, hits.length - 1)) : -1;
  const hit = at >= 0 ? hits[at] : null;
  const hitI = hit?.i;
  const inDetail = hit?.part === 'detail';
  const revealed = useMemo(() => (hitI == null ? null : { i: hitI, detail: inDetail }), [hitI, inDetail]);
  const need = hit ? blocks.length - hit.block : 0;
  const lim = Math.max(limit, need);

  useEffect(() => {
    if (cur < 0 && hits.length) setCur(hits.length - 1);
  }, [cur, hits.length]);

  useEffect(() => {
    if (need > limit) setLimit(need);
  }, [need, limit]);

  useEffect(() => {
    const open = (e: Event) => {
      if ((e as CustomEvent).detail !== bay.id) return;
      setFind((f) => f ?? '');
      requestAnimationFrame(() => {
        findBox.current?.focus();
        findBox.current?.select();
      });
    };
    window.addEventListener('gs-chat-find', open);
    return () => window.removeEventListener('gs-chat-find', open);
  }, [bay.id]);

  // Finding needs the whole conversation.
  const finding = find != null;
  useEffect(() => {
    if (finding && from > 0) void act({ type: 'transcriptWindow', bay: bay.id, from: 0 });
  }, [finding, from, bay.id]);

  useEffect(() => {
    const re = find == null ? null : matcher(find);
    const el = feed.current;
    const sc = scroller.current;
    if (!re || !el || !sc || !visible) {
      paint(bay.id, null);
      if (!re) shownAt.current = '';
      return;
    }
    const frame = requestAnimationFrame(() => {
      // The conversation, and the prompts waiting above the message box.
      const root = el.closest('.chat') ?? el;
      const all = Array.from(root.querySelectorAll('[data-find]')).flatMap((n) => rangesIn(n, re));
      let now: Range | null = null;
      if (hit) {
        const host = root.querySelector(`[data-find="${hit.i}"]`);
        const scope = host && hit.part !== 'text' ? host.querySelector(hit.part === 'row' ? '.step-row' : '.step-detail') : host;
        const mine = scope ? rangesIn(scope, re) : [];
        now = mine[Math.min(hit.n, mine.length - 1)] ?? null;
        const key = `${find}\n${hit.i}\n${hit.part}\n${hit.n}`;
        if (host && shownAt.current !== key) {
          shownAt.current = key;
          if (sc.contains(host)) {
            stick.current = false;
            reveal(now ?? host, sc);
          } else {
            // A waiting prompt, above the message box: bring the match into view within it (down a long diff, say).
            const dock = host.closest<HTMLElement>('.prompt-dock');
            if (dock) reveal(now ?? host, dock);
          }
        }
      }
      paint(bay.id, all, now);
    });
    return () => cancelAnimationFrame(frame);
  }, [find, hits, hit, lim, visible, nudge, bay.id]);

  useEffect(() => () => paint(bay.id, null), [bay.id]);

  const go = (step: number) => {
    if (!hits.length) return;
    setCur((at + step + hits.length) % hits.length);
    shownAt.current = '';
    setNudge((n) => n + 1);
  };
  const closeFind = () => {
    setFind(null);
    setCur(-1);
    focusComposer(bay.id);
  };

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    if (stick.current) toBottom();
  }, [blocks]);

  useEffect(() => {
    const el = feed.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const latest = (e: Event) => {
      if ((e as CustomEvent).detail !== bay.id) return;
      stick.current = true;
      setAway(false);
      requestAnimationFrame(toBottom);
    };
    window.addEventListener('gs-chat-latest', latest);
    return () => window.removeEventListener('gs-chat-latest', latest);
  }, [bay.id]);

  useLayoutEffect(() => {
    if (!visible) return;
    const el = scroller.current;
    if (!el) return;
    if (stick.current) toBottom();
    else el.scrollTop = saved.current;
  }, [visible]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el || !visible) return;
    saved.current = el.scrollTop;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    stick.current = atBottom;
    setAway(!atBottom);
  };

  const shown = blocks.length > lim ? blocks.slice(blocks.length - lim) : blocks;
  const title = bay.title;
  // The last answer can be retried: the message before it is rewound to and sent again.
  const lastBlock = blocks[blocks.length - 1];
  const asked = blocks[blocks.length - 2];
  const retryAt = agent.canRewind && lastBlock?.kind === 'agent' && !lastBlock.live && asked?.kind === 'user' && asked.item.eventId ? asked.i : null;
  return (
    <AvailableCanvases.Provider value={agent.canvases}>
      {find != null && (
        <div className="term-find chat-find" role="search">
          <input
            ref={findBox}
            className="input"
            autoFocus
            spellCheck={false}
            placeholder="Find in conversation"
            aria-label="Find in conversation"
            value={find}
            onChange={(e) => {
              setFind(e.target.value);
              setCur(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                go(e.shiftKey ? -1 : 1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeFind();
              }
            }}
          />
          <span className="find-count" aria-live="polite">
            {!find.trim() ? '' : from > 0 ? 'Loading the whole conversation…' : hits.length ? `${at + 1} of ${hits.length}` : 'No results'}
          </span>
          <button type="button" className="icon-btn sm" data-tip="Previous" data-keys="Shift+Enter" aria-label="Previous match" disabled={!hits.length} onClick={() => go(-1)}>
            <Icon name="arrow-up" />
          </button>
          <button type="button" className="icon-btn sm" data-tip="Next" data-keys="Enter" aria-label="Next match" disabled={!hits.length} onClick={() => go(1)}>
            <Icon name="arrow-down" />
          </button>
          <button type="button" className="icon-btn sm" data-tip="Close" data-keys="Esc" aria-label="Close find" onClick={closeFind}>
            <Icon name="close" />
          </button>
        </div>
      )}
      <div className="chat-pane">
        <div className="chat-scroll" ref={scroller} onScroll={onScroll}>
          <div className="chat-feed" ref={feed}>
            {(shown.length < blocks.length || from > 0) && (
              <button
                type="button"
                className="btn ghost sm chat-earlier"
                onClick={() => {
                  // Past what's here, the core sends the turns before it.
                  if (shown.length >= blocks.length) void act({ type: 'transcriptWindow', bay: bay.id, from: Math.max(0, from - EARLIER) });
                  setLimit(lim + PAGE);
                }}
              >
                Show earlier messages
              </button>
            )}
            <FindReveal.Provider value={revealed}>
              {shown.map((b) =>
                b.kind === 'user' ? (
                  <UserTurnView key={b.key} bayId={bay.id} i={b.i} it={b.item} canRewind={agent.canRewind} sessionId={agent.sessionId} sessionTitle={title} fresh={b.i >= since} />
                ) : (
                  <AgentTurnView
                    key={b.key}
                    bayId={bay.id}
                    turn={b}
                    agent={b.live ? agent : null}
                    sessionId={agent.sessionId}
                    sessionTitle={title}
                    cwd={cwd}
                    retry={b === lastBlock ? retryAt : null}
                    last={b === lastBlock && !b.live}
                    fresh={Number(b.key.slice(1)) >= since}
                  />
                ),
              )}
            </FindReveal.Provider>
            {agent.queued.map((m, i) => (
              <QueuedTurnView key={`queued-${i}`} bayId={bay.id} m={m} />
            ))}
            {agent.handoff && !agent.status.busy && <HandoffCard bayId={bay.id} handoff={agent.handoff} />}
          </div>
        </div>
        {away && (
          <button
            type="button"
            className="jump-latest"
            onClick={() => {
              stick.current = true;
              setAway(false);
              toBottom();
            }}
          >
            <Icon name="arrow-down" /> Jump to latest
          </button>
        )}
      </div>
      <QuoteSelection bay={bay.id} scroller={scroller} />
    </AvailableCanvases.Provider>
  );
}
