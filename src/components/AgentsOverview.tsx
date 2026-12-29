import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { act, closeBay, focusBay, setAutoApprove } from '../lib/api';
import { statusClass } from '../lib/bays';
import { ago, duration, human, plural } from '../lib/format';
import { focusComposer, useUi } from '../lib/store';
import { used } from '../lib/tips';
import type { BayDto, Level } from '../lib/types';
import { goToRequest } from '../lib/waiting';
import { Shimmer } from './Shimmer';
import { Icon, Modal, Seg } from './ui';

type Filter = 'all' | 'needs' | 'working' | 'idle';

const needs = (b: BayDto) => !!b.agent?.status.attention;
const working = (b: BayDto) => !!b.agent?.status.busy && !needs(b);
const SHOWS: Record<Filter, (b: BayDto) => boolean> = { all: () => true, needs, working, idle: (b) => !needs(b) && !working(b) };

const LEVEL_ICON: Record<Level, string> = { info: 'circle-small-filled', ok: 'pass', warn: 'warning', error: 'error' };
const MAX_ACTIVITY = 100;

/** What the agents did lately, newest first: one line each, going to its agent while it's open. */
function Activity({ onGo }: { onGo: () => void }) {
  const activity = useUi((s) => s.activity);
  const bays = useUi((s) => s.bays);
  const [open, setOpen] = useState(false);
  const titles = useMemo(() => new Map(bays.map((b) => [b.id, b.title])), [bays]);
  const latest = activity[0];
  const lines: ReactNode[] = [];
  if (open) {
    const seen = new Map<string, number>();
    for (const l of activity.slice(0, MAX_ACTIVITY)) {
      const base = `${l.at}:${l.bay}:${l.text}`;
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      const title = titles.get(l.bay);
      lines.push(
        <button
          key={n ? `${base}#${n}` : base}
          type="button"
          className={`act-line${title == null ? ' closed' : ''}`}
          aria-disabled={title == null}
          data-tip={title != null ? `${l.text} · ${title}` : l.text}
          onClick={() => {
            if (title == null) return;
            onGo();
            void focusBay(l.bay);
          }}
        >
          <Icon name={LEVEL_ICON[l.level] ?? 'circle-small-filled'} className={`act-lvl ${l.level}`} />
          <span className="act-text">{l.text}</span>
          {title != null && <span className="act-bay">{title}</span>}
          <span className="act-time">{ago(l.at / 1000)}</span>
        </button>,
      );
    }
  }
  return (
    <div className={`activity${open ? ' open' : ''}`}>
      <button type="button" className="activity-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="chevron-right" className="activity-chev" />
        <span className="section-label">Activity</span>
        {!open && latest ? (
          <>
            <span className="activity-peek">
              <Icon name={LEVEL_ICON[latest.level] ?? 'circle-small-filled'} className={`act-lvl ${latest.level}`} />
              <span className="ellipsis">{latest.text}</span>
            </span>
            <span className="act-time">{ago(latest.at / 1000)}</span>
          </>
        ) : (
          <span className="grow" />
        )}
      </button>
      {open && (
        <div className="activity-list" role="log" aria-label="Agent activity">
          {lines.length ? lines : <div className="activity-empty">What your agents do shows up here.</div>}
        </div>
      )}
    </div>
  );
}

