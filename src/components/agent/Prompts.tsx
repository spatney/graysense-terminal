import { type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { act, openLink } from '../../lib/api';
import { isEditable, useArmed, useJumpTarget, usePromptFocus } from '../../lib/focus';
import { focusComposer, openSubagent, useUi } from '../../lib/store';
import { used } from '../../lib/tips';
import type { AskItem, ElicitItem, FormField, ItemDto, PermissionDto, PlanItem, Reply, SwitchItem } from '../../lib/types';
import { Markdown } from '../Markdown';
import { Icon, Kbd, Toggle } from '../ui';
import { DiffView } from './DiffView';

export function isPrompt(it: ItemDto): it is PermissionDto | AskItem | ElicitItem | PlanItem | SwitchItem {
  return it.type === 'permission' || it.type === 'ask' || it.type === 'elicit' || it.type === 'plan' || it.type === 'switch';
}

function reply(bay: number, index: number, r: Reply) {
  used('answered');
  return act({ type: 'reply', bay, index, reply: r });
}

type Keys = Record<string, (() => void) | false | undefined>;

/** Answer a prompt from the keyboard while it has it (not while you type in one of its boxes). Esc goes back to the message box. */
function promptKeys(bay: number, keys: Keys) {
  return (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
    const target = e.target as Element;
    let run: (() => void) | false | undefined;
    if (e.key === 'Escape') run = () => focusComposer(bay);
    // A focused button answers Enter itself.
    else if (!isEditable(target) && !(e.key === 'Enter' && target.closest('button, a'))) run = keys[e.key.toLowerCase()];
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    run();
  };
}

/** What a prompt's keys do, shown while it has the keyboard. */
function KeyHints({ hints }: { hints: [string, string][] }) {
  return (
    <div className="qcard-keys" aria-hidden>
      <span className="qcard-jump">
        <Kbd keys={['Ctrl', 'Shift', 'A']} /> Focus the next request
      </span>
      <div className="qcard-shortcuts">
        {hints.map(([k, what]) => (
          <span key={k}>
            <Kbd keys={[k]} /> {what}
          </span>
        ))}
        <span>
          <Kbd keys={['Esc']} /> Back to your message
        </span>
      </div>
    </div>
  );
}

/** The subagent that's asking, and the way to what it's doing. */
function Asker({ bay, id }: { bay: number; id: string }) {
  const name = useUi((s) => s.subagents[bay]?.find((x) => x.id === id)?.name);
  if (!name) return null;
  return (
    <>
      {' · '}
      <button type="button" className="link-btn" data-tip="Show what this subagent is doing" onClick={() => openSubagent(bay, id)}>
        {name}
      </button>
    </>
  );
}

function Permission({ bay, index, p, cwd }: { bay: number; index: number; p: PermissionDto; cwd: string | null }) {
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const allow = useRef<HTMLButtonElement>(null);
  const why = useRef<HTMLInputElement>(null);
  const armed = usePromptFocus(bay, index, card, allow);
  const decide = async (decision: 'once' | 'session' | 'reject') => {
    if (!armed() || busy) return;
    setBusy(true);
    await reply(bay, index, { kind: 'permission', decision, feedback: decision === 'reject' ? feedback : null });
    setBusy(false);
  };
  const keys = promptKeys(bay, { y: () => void decide('once'), a: p.canSession && (() => void decide('session')), n: () => why.current?.focus() });
  return (
    <div ref={card} className="qcard attention" role="group" aria-label="Approval needed" data-prompt={`${bay}:${index}`} onKeyDown={keys}>
      <div className="qcard-head">
        <Icon name="shield" />
        <span>
          Approval needed <span className="faint">· {p.what}</span>
          {p.agent && <Asker bay={bay} id={p.agent} />}
        </span>
      </div>
      <div className="qcard-body">
        {p.headline && <b>{p.headline}</b>}
        {p.intention && <div className="muted">{p.intention}</div>}
        {p.command && (
          <div className="well">
            <pre className="cmd">{p.command}</pre>
          </div>
        )}
        {p.warning && (
          <div className="notice warn" style={{ alignSelf: 'flex-start' }}>
            <Icon name="warning" />
            <span>{p.warning}</span>
          </div>
        )}
        {p.fileName && !p.diff && <div className="mono" style={{ fontSize: 12 }}>{p.fileName}</div>}
        {p.diff && <DiffView diff={p.diff} cwd={cwd} truncated={p.diffTruncated} openable={false} />}
        {p.paths.map((path) => (
          <div key={path} className="mono selectable" style={{ fontSize: 12 }}>
            {path}
          </div>
        ))}
        {p.url && (
          <a className="mono" style={{ fontSize: 12 }} onClick={() => openLink(p.url!)}>
            {p.url}
          </a>
        )}
        {(p.server || p.tool) && p.kind === 'mcp' && (
          <div className="mono" style={{ fontSize: 12 }}>
            {p.server} › {p.tool}
          </div>
        )}
        {p.toolDescription && <div className="faint">{p.toolDescription}</div>}
        {p.args && (
          <div className="well">
            <pre>{p.args}</pre>
          </div>
        )}
      </div>
      <div className="qcard-foot">
        <button ref={allow} type="button" className="btn primary" disabled={busy} onClick={() => void decide('once')}>
          <Icon name="check" /> Allow
        </button>
        {p.canSession && (
          <button type="button" className="btn" disabled={busy} data-tip="Don't ask again for this kind of action in this session" onClick={() => void decide('session')}>
            Allow for session
          </button>
        )}
        <div className="qcard-feedback">
          <input
            ref={why}
            className="input"
            aria-label="Feedback for Copilot"
            placeholder="Or tell Copilot what to do instead…"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void decide('reject');
            }}
          />
          <button type="button" className="btn danger" disabled={busy} onClick={() => void decide('reject')}>
            {feedback.trim() ? 'Deny and tell' : 'Deny'}
          </button>
        </div>
      </div>
      <KeyHints hints={[['Y', 'Allow'], ...(p.canSession ? [['A', 'Allow for session'] as [string, string]] : []), ['N', 'Deny, or say why']]} />
    </div>
  );
}

