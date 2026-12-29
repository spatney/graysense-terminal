import { memo } from 'react';
import { duration, modelLabel, plural } from '../../lib/format';
import { useUi } from '../../lib/store';
import type { SubagentDto, SubagentState } from '../../lib/types';
import { Icon } from '../Icon';
import { Shimmer } from '../Shimmer';

/** How a subagent is doing. Hosts up to 0.16 say it another way (Remote). */
export function subagentState(x: SubagentDto): SubagentState {
  const { done } = x as { done?: boolean | null };
  return x.state ?? (done == null ? 'running' : done ? 'done' : 'failed');
}

/** How long it has worked, in all (null when an older host doesn't say). */
export function subagentTime(x: SubagentDto, now: number): string | null {
  if (x.took == null) return null;
  return duration(x.took + (x.since == null ? 0 : Math.max(0, now - x.since)));
}

export function SubagentIcon({ x }: { x: SubagentDto }) {
  const state = subagentState(x);
  if (x.asking) return <Icon name="shield" />;
  if (state === 'running') return <span className="spinner sm" />;
  return <Icon name={state === 'failed' ? 'error' : state === 'stopped' ? 'circle-slash' : 'hubot'} />;
}

/** What it's doing now; once it's over, what it was and how it went. */
function Now({ x, from }: { x: SubagentDto; from?: string }) {
  const models = useUi((s) => s.app?.models);
  const state = subagentState(x);
  if (x.asking) return <span className="sub-now warn">Needs your approval</span>;
  if (state === 'failed' && x.error) return <span className="sub-now danger">{x.error}</span>;
  const step = x.step ?? (x as { current?: string | null }).current;
  if (state === 'running' && step) {
    return (
      <span className="sub-now">
        {step} {x.target && <span className="mono">{x.target}</span>}
      </span>
    );
  }
  const facts = [
    state === 'stopped' && 'Stopped',
    from && `From ${from}`,
    x.kind,
    x.model && modelLabel(x.model, models),
    x.tools > 0 && plural(x.tools, 'tool call'),
  ];
  return <span className="sub-now">{facts.filter(Boolean).join(' · ')}</span>;
}

interface SubagentCardProps {
  x: SubagentDto;
  now: number;
  /** The subagent that started it, where that isn't plain. */
  from?: string;
  /** Show what it said and did. */
  onOpen?: () => void;
}

/** A subagent at a glance: what it was asked to do, and how it's going. */
export const SubagentCard = memo(function SubagentCard({ x, now, from, onOpen }: SubagentCardProps) {
  const state = subagentState(x);
  const time = subagentTime(x, now);
  const card = (
    <>
      <span className="step-ico">
        <SubagentIcon x={x} />
      </span>
      <span className="sub-text">
        <span className="sub-line">
          {state === 'running' && !x.asking ? <Shimmer className="step-label" text={x.name} /> : <span className="step-label">{x.name}</span>}
          {x.description && <span className="step-target prose">{x.description}</span>}
        </span>
        <Now x={x} from={from} />
      </span>
      {time && <span className="sub-time">{time}</span>}
      {onOpen && <Icon name="chevron-right" className="sub-go" />}
    </>
  );
  const cls = `sub-card step-row ${x.asking ? 'asking' : state}`;
  return onOpen
    ? <button type="button" className={cls} data-agent={x.id} onClick={onOpen}>{card}</button>
    : <div className={cls}>{card}</div>;
}, (a, b) => a.x === b.x && a.from === b.from && !a.onOpen === !b.onOpen && (a.now === b.now || a.x.since == null));