/** Re-render every second while `on`. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

/** Every agent at a glance (Ctrl+Shift+O): what it's doing, for how long, what it's used, and what's waiting on you. */
export function AgentsOverview({ onClose }: { onClose: () => void }) {
  const bays = useUi((s) => s.bays);
  const agents = useMemo(() => bays.filter((b) => b.agent), [bays]);
  const [filter, setFilter] = useState<Filter>(() => (agents.some(needs) ? 'needs' : 'all'));
  useEffect(() => used('overview'), []);
  const shown = agents.filter(SHOWS[filter]);
  const busy = agents.filter((b) => b.agent!.status.busy);
  const now = useSecond(busy.length > 0);
  const count = (f: Filter) => agents.filter(SHOWS[f]).length;
  const go = (b: BayDto) => {
    onClose();
    if (needs(b)) return goToRequest(b.id);
    void focusBay(b.id);
    focusComposer(b.id);
  };
  return (
    <Modal onClose={onClose} width={820} className="agents" labelledBy="agents-title">
      <div className="modal-body agents-head">
        <h3 id="agents-title">Agents</h3>
        <Seg
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: `All ${count('all')}` },
            { value: 'needs', label: `Needs you ${count('needs')}` },
            { value: 'working', label: `Working ${count('working')}` },
            { value: 'idle', label: `Idle ${count('idle')}` },
          ]}
        />
        <span className="grow" />
        {busy.length > 1 && (
          <button type="button" className="btn sm danger" onClick={() => busy.forEach((b) => void act({ type: 'abort', bay: b.id }))}>
            <Icon name="debug-stop" /> Stop all
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="agents-list" role="list">
        {shown.length === 0 && <div className="finder-empty">{agents.length ? 'None right now.' : 'No agents open.'}</div>}
        {shown.map((b) => {
          const a = b.agent!;
          const step = a.status.attention ? (a.status.detail ?? a.status.label) : a.status.busy ? (a.intent ?? a.status.detail ?? a.status.label) : a.status.label;
          const where = a.worktree && !a.worktree.pending ? a.worktree.branch : b.folder;
          const facts = [
            a.busySince && a.status.busy ? duration(now - a.busySince) : null,
            a.tokensIn + a.tokensOut > 0 ? `${human(a.tokensIn + a.tokensOut)} tokens` : null,
            a.premiumCost ? plural(a.premiumCost, 'premium request') : null,
            a.subagentsActive ? `${plural(a.subagentsActive, 'subagent')} working` : null,
            a.queued.length ? `${a.queued.length} waiting to send` : null,
            a.changedFiles.length ? plural(a.changedFiles.length, 'file') + ' changed' : null,
          ].filter(Boolean);
          return (
            <div key={b.id} className="agents-row" role="listitem">
              <button type="button" className="agents-main" onClick={() => go(b)}>
                <span className={`dot ${statusClass(b)}`} />
                <span className="agents-text">
                  <span className="agents-title">
                    <b className="ellipsis">{b.title}</b>
                    <span className="agents-where ellipsis">
                      <Icon name={a.worktree && !a.worktree.pending ? 'git-branch' : 'folder'} /> {where}
                    </span>
                  </span>
                  {a.status.busy && !a.status.attention ? <Shimmer className="agents-step ellipsis" text={step} /> : <span className="agents-step ellipsis">{step}</span>}
                  {facts.length > 0 && <span className="agents-facts">{facts.join(' · ')}</span>}
                </span>
              </button>
              <div className="agents-actions">
                {a.status.busy && (
                  <button type="button" className="icon-btn sm" data-tip="Stop" aria-label={`Stop ${b.title}`} onClick={() => void act({ type: 'abort', bay: b.id })}>
                    <Icon name="debug-stop" />
                  </button>
                )}
                <button
                  type="button"
                  className={`icon-btn sm${a.autoApprove ? ' on' : ''}`}
                  data-tip={a.autoApprove ? 'Approving all tool calls: click to ask first' : 'Approve all tool calls'}
                  aria-pressed={a.autoApprove}
                  aria-label="Approve all"
                  onClick={() => void setAutoApprove(b.id, !a.autoApprove)}
                >
                  <Icon name="shield" />
                </button>
                <button type="button" className="icon-btn sm" data-tip="Close" aria-label={`Close ${b.title}`} onClick={() => void closeBay(b.id)}>
                  <Icon name="close" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <Activity onGo={onClose} />
    </Modal>
  );
}