function Ask({ bay, index, a }: { bay: number; index: number; a: AskItem }) {
  const [answer, setAnswer] = useState('');
  const card = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const armed = usePromptFocus(bay, index, card, a.freeform && !a.choices.length ? input : first);
  const send = (text: string, freeform: boolean) => armed() && text.trim() && void reply(bay, index, { kind: 'ask', answer: text.trim(), freeform });
  const keys = promptKeys(bay, Object.fromEntries(a.choices.slice(0, 9).map((c, i) => [String(i + 1), () => send(c, false)])));
  return (
    <div ref={card} className="qcard ask" role="group" aria-label="Copilot is asking" data-prompt={`${bay}:${index}`} onKeyDown={keys}>
      <div className="qcard-head">
        <Icon name="question" />
        <span>Copilot is asking</span>
      </div>
      <div className="qcard-body">
        <Markdown text={a.question} />
        {a.choices.length > 0 && (
          <div className="qcard-choices">
            {a.choices.map((c, i) => (
              <button key={c} ref={i === 0 ? first : undefined} type="button" className="qcard-choice" onClick={() => send(c, false)}>
                {i < 9 && (
                  <span className="qcard-num" aria-hidden>
                    {i + 1}
                  </span>
                )}
                {c}
              </button>
            ))}
          </div>
        )}
      </div>
      {a.freeform && (
        <div className="qcard-foot">
          <input
            ref={input}
            className="input"
            placeholder={a.choices.length ? 'Or type your own answer…' : 'Type your answer…'}
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send(answer, true)}
          />
          <button type="button" className="btn primary" disabled={!answer.trim()} onClick={() => send(answer, true)}>
            Send
          </button>
        </div>
      )}
      <KeyHints hints={a.choices.length ? [[a.choices.length > 1 ? `1–${Math.min(9, a.choices.length)}` : '1', 'Choose']] : []} />
    </div>
  );
}

function initialValue(f: FormField): any {
  if (f.default !== undefined && f.default !== null) return f.default;
  switch (f.kind.type) {
    case 'bool':
      return false;
    case 'multi':
      return [];
    case 'number':
      return '';
    default:
      return '';
  }
}

