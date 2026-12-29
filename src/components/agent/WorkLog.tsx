import { createContext, memo, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { duration, human, plural } from '../../lib/format';
import type { AgentDto, ItemDto, NoticeItem, StatusDto } from '../../lib/types';
import { Icon } from '../Icon';
import { CopyButton, Markdown, RunButton } from '../Markdown';
import { Shimmer } from '../Shimmer';
import { ReadingHistory } from './scroll';
import { SubagentCard, subagentState } from './SubagentCard';
import { type Part, stepRow, type ToolRow, type Work } from './turns';

/** The step a find is on: its work log opens, and so does the step when the match is inside it. */
export const FindReveal = createContext<{ i: number; detail: boolean } | null>(null);

export type Activity = Pick<AgentDto, 'busySince' | 'intent'> & { status: Pick<StatusDto, 'kind' | 'attention' | 'label'> };

/** The time, every second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

const FAMILY_ICON: Record<ToolRow['family'], string> = {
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

export function Stats({ added, removed }: { added?: number | null; removed?: number | null }) {
  if (!added && !removed) return null;
  return (
    <span className="diff-stats">
      {!!added && <span className="stat-add">+{added}</span>}
      {!!removed && <span className="stat-del">−{removed}</span>}
    </span>
  );
}

/** `lang`: a command, written for this shell. */
export function Well({ title, text, cmd, lang }: { title?: string; text: string; cmd?: boolean; lang?: string }) {
  return (
    <div className="well">
      {title && (
        <div className="well-head">
          <span className="ellipsis grow">{title}</span>
          {lang && <RunButton command={text} lang={lang} />}
          <CopyButton text={text} />
        </div>
      )}
      <pre className={cmd ? 'cmd' : ''}>{text}</pre>
    </div>
  );
}

/** It's still going: its row says for how long. */
const atWork = (it: Part<ToolRow>['item']) => (it.type === 'tool' ? it.state === 'running' : it.type === 'subagent' && subagentState(it) === 'running');

interface StepProps<T extends ToolRow> {
  part: Part<T>;
  /** Only looked at while it's at work. */
  now: number;
  toolDetail: (tool: T) => ReactNode;
  onSubagent?: (id: string) => void;
  showThinking?: boolean;
}

function StepRow<T extends ToolRow>({ part, now, toolDetail, onSubagent, showThinking }: StepProps<T>) {
  const [userOpen, setOpen] = useState<boolean | null>(null);
  const found = useContext(FindReveal);
  const revealed = found?.i === part.i && found.detail;
  useEffect(() => {
    if (revealed) setOpen(true);
  }, [revealed]);
  const it = part.item;
  const open = revealed || (userOpen ?? (!!showThinking && it.type === 'reasoning' && !it.done));
  if (part.t === 'note' && it.type === 'assistant') {
    return (
      <div className="worklog-note" data-find={part.i}>
        <Markdown text={it.text} streaming={!it.done} />
      </div>
    );
  }
  if (it.type === 'subagent') {
    // A host that doesn't say which one it is (Remote) can't show what it did.
    const show = onSubagent && it.id ? () => onSubagent(it.id) : undefined;
    return (
      <div className={`step subagent ${subagentState(it) === 'running' ? 'running' : ''}`} data-find={part.i}>
        <SubagentCard x={it} now={now} onOpen={show} />
      </div>
    );
  }
  const { label, target } = stepRow(it);
  // What it thought, or a subagent's name: words, not code.
  const prose = it.type === 'reasoning' || (it.type === 'tool' && it.family === 'task');
  let icon = 'circle-small';
  let meta: string | null = null;
  let metaTip: string | undefined;
  let stats: ReactNode = null;
  let state: 'running' | 'ok' | 'failed' = 'ok';
  let detail: ReactNode = null;
  switch (it.type) {
    case 'tool':
      icon = FAMILY_ICON[it.family];
      state = it.state;
      meta = it.state === 'running' ? duration(Math.max(0, now - it.started)) : it.state === 'failed' ? 'failed' : it.elapsed != null && it.elapsed >= 1 ? duration(it.elapsed * 1000) : null;
      if (it.diff) stats = <Stats added={it.diff.added} removed={it.diff.removed} />;
      detail = toolDetail(it);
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
    case 'permission':
      icon = 'shield';
      meta = it.outcome;
      state = it.outcome === 'denied' ? 'failed' : 'ok';
      break;
    case 'ask':
    case 'elicit':
      icon = it.type === 'ask' ? 'question' : 'edit';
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
        {state === 'running' ? <Shimmer className="step-label" text={label} /> : <span className="step-label">{label}</span>}
        {target && !(showThinking && open && it.type === 'reasoning') && <span className={`step-target${prose ? ' prose' : ''}`}>{target}</span>}
        {stats}
        {meta && <span className="step-meta" data-tip={metaTip}>{meta}</span>}
        {detail && <Icon name="chevron-right" className="step-caret" />}
      </button>
      {open && detail}
    </div>
  );
}

/** A turn can take thousands of steps, and its log renders at every update and every second: only the steps that changed do. */
const Step = memo(StepRow, (a, b) =>
  a.part.item === b.part.item && a.part.t === b.part.t && a.part.i === b.part.i &&
  a.now === b.now && a.toolDetail === b.toolDetail && a.onSubagent === b.onSubagent && a.showThinking === b.showThinking) as typeof StepRow;

function kinds(steps: Part<ToolRow>[]): { icon: string; n: number; tip: string }[] {
  const count = (f: (it: Part<ToolRow>['item']) => boolean) => steps.filter((p) => f(p.item)).length;
  const out = [
    { icon: 'edit', n: count((it) => it.type === 'tool' && (it.family === 'edit' || it.family === 'create')), tip: 'files changed' },
    { icon: 'terminal', n: count((it) => it.type === 'tool' && it.family === 'shell'), tip: 'commands' },
    { icon: 'eye', n: count((it) => it.type === 'tool' && (it.family === 'read' || it.family === 'search')), tip: 'reads and searches' },
    { icon: 'globe', n: count((it) => it.type === 'tool' && it.family === 'web'), tip: 'web' },
    { icon: 'hubot', n: count((it) => it.type === 'subagent'), tip: 'subagents' },
  ];
  return out.filter((k) => k.n > 0);
}

const WAITING: Partial<Record<ItemDto['type'], { icon: string; meta: string }>> = {
  permission: { icon: 'shield', meta: 'Waiting for your approval' },
  ask: { icon: 'question', meta: 'Waiting for your answer' },
  elicit: { icon: 'edit', meta: 'Waiting for your answer' },
  plan: { icon: 'checklist', meta: 'Waiting for your review' },
  switch: { icon: 'arrow-swap', meta: 'Waiting for you' },
};

function WaitingStep({ part, onPrompt }: { part: Part<ToolRow>; onPrompt: (i: number) => void }) {
  const it = part.item;
  const row = stepRow(it);
  const [label, target] = it.type === 'permission' ? [it.what || row.label, it.command ?? it.fileName ?? it.url ?? it.paths[0] ?? (it.what ? it.summary : null)] : [row.label, row.target];
  const w = WAITING[it.type] ?? { icon: 'bell', meta: 'Waiting for you' };
  return (
    <div className="step waiting">
      <button type="button" className="step-row" data-tip="Go to it" onClick={() => onPrompt(part.i)}>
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

interface WorkLogProps<T extends ToolRow> {
  turn: Work<T>;
  latestAnswer?: boolean;
  agent?: Activity | null;
  toolDetail: (tool: T) => ReactNode;
  onPrompt?: (i: number) => void;
  /** Show what a subagent said and did. */
  onSubagent?: (id: string) => void;
  showThinking?: boolean;
  /** Unfolded, when the steps are all there is to see. */
  startOpen?: boolean;
}

/** Steps a live log shows, and one you open (then as many more at a time). */
const LIVE_STEPS = 8;
const STEP_PAGE = 200;
/** A live log followed to its end lets go of the steps kept for a reader once this many more have come, down to about a tall screen of them. */
const MOVED_ON = 100;
const KEPT = 80;

export function WorkLog<T extends ToolRow>({ turn, latestAnswer, agent, toolDetail, onPrompt, onSubagent, showThinking, startOpen }: WorkLogProps<T>) {
  const now = useNow(turn.live);
  const [userOpen, setUserOpen] = useState<boolean | null>(startOpen && !turn.live ? true : null);
  const [autoOpen, setAutoOpen] = useState(turn.live);
  /** The first step kept in the log for a reader, and how many there were when they last did something in it. */
  const [kept, setKept] = useState<{ from: number; at: number } | null>(null);
  const steps = turn.parts.filter((p) => p.t === 'step' || p.t === 'note' || p.t === 'prompt');
  const start = Math.max(0, steps.length - (turn.live || autoOpen ? LIVE_STEPS : STEP_PAGE));
  const body = useRef<HTMLDivElement>(null);
  const reading = useContext(ReadingHistory);
  const [hovered, setHovered] = useState(false);
  // On a short page there isn't enough scroll to absorb a fold. Leave the log in place
  // until the next turn instead of pulling the answer up as the reader reaches it.
  useLayoutEffect(() => {
    if (turn.live) {
      setAutoOpen(true);
      return;
    }
    if (!autoOpen || hovered || userOpen != null || startOpen) return;
    const log = body.current?.parentElement;
    const pane = log?.closest('.chat-scroll');
    if (latestAnswer && log && pane?.clientHeight && pane.scrollHeight - pane.clientHeight < log.offsetHeight) return;
    setAutoOpen(false);
  }, [turn.live, autoOpen, userOpen, hovered, latestAnswer, startOpen]);
  // Don't fold a live log away under a reader, or drop the step they're inspecting from the window.
  const keepOpen = () => {
    setUserOpen(true);
    setKept((k) => ({ from: k?.from ?? start, at: steps.length }));
  };
  useEffect(() => {
    if (!reading || !turn.live || !body.current) return;
    const log = body.current.getBoundingClientRect();
    const pane = body.current.closest('.chat-scroll')?.getBoundingClientRect();
    if (pane && log.bottom > pane.top && log.top < pane.bottom) keepOpen();
  }, [reading, turn.live]);
  // Back at the end of a turn that goes on for hours, the log would only ever grow.
  const movedOn = turn.live && !reading && kept != null && steps.length - kept.at >= MOVED_ON;
  useEffect(() => {
    if (movedOn) setKept((k) => k && { from: Math.max(k.from, steps.length - KEPT), at: steps.length });
  }, [movedOn, steps.length]);
  const found = useContext(FindReveal);
  const foundAt = found == null ? -1 : steps.findIndex((p) => p.i === found.i);
  const revealed = foundAt >= 0;
  useEffect(() => {
    if (foundAt < 0) return;
    setUserOpen(true);
    setKept((k) => ({ from: Math.min(k?.from ?? start, foundAt), at: steps.length }));
    // Where it was found: not again as steps are added.
  }, [foundAt]);
  if (!steps.length && (!turn.live || latestAnswer)) return null;
  const open = revealed || (userOpen ?? autoOpen);
  const tools = steps.map((p) => p.item).filter((it): it is T => it.type === 'tool');
  const startedAt = tools.length ? Math.min(...tools.map((t) => t.started)) : null;
  const endedAt = tools.length ? Math.max(...tools.map((t) => t.started + (t.elapsed ?? 0) * 1000)) : null;
  const running = tools.findLast((t) => t.state === 'running');
  const waiting = turn.live && !!agent?.status.attention;
  const phase = agent && agent.status.kind !== 'tool' ? agent.status.label : 'Working';
  const title = waiting
    ? 'Waiting for you'
    : turn.live
    ? open
      ? (agent?.intent ?? phase)
      : (running?.label ?? agent?.intent ?? phase)
    : turn.took != null && turn.took > 1500
      ? `Worked for ${duration(turn.took)}`
      : startedAt && endedAt && endedAt - startedAt > 1500
        ? `Worked for ${duration(endedAt - startedAt)}`
        : 'Worked';
  const n = steps.filter((p) => p.t === 'step').length;
  // (A turn taken back can come again shorter.)
  const from = Math.min(kept?.from ?? start, revealed ? foundAt : Infinity, Math.max(0, steps.length - 1));
  // Subagents still at work stay in sight, however much was done since they were started.
  const shown = from > 0 ? steps.filter((p, i) => i >= from || (p.item.type === 'subagent' && subagentState(p.item) === 'running')) : steps;
  const hidden = steps.length - shown.length;
  return (
    <div className={`worklog ${turn.live ? 'live' : ''} ${open ? 'open' : ''}`}>
      <button type="button" className="worklog-head" onClick={() => setUserOpen(!open)} aria-expanded={open}>
        {waiting ? <Icon name="debug-pause" className="worklog-wait" /> : turn.live ? <span className="spinner sm" /> : <Icon name="pass" />}
        <span className="worklog-title">{title}</span>
        {turn.live && agent?.busySince && <span className="live-time">{duration(Math.max(0, now - agent.busySince))}</span>}
        {(n > 0 || turn.live) && <span className="worklog-count">{n > 0 ? plural(n, 'step') : null}</span>}
        {(turn.tokens > 0 || turn.live) && <span className="worklog-count" data-tip="Tokens its model calls used, in and out">{turn.tokens > 0 ? `${human(turn.tokens)} tokens` : null}</span>}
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
        {steps.length > 0 && <Icon name="chevron-right" className="worklog-caret" />}
      </button>
      {open && steps.length > 0 && (
        <div className="worklog-body" ref={body} onPointerDownCapture={keepOpen} onFocusCapture={keepOpen} onClickCapture={keepOpen}
          onMouseEnter={() => turn.live && setHovered(true)} onMouseLeave={() => setHovered(false)}>
          {hidden > 0 && (
            <div className="worklog-earlier">
              <button type="button" onClick={() => setKept({ from: Math.max(0, from - STEP_PAGE), at: steps.length })}>
                Show {plural(Math.min(hidden, STEP_PAGE), 'earlier step')}
              </button>
              {hidden > STEP_PAGE && (
                <button type="button" onClick={() => setKept({ from: 0, at: steps.length })}>
                  Show all {hidden.toLocaleString()}
                </button>
              )}
            </div>
          )}
          {shown.map((p) => p.t === 'prompt' && onPrompt
            ? <WaitingStep key={p.i} part={p} onPrompt={onPrompt} />
            : <Step key={p.i} part={p} now={atWork(p.item) ? now : 0} toolDetail={toolDetail} onSubagent={onSubagent} showThinking={showThinking} />)}
        </div>
      )}
    </div>
  );
}

export function Notice({ item, count = 1, find }: { item: NoticeItem; count?: number; find?: number }) {
  const icon = { info: 'info', ok: 'pass', warn: 'warning', error: 'error' }[item.level];
  return (
    <div className={`notice ${item.level} selectable`} data-find={find}>
      <Icon name={icon} />
      <span>{item.text}</span>
      {count > 1 && <span className="notice-count">×{count}</span>}
    </div>
  );
}
