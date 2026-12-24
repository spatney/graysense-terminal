import { useCallback, useState } from 'react';
import { act, setAutoApprove, setMode } from '../../lib/api';
import { human } from '../../lib/format';
import { web } from '../../lib/platform';
import { quotaStatus, requestCount, resetLabel } from '../../lib/quota';
import { focusComposer, openOverlay, useUi } from '../../lib/store';
import type { AgentDto, BayDto, ModeId } from '../../lib/types';
import { Icon, Kbd, Popover } from '../ui';

export const MODES: { value: ModeId; label: string; desc: string; icon: string }[] = [
  { value: 'interactive', label: 'Ask', desc: 'Asks before it acts', icon: 'comment' },
  { value: 'plan', label: 'Plan', desc: 'Plans first, builds when you approve the plan', icon: 'checklist' },
  { value: 'autopilot', label: 'Autopilot', desc: 'Works through the task on its own', icon: 'rocket' },
];

/** Up and Down step through a menu's rows. */
function arrowKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.mode-item:not(:disabled)'));
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const down = e.key === 'ArrowDown';
  rows[at < 0 ? (down ? 0 : rows.length - 1) : (at + (down ? 1 : rows.length - 1)) % rows.length].focus();
}

/**
 * How the session works: its mode (Ask, Plan, Autopilot), whether it approves every tool call
 * without asking, and the custom agent it works as. One chip, one menu.
 */