function FieldInput({ f, value, set }: { f: FormField; value: any; set: (v: any) => void }) {
  const k = f.kind;
  switch (k.type) {
    case 'bool':
      return (
        <label className="form-check">
          <Toggle on={!!value} onChange={set} label={f.title} /> {f.title}
        </label>
      );
    case 'choice':
      return k.options.length <= 5 ? (
        <div className="qcard-choices">
          {k.options.map((o) => (
            <button key={String(o.value)} type="button" className={`qcard-choice ${value === o.value ? 'on' : ''}`} style={value === o.value ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined} onClick={() => set(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
      ) : (
        <select className="select" value={String(value ?? '')} onChange={(e) => set(k.options.find((o) => String(o.value) === e.target.value)?.value ?? e.target.value)}>
          <option value="">Choose…</option>
          {k.options.map((o) => (
            <option key={String(o.value)} value={String(o.value)}>
              {o.label}
            </option>
          ))}
        </select>
      );
    case 'multi':
      return (
        <div className="qcard-choices">
          {k.options.map((o) => {
            const on = Array.isArray(value) && value.includes(o.value);
            return (
              <button key={String(o.value)} type="button" className="qcard-choice" style={on ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined} onClick={() => set(on ? value.filter((v: any) => v !== o.value) : [...(value ?? []), o.value])}>
                {on && <Icon name="check" />} {o.label}
              </button>
            );
          })}
        </div>
      );
    case 'number':
      return <input className="input" type="number" min={k.min ?? undefined} max={k.max ?? undefined} step={k.integer ? 1 : 'any'} value={value} onChange={(e) => set(e.target.value)} />;
    default:
      return k.multiline ? <textarea className="textarea" rows={3} value={value} onChange={(e) => set(e.target.value)} /> : <input className="input" value={value} onChange={(e) => set(e.target.value)} />;
  }
}

function Elicit({ bay, index, e }: { bay: number; index: number; e: ElicitItem }) {
  const [values, setValues] = useState<Record<string, any>>(() => Object.fromEntries(e.fields.map((f) => [f.key, initialValue(f)])));
  const [error, setError] = useState<string | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const none = useRef<HTMLElement>(null);
  const armed = useArmed();
  useJumpTarget(bay, index, card, none);
  const answer = (r: Reply) => armed() && void reply(bay, index, r);
  const submit = () => {
    const content: Record<string, any> = {};
    for (const f of e.fields) {
      let v = values[f.key];
      if (f.kind.type === 'number') v = v === '' ? undefined : f.kind.integer ? parseInt(v, 10) : parseFloat(v);
      if (f.required && (v === undefined || v === '' || (Array.isArray(v) && !v.length))) return setError(`${f.title} is required.`);
      if (v !== undefined && v !== '') content[f.key] = v;
    }
    answer({ kind: 'elicit', action: 'accept', content });
  };
  const keys = promptKeys(bay, {});
  return (
    <div
      ref={card}
      className="qcard ask"
      role="group"
      aria-label="Input requested"
      data-prompt={`${bay}:${index}`}
      onKeyDown={(ev) => {
        if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && !e.url) {
          ev.preventDefault();
          submit();
        } else keys(ev);
      }}
    >
      <div className="qcard-head">
        <Icon name="edit" />
        <span>
          Input requested{e.source && <span className="faint"> · {e.source}</span>}
        </span>
      </div>
      <div className="qcard-body">
        <Markdown text={e.message} />
        {e.url ? (
          <a className="mono" style={{ fontSize: 12 }} onClick={() => openLink(e.url!)}>
            {e.url}
          </a>
        ) : (
          e.fields.map((f) => (
            <div key={f.key} className="form-field">
              {f.kind.type !== 'bool' && (
                <label>
                  {f.title}
                  {f.required && <span className="faint"> *</span>}
                </label>
              )}
              {f.description && <span className="faint">{f.description}</span>}
              <FieldInput f={f} value={values[f.key]} set={(v) => setValues({ ...values, [f.key]: v })} />
            </div>
          ))
        )}
        {error && <div className="step-error">{error}</div>}
      </div>
      <div className="qcard-foot">
        {e.url ? (
          <>
            <button type="button" className="btn primary" onClick={() => openLink(e.url!)}>
              <Icon name="link-external" /> Open link
            </button>
            <button type="button" className="btn" onClick={() => answer({ kind: 'elicit', action: 'accept' })}>
              Done
            </button>
            <button type="button" className="btn ghost" onClick={() => answer({ kind: 'elicit', action: 'cancel' })}>
              Cancel
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn primary" onClick={submit}>
              Submit
            </button>
            <button type="button" className="btn ghost" onClick={() => answer({ kind: 'elicit', action: 'decline' })}>
              Decline
            </button>
          </>
        )}
      </div>
      <KeyHints hints={e.url ? [] : [['Ctrl+↵', 'Submit']]} />
    </div>
  );
}

const ACTION_LABEL: Record<string, string> = {
  interactive: 'Build it step by step',
  autopilot: 'Build it on autopilot',
  autopilot_fleet: 'Build it with a fleet',
};

function Plan({ bay, index, p }: { bay: number; index: number; p: PlanItem }) {
  const [feedback, setFeedback] = useState('');
  const [full, setFull] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const armed = useArmed();
  useJumpTarget(bay, index, card, main);
  const answer = (r: Reply) => armed() && void reply(bay, index, r);
  const best = p.actions.includes(p.recommended ?? '') ? p.recommended! : p.actions[0];
  const approve = () => best && answer({ kind: 'plan', approved: true, action: best, feedback });
  const keys = promptKeys(bay, { enter: approve });
  return (
    <div ref={card} className="qcard ask" role="group" aria-label="Plan ready" data-prompt={`${bay}:${index}`} onKeyDown={keys}>
      <div className="qcard-head">
        <Icon name="checklist" />
        <span>Plan ready for review</span>
      </div>
      <div className="qcard-body">
        <Markdown text={full && p.plan ? p.plan : p.summary} />
        {p.plan && (
          <button type="button" className="link-btn" style={{ alignSelf: 'flex-start', fontSize: 12 }} onClick={() => setFull(!full)}>
            {full ? 'Show the summary' : 'Read the full plan'}
          </button>
        )}
        <textarea
          className="textarea"
          rows={2}
          placeholder="Feedback, or what to change (optional)"
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              approve();
            }
          }}
        />
      </div>
      <div className="qcard-foot">
        {p.actions.map((a) => (
          <button key={a} ref={a === best ? main : undefined} type="button" className={`btn ${a === best ? 'primary' : ''}`} onClick={() => answer({ kind: 'plan', approved: true, action: a, feedback })}>
            {ACTION_LABEL[a] ?? `Approve · ${a}`}
          </button>
        ))}
        <button type="button" className="btn ghost" onClick={() => answer({ kind: 'plan', approved: false, action: null, feedback })}>
          Keep planning
        </button>
      </div>
      <KeyHints hints={best ? [['↵', ACTION_LABEL[best] ?? 'Approve']] : []} />
    </div>
  );
}

function Switch({ bay, index, s }: { bay: number; index: number; s: SwitchItem }) {
  const card = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLButtonElement>(null);
  const armed = useArmed();
  useJumpTarget(bay, index, card, main);
  const answer = (r: Reply) => armed() && void reply(bay, index, r);
  const keys = promptKeys(bay, { y: () => answer({ kind: 'switch', choice: 'yes' }), n: () => answer({ kind: 'switch', choice: 'no' }) });
  return (
    <div ref={card} className="qcard attention" role="group" aria-label="Model unavailable" data-prompt={`${bay}:${index}`} onKeyDown={keys}>
      <div className="qcard-head">
        <Icon name="arrow-swap" />
        <span>Switch models?</span>
      </div>
      <div className="qcard-body">
        <Markdown text={s.text} />
      </div>
      <div className="qcard-foot">
        <button ref={main} type="button" className="btn primary" onClick={() => answer({ kind: 'switch', choice: 'yes' })}>
          Switch to Auto
        </button>
        <button type="button" className="btn" onClick={() => answer({ kind: 'switch', choice: 'always' })}>
          Always switch
        </button>
        <button type="button" className="btn ghost" onClick={() => answer({ kind: 'switch', choice: 'no' })}>
          No
        </button>
      </div>
      <KeyHints hints={[['Y', 'Switch to Auto'], ['N', 'No']]} />
    </div>
  );
}

/** A prompt waiting for you. `cwd` is the session's folder, which a proposed change's paths show relative to. */
export function PromptCard({ bay, index, item, cwd = null }: { bay: number; index: number; item: ItemDto; cwd?: string | null }) {
  switch (item.type) {
    case 'permission':
      return <Permission bay={bay} index={index} p={item} cwd={cwd} />;
    case 'ask':
      return <Ask bay={bay} index={index} a={item} />;
    case 'elicit':
      return <Elicit bay={bay} index={index} e={item} />;
    case 'plan':
      return <Plan bay={bay} index={index} p={item} />;
    case 'switch':
      return <Switch bay={bay} index={index} s={item} />;
    default:
      return null;
  }
}

/** The prompts waiting for you in a session, oldest first. */
export function pendingPrompts(items: (ItemDto | undefined)[]): { i: number; item: ItemDto }[] {
  const out: { i: number; item: ItemDto }[] = [];
  items.forEach((it, i) => {
    if (it && isPrompt(it) && (it as { pending?: boolean }).pending) out.push({ i, item: it });
  });
  return out;
}

/**
 * Prompts waiting for you, above the message box: in sight however far up the conversation you've
 * scrolled. The work log marks where each came (see `WaitingStep`).
 */
export function PromptDock({ bay, items, cwd }: { bay: number; items: (ItemDto | undefined)[]; cwd: string | null }) {
  const waiting = useMemo(() => pendingPrompts(items), [items]);
  if (!waiting.length) return null;
  return (
    <div className={`prompt-dock${waiting.length > 1 ? ' many' : ''}`} role="region" aria-label="Waiting for you">
      {waiting.map(({ i, item }) => (
        <div key={'requestId' in item ? item.requestId ?? i : i} className="find-wrap" data-find={i}>
          <PromptCard bay={bay} index={i} item={item} cwd={cwd} />
        </div>
      ))}
    </div>
  );
}
