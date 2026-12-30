import { type KeyboardEvent, type UIEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { act } from '../../lib/api';
import { effortLabel, human, modelLabel } from '../../lib/format';
import { openSubagent, revealPrompt, setDock, threadKey, useUi } from '../../lib/store';
import type { BayDto, ItemDto, SubagentDto } from '../../lib/types';
import { CopyButton, Markdown } from '../Markdown';
import { Icon } from '../ui';
import { ReadingHistory, useChatScroll } from './scroll';
import { SubagentCard, SubagentIcon, subagentState, subagentTime } from './SubagentCard';
import { AgentTurnView, group, QuoteSelection } from './Transcript';
import { type Activity, Notice, useNow } from './WorkLog';

const NONE: SubagentDto[] = [];

export const useSubagents = (bay: number) => useUi((s) => s.subagents[bay]) ?? NONE;

/** The ones at work first, as they were started, then the others, the latest first. */
export function inOrder(list: SubagentDto[]): { working: SubagentDto[]; finished: SubagentDto[] } {
  const working = list.filter((x) => x.state === 'running');
  const finished = list.filter((x) => x.state !== 'running').sort((a, b) => b.started - a.started);
  return { working, finished };
}

const stop = (bay: number, x: SubagentDto) => void act({ type: 'subagentStop', bay, agent: x.id });

// ------------------------------------------------------------------ the list

interface SubagentListProps {
  bay: number;
  list: SubagentDto[];
  focus: string | null;
  /** The finished ones are shown while others work, too. */
  open: boolean;
  onOpen: (open: boolean) => void;
}

function SubagentList({ bay, list, focus, open, onOpen }: SubagentListProps) {
  const { working, finished } = useMemo(() => inOrder(list), [list]);
  const now = useNow(working.length > 0);
  const body = useRef<HTMLDivElement>(null);
  const fold = useRef<HTMLButtonElement>(null);
  const cards = () => [...(body.current?.querySelectorAll<HTMLElement>('[data-agent], .sub-fold > button') ?? [])];
  // Coming back from one, the keyboard is still on it, or on the heading it's folded under.
  useLayoutEffect(() => {
    if (focus) (cards().find((c) => c.dataset.agent === focus) ?? fold.current)?.focus();
  }, [focus]);
  const move = (e: KeyboardEvent) => {
    const rows = cards();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[e.key];
    if (to == null || at < 0 || !rows[to]) return;
    e.preventDefault();
    rows[to].focus();
  };
  const names = useMemo(() => new Map(list.map((x) => [x.id, x.name])), [list]);
  const both = working.length > 0 && finished.length > 0;
  const rows = (some: SubagentDto[]) => some.map((x) => (
    <div key={x.id} className="sub-row">
      <SubagentCard x={x} now={now} from={x.parent ? names.get(x.parent) : undefined} onOpen={() => openSubagent(bay, x.id)} />
      {x.state === 'running' && (
        <button type="button" className="icon-btn sm sub-stop" data-tip="Stop" aria-label={`Stop ${x.name}`} onClick={() => stop(bay, x)}>
          <Icon name="debug-stop" />
        </button>
      )}
    </div>
  ));
  // With none at work they're all there is. Once you're down among them, another that starts doesn't fold them away.
  const reading = (e: UIEvent<HTMLElement>) => {
    if (!working.length) onOpen(e.currentTarget.scrollTop > 0);
  };
  return (
    <div className="dock-body sub-list" ref={body} onKeyDown={move} onScroll={reading}>
      {working.length > 0 && (
        <section className="sub-group" aria-label="Working">
          {both && (
            <h4 className="section-label">
              Working <span className="count">{working.length}</span>
            </h4>
          )}
          {rows(working)}
        </section>
      )}
      {finished.length > 0 && (
        <section className="sub-group" aria-label="Finished">
          {both && (
            <h4 className="section-label sub-fold">
              <button ref={fold} type="button" aria-expanded={open} onClick={() => onOpen(!open)}>
                <Icon name="chevron-right" /> Finished <span className="count">{finished.length}</span>
              </button>
            </h4>
          )}
          {(open || !both) && rows(finished)}
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ one of them

/** Its task folds past this height (px), with Show more; a little over isn't worth folding. */
const FOLD = 168;

/** What it was asked: its task, or something more later on. */
function Asked({ text, again }: { text: string; again: boolean }) {
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > FOLD + 48);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  const folded = long && !open;
  return (
    <section className={`asked${folded ? ' folded' : ''}`} aria-label={again ? 'Follow-up' : 'Task'}>
      <div className="asked-head">
        <Icon name={again ? 'reply' : 'tasklist'} />
        <span className="grow">{again ? 'Follow-up' : 'Task'}</span>
        <CopyButton text={text} />
      </div>
      <div className="asked-text" style={folded ? { maxHeight: FOLD } : undefined}>
        <div ref={body}>
          <Markdown text={text} />
        </div>
      </div>
      {long && (
        <button type="button" className="user-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </section>
  );
}

/** Where each conversation was scrolled to, to come back to. */
const places = new Map<string, { top?: number }>();

/** One that's at work is followed as it goes; one that's done is read from the start. */
function placeOf(key: string, running: boolean): { top?: number } {
  let place = places.get(key);
  if (!place) {
    if (places.size > 200) places.clear();
    places.set(key, (place = running ? {} : { top: 0 }));
  }
  return place;
}

function activityOf(x: SubagentDto, items: ItemDto[]): Activity {
  const last = items.at(-1);
  const writing = last?.type === 'assistant' && !last.done;
  return {
    intent: null,
    busySince: x.since,
    status: x.asking ? { kind: 'waiting', attention: true, label: 'Needs approval' } : { kind: writing ? 'streaming' : 'thinking', attention: false, label: writing ? 'Writing' : 'Thinking' },
  };
}

function Conversation({ bay, x, items }: { bay: BayDto; x: SubagentDto; items: ItemDto[] }) {
  const showReasoning = useUi((s) => s.settings?.show_reasoning ?? true);
  const running = x.state === 'running';
  const blocks = useMemo(() => group(items, running, showReasoning), [items, running, showReasoning]);
  const [place] = useState(() => placeOf(threadKey(bay.id, x.id), running));
  const tail = items.at(-1);
  const change = tail?.type === 'assistant' || tail?.type === 'reasoning' ? `${tail.text.length}:${tail.done}` : tail?.type === 'tool' ? tail.state : '';
  const { scroller, feed, onScroll, away, unread, latest } = useChatScroll(`${items.length}:${change}:${running}`, true, place);
  const activity = useMemo(() => activityOf(x, items), [x, items]);
  const failed = x.state === 'failed' && x.error && !items.some((i) => i.type === 'notice' && i.text === x.error);
  const silent = !items.length && !failed && x.state !== 'stopped';
  const unreadable = items[0]?.type === 'notice' && items[0].level === 'error';
  const last = blocks.at(-1);
  return (
    <div className="chat-pane">
      <div className="chat-scroll" ref={scroller} onScroll={onScroll} tabIndex={-1}>
        <div className="chat-feed" ref={feed}>
          <ReadingHistory.Provider value={away}>
            {blocks.map((b, i) =>
              b.kind === 'user' ? (
                <div key={b.key} className="turn">
                  <Asked text={b.item.text} again={i > 0} />
                </div>
              ) : (
                <AgentTurnView
                  key={b.key}
                  bayId={bay.id}
                  turn={b}
                  agent={b.live ? activity : null}
                  sessionId={bay.agent?.sessionId ?? null}
                  sessionTitle={`${bay.title} · ${x.name}`}
                  cwd={bay.cwd || null}
                  retry={null}
                  last={b === last && !b.live}
                  fresh={false}
                  startOpen
                />
              ),
            )}
          </ReadingHistory.Provider>
          {(failed || x.state === 'stopped' || unreadable || silent) && (
            <div className="turn">
              {silent && <Notice item={{ type: 'notice', level: 'info', text: 'It ended without saying or doing anything' }} />}
              {failed && <Notice item={{ type: 'notice', level: 'error', text: x.error! }} />}
              {x.state === 'stopped' && <Notice item={{ type: 'notice', level: 'info', text: 'Stopped before it finished' }} />}
              {unreadable && (
                <button type="button" className="btn sm sub-retry" onClick={() => void act({ type: 'subagentShow', bay: bay.id, agent: x.id })}>
                  <Icon name="refresh" /> Try again
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {away && running && (
        <button type="button" className="jump-latest" onClick={latest}>
          <Icon name="arrow-down" /> {unread ? 'New activity' : 'Jump to latest'}
        </button>
      )}
      <QuoteSelection bay={bay.id} scroller={scroller} />
    </div>
  );
}

/** Its request is in the conversation, which the panel can be covering. */
function goToApproval(bay: number, x: SubagentDto) {
  const index = (useUi.getState().transcripts[bay] ?? []).findIndex((i) => i?.type === 'permission' && i.pending && i.agent === x.id);
  if (index < 0) return;
  const dock = document.querySelector(`[data-bay-dock="${bay}"]`);
  if (dock && getComputedStyle(dock).position === 'absolute') setDock(bay, { open: false });
  revealPrompt(bay, index);
}

interface SubagentPageProps {
  bay: BayDto;
  x: SubagentDto;
  /** The ones beside it in the list. */
  before?: SubagentDto;
  after?: SubagentDto;
  onBack?: () => void;
  onGo: (id: string) => void;
}

function SubagentPage({ bay, x, before, after, onBack, onGo }: SubagentPageProps) {
  const thread = useUi((s) => s.threads[threadKey(bay.id, x.id)]);
  const models = useUi((s) => s.app?.models);
  const now = useNow(x.state === 'running');
  const asked = !!thread;
  useEffect(() => {
    if (!asked) void act({ type: 'subagentShow', bay: bay.id, agent: x.id });
  }, [asked, bay.id, x.id]);
  const facts = [x.kind, x.model && modelLabel(x.model, models), x.effort && effortLabel(x.effort)];
  return (
    <div className="sub-page">
      <header className={`sub-head ${x.asking ? 'asking' : subagentState(x)}`}>
        {onBack && (
          <button type="button" className="icon-btn sm" data-tip="All subagents" data-keys="Esc" aria-label="All subagents" onClick={onBack}>
            <Icon name="arrow-left" />
          </button>
        )}
        <span className="step-ico">
          <SubagentIcon x={x} />
        </span>
        <div className="sub-text">
          <h3 className="ellipsis" data-tip={x.description || undefined}>
            {x.name}
          </h3>
          <span className="sub-now">{facts.filter(Boolean).join(' · ')}</span>
        </div>
        <span className="sub-time" data-tip={x.tokens > 0 ? `${human(x.tokens)} tokens, in and out` : undefined}>{subagentTime(x, now)}</span>
        {x.state === 'running' && (
          <button type="button" className="icon-btn sm sub-stop" data-tip="Stop" aria-label={`Stop ${x.name}`} onClick={() => stop(bay.id, x)}>
            <Icon name="debug-stop" />
          </button>
        )}
        {onBack && (
          <>
            <button type="button" className="icon-btn sm" data-tip="Previous" data-keys="Alt+Up" aria-label="Previous subagent" disabled={!before} onClick={() => before && onGo(before.id)}>
              <Icon name="chevron-up" />
            </button>
            <button type="button" className="icon-btn sm" data-tip="Next" data-keys="Alt+Down" aria-label="Next subagent" disabled={!after} onClick={() => after && onGo(after.id)}>
              <Icon name="chevron-down" />
            </button>
          </>
        )}
      </header>
      {x.asking && (
        <div className="sub-asking" role="status">
          <Icon name="shield" />
          <span className="grow">Waiting for your approval</span>
          <button type="button" className="btn sm" onClick={() => goToApproval(bay.id, x)}>
            Review
          </button>
        </div>
      )}
      {thread?.ready && (thread.items.length > 0 || x.state !== 'running') ? (
        <Conversation bay={bay} x={x} items={thread.items} />
      ) : (
        <div className="sub-loading" role="status">
          <span className="spinner" /> {thread?.ready ? 'Starting…' : 'Loading what it did…'}
        </div>
      )}
    </div>
  );
}

/** The side panel's Subagents tab: all of a session's, or what one of them said and did. */
export function Subagents({ bay, tab }: { bay: BayDto; tab: string }) {
  const list = useSubagents(bay.id);
  const order = useMemo(() => {
    const { working, finished } = inOrder(list);
    return [...working, ...finished];
  }, [list]);
  const at = order.findIndex((x) => tab === `agent:${x.id}`);
  const shown = at < 0 ? undefined : order[at];
  const [before, after] = shown ? [order[at - 1], order[at + 1]] : [];
  const id = shown?.id;
  const page = useRef<HTMLDivElement>(null);
  // The keyboard follows from the list to a subagent, on to the next, and back to its row.
  const moved = useRef(false);
  const [left, setLeft] = useState<string | null>(null);
  // Kept here, as the list goes away while one of them is read.
  const [open, setOpen] = useState(false);
  const go = useCallback((to: string) => {
    moved.current = true;
    openSubagent(bay.id, to);
  }, [bay.id]);
  const back = useCallback(() => {
    setLeft(id ?? null);
    setDock(bay.id, { tab: 'agents' });
  }, [bay.id, id]);
  useLayoutEffect(() => {
    // Opening one from the list removes the row that had the keyboard.
    if (id && (moved.current || document.activeElement === document.body)) page.current?.focus({ preventScroll: true });
    moved.current = false;
  }, [id]);
  const alone = list.length < 2;
  const keys = (e: KeyboardEvent) => {
    if (!shown || alone) return;
    if (e.key === 'Escape') back();
    else if (e.altKey && e.key === 'ArrowUp') before && go(before.id);
    else if (e.altKey && e.key === 'ArrowDown') after && go(after.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="sub-panel" ref={page} tabIndex={-1} onKeyDown={keys}>
      {shown
        ? <SubagentPage key={shown.id} bay={bay} x={shown} before={before} after={after} onBack={alone ? undefined : back} onGo={go} />
        : list.length ? <SubagentList bay={bay.id} list={list} focus={left} open={open} onOpen={setOpen} />
          : bay.agent?.status.kind === 'booting' ? <div className="sub-loading" role="status"><span className="spinner" /> Loading the session…</div>
            : <div className="empty"><Icon name="hubot" /><h4>No subagents yet</h4><p>When the agent hands part of its work to another, you can follow that one here.</p></div>}
    </div>
  );
}