export function ModeChip({ bay, agent }: { bay: BayDto; agent: AgentDto }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const mode = MODES.find((m) => m.value === agent.mode) ?? MODES[0];
  const agents = agent.agents ?? [];
  const custom = agents.find((a) => a.id === agent.agent);
  const name = `${custom ? `${custom.name} · ` : ''}${mode.label}`;
  const pick = (run: () => unknown) => {
    void run();
    close();
    focusComposer(bay.id);
  };
  return (
    <>
      <button
        type="button"
        className={`mode-chip${anchor ? ' open' : ''}`}
        data-tip={anchor ? undefined : `${name}: ${mode.desc.toLowerCase()}${agent.autoApprove ? ', approving every tool call' : ''}`}
        data-keys="Shift+Tab"
        aria-label={`Mode: ${name}${agent.autoApprove ? ', approving all tool calls' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <Icon name={mode.icon} />
        {custom && <span className="mode-agent ellipsis">{custom.name}</span>}
        <span className="mode-name">{mode.label}</span>
        <Icon name="chevron-down" className="mode-caret" />
        {agent.autoApprove && (
          <span className="mode-auto">
            <Icon name="shield" />
            <span className="mode-auto-label">Approving all</span>
          </span>
        )}
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={close} label="Mode" className="mode-pop" onKeyDown={arrowKeys}>
          {MODES.map((m) => (
            <button key={m.value} type="button" className="mode-item" role="menuitemradio" aria-checked={m.value === agent.mode} data-autofocus={m.value === agent.mode || undefined} onClick={() => pick(() => setMode(bay.id, m.value))}>
              <Icon name={m.icon} />
              <b>{m.label}</b>
              {m.value === agent.mode && <Icon name="check" className="mode-check" />}
              <small>{m.desc}</small>
            </button>
          ))}
          <div className="menu-sep" />
          <button type="button" className="mode-item" role="menuitemcheckbox" disabled={web} aria-checked={agent.autoApprove} onClick={() => void setAutoApprove(bay.id, !agent.autoApprove)}>
            <Icon name="shield" />
            <b>Approve all tool calls</b>
            <span className={`toggle${agent.autoApprove ? ' on' : ''}`} aria-hidden />
            <small>{web ? 'Change automatic approvals on the host' : 'Runs commands and changes files without asking, in this session'}</small>
          </button>
          {agents.length > 0 && (
            <>
              <div className="menu-sep" />
              <div className="menu-label">Work as</div>
              <button type="button" className="mode-item" role="menuitemradio" aria-checked={!custom} onClick={() => pick(() => act({ type: 'selectAgent', bay: bay.id, agent: null }))}>
                <Icon name="copilot" />
                <b>Copilot</b>
                {!custom && <Icon name="check" className="mode-check" />}
                <small>No custom agent</small>
              </button>
              {agents.map((a) => (
                <button key={a.id} type="button" className="mode-item" role="menuitemradio" aria-checked={a.id === custom?.id} onClick={() => pick(() => act({ type: 'selectAgent', bay: bay.id, agent: a.id }))}>
                  <Icon name="person" />
                  <b>{a.name}</b>
                  {a.id === custom?.id && <Icon name="check" className="mode-check" />}
                  {a.description && <small>{a.description}</small>}
                </button>
              ))}
            </>
          )}
          <div className="mode-foot">
            <Kbd keys={['Shift', 'Tab']} /> in the message box switches mode
          </div>
        </Popover>
      )}
    </>
  );
}

/** How full the session's context window is; opens what the session has used, and the allowance. */
export function UsageButton({ bay, agent }: { bay: BayDto; agent: AgentDto }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  const [used, limit] = agent.context ?? [0, 0];
  if (!(limit > 0)) return <span className="usage-btn placeholder" aria-hidden><span className="usage-ring" /><span className="usage-pct" /></span>;
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const level = pct > 90 ? 'danger' : pct > 75 ? 'warn' : '';
  return (
    <>
      <button
        type="button"
        className={`usage-btn${anchor ? ' open' : ''}`}
        data-tip={anchor ? undefined : `Context ${pct}% full · ${human(used)} of ${human(limit)} tokens`}
        aria-label="Usage"
        aria-description={`Context ${pct}% full`}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <svg className={`usage-ring ${level}`} width="16" height="16" viewBox="0 0 16 16" fill="none" strokeWidth="2" aria-hidden>
          <circle cx="8" cy="8" r="6" stroke="var(--border-strong)" />
          <circle cx="8" cy="8" r="6" stroke="currentColor" pathLength="100" strokeDasharray={`${pct} 100`} />
        </svg>
        <span className="usage-pct">{pct}%</span>
      </button>
      {anchor && <UsagePopover anchor={anchor} bay={bay} agent={agent} pct={pct} level={level} onClose={close} />}
    </>
  );
}

function UsagePopover({ anchor, bay, agent, pct, level, onClose }: { anchor: HTMLElement; bay: BayDto; agent: AgentDto; pct: number; level: string; onClose: () => void }) {
  const quota = useUi((s) => s.app?.quota ?? null);
  const [used, limit] = agent.context ?? [0, 0];
  const q = quota ? quotaStatus(quota) : null;
  const reset = quota ? resetLabel(quota.resetDate) : '';
  return (
    <Popover anchor={anchor} onClose={onClose} align="right" label="Usage" className="usage-pop">
      <div className={`usage-row${level ? ' warn' : ''}`}>
        <span>Context window</span>
        <b>{pct}%</b>
      </div>
      <span className={`ctx-meter ${level}`}>
        <i style={{ width: `${Math.max(2, pct)}%` }} />
      </span>
      <div className="usage-sub">
        {human(used)} of {human(limit)} tokens. When it's full, Copilot compacts the conversation to make room.
      </div>
      <hr />
      <div className="usage-row">
        <span>Tokens in · out</span>
        <b>
          {human(agent.tokensIn)} · {human(agent.tokensOut)}
        </b>
      </div>
      {agent.premiumCost != null && (
        <div className="usage-row">
          <span>Premium requests, this session</span>
          <b>{requestCount(agent.premiumCost)}</b>
        </div>
      )}
      {q && (
        <>
          <hr />
          <div className={`usage-row${q.low ? ' warn' : ''}`}>
            <span>Premium requests</span>
            <b>{q.text}</b>
          </div>
          {reset && <div className="usage-sub">{reset}</div>}
        </>
      )}
      <button
        type="button"
        className="btn sm"
        disabled={!agent.usage?.length}
        onClick={() => {
          onClose();
          openOverlay({ kind: 'usage', bay: bay.id });
        }}
      >
        <Icon name="graph" /> Usage by model
      </button>
    </Popover>
  );
}
