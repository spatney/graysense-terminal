import { type Dispatch, type SetStateAction, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ComposerTools, mobileChatInput, useMobileComposer } from '../components/agent/ComposerTools';
import { Notice, Well, WorkLog } from '../components/agent/WorkLog';
import { Icon } from '../components/Icon';
import { CodeBlock, CopyButton, Markdown } from '../components/Markdown';
import { effortLabel, modelLabel } from '../lib/format';
import type { FormField, RemoteReply } from '../lib/types';
import type { Client, Controls, Input, Preview, Request, Screen } from './relay';
import { ReadingHistory, useChatScroll } from '../components/agent/scroll';

function Field({ f, name }: { f: FormField; name: string }) {
  const k = f.kind;
  const props = { name, required: f.required, defaultValue: f.default ?? '' };
  if (k.type === 'bool') return <input type="checkbox" name={name} defaultChecked={f.default === true} />;
  if (k.type === 'number') return <input {...props} className="input" type="number" min={k.min ?? undefined} max={k.max ?? undefined} step={k.integer ? 1 : 'any'} />;
  if (k.type === 'text') return k.multiline ? <textarea {...props} className="textarea" /> : <input {...props} className="input" />;
  const defaults = k.options.flatMap((o, i) => (Array.isArray(f.default) ? f.default.includes(o.value) : f.default === o.value) ? [String(i)] : []);
  return (
    <select {...props} className="input" multiple={k.type === 'multi'} defaultValue={k.type === 'multi' ? defaults : (defaults[0] ?? '')}>
      {k.type === 'choice' && <option value="">Choose…</option>}
      {k.options.map((o, i) => <option key={i} value={i}>{o.label}</option>)}
    </select>
  );
}

function formAnswer(fields: FormField[], data: FormData) {
  const content: Record<string, unknown> = Object.create(null);
  fields.forEach((f, index) => {
    const k = f.kind;
    const values = data.getAll(String(index));
    if (k.type === 'bool') content[f.key] = !!values.length;
    else if (k.type === 'multi') content[f.key] = values.map((v) => k.options[Number(v)].value);
    else if (values[0]) content[f.key] = k.type === 'number' ? Number(values[0]) : k.type === 'choice' ? k.options[Number(values[0])].value : values[0];
  });
  return content;
}

function Prompt({ request: r, answer }: { request: Request; answer: (reply: RemoteReply) => void }) {
  const [confirm, setConfirm] = useState(false);
  if (r.type === 'local') return <p>Respond on the host to continue. This request needs local review.</p>;
  if (r.type === 'permission') return (
    <>
      <b>{r.what}</b>
      <pre>{r.details}</pre>
      {r.warning && <div className="remote-warning">{r.warning}</div>}
      <div className="remote-row">
        <button type="button" className="btn danger" onClick={() => answer({ kind: 'permission', decision: 'reject' })}>Deny</button>
        <button type="button" className="btn primary" onClick={() => confirm ? answer({ kind: 'permission', decision: 'once' }) : setConfirm(true)}>
          {confirm ? 'Confirm allow once' : 'Allow once'}
        </button>
      </div>
    </>
  );
  if (r.type === 'ask') return (
    <>
      <Markdown text={r.question} />
      {r.choices.map((choice, i) => <button type="button" className="btn" key={i} onClick={() => answer({ kind: 'ask', answer: choice, freeform: false })}>{choice}</button>)}
      {r.freeform && <form className="remote-row" onSubmit={(e) => {
        e.preventDefault();
        const value = new FormData(e.currentTarget).get('answer');
        if (typeof value === 'string' && value.trim()) answer({ kind: 'ask', answer: value.trim(), freeform: true });
      }}>
        <input required className="input" name="answer" aria-label="Answer" placeholder="Your answer" maxLength={8192} />
        <button className="btn primary" type="submit">Answer</button>
      </form>}
    </>
  );
  return (
    <form className="remote-stack" onSubmit={(e) => {
      e.preventDefault();
      answer({ kind: 'elicit', action: 'accept', content: formAnswer(r.fields, new FormData(e.currentTarget)) });
    }}>
      {r.source && <b>{r.source}</b>}
      <Markdown text={r.message} />
      {r.fields.map((f, i) => (
        <label key={f.key}>{f.title}{f.required ? ' *' : ''}
          {f.description && <small>{f.description}</small>}
          <Field f={f} name={String(i)} />
        </label>
      ))}
      <div className="remote-row">
        <button type="button" className="btn" onClick={() => answer({ kind: 'elicit', action: 'decline' })}>Decline</button>
        <button type="submit" className="btn primary">Submit</button>
      </div>
    </form>
  );
}

function toolDetail(tool: Preview) {
  if (!(tool.command || tool.output || tool.diff || tool.progress || tool.error)) return null;
  return (
    <div className="step-detail">
      {tool.command && <Well title="Command" text={tool.command} cmd />}
      {tool.output && <Well title="Output" text={tool.output} />}
      {tool.diff && <CodeBlock code={tool.diff.text} lang="diff" maxHeight={320} />}
      {tool.diff?.truncated && <span className="faint">Partial diff · see the full edit on the host</span>}
      {tool.progress && <span className="faint">{tool.progress}</span>}
      {tool.error && <div className="step-error">{tool.error}</div>}
    </div>
  );
}

type AgentScreen = Extract<Screen, { kind: 'agent' }>;

export interface ChatPosition {
  top?: number;
  caret?: { start: number; end: number; top: number };
}

function Transcript({ view, preview, position }: { view: AgentScreen; preview?: string; position: ChatPosition }) {
  const tail = view.messages.at(-1);
  const { scroller, feed, onScroll, away, unread, latest } = useChatScroll(
    `${view.messages.length}:${tail?.key}:${tail?.text.length}:${tail?.work?.parts.at(-1)?.i}:${tail?.streaming}:${view.status}`,
    true, position,
  );
  useLayoutEffect(() => {
    if (preview) latest();
  }, [preview, latest]);
  return (
    <div className="chat-pane">
      <div className="chat-scroll remote-log" ref={scroller} aria-label="Conversation" onScroll={onScroll}>
        <div className="chat-feed" ref={feed}>
          <ReadingHistory.Provider value={away}>
            {view.messages.map(({ role, text, key, streaming, work, level, count }, i) => {
              if (role === 'user') return (
                <div className="turn turn--user" key={key ?? i}>
                  <div className="user-msg"><div className="user-bubble">{text}</div></div>
                </div>
              );
              if (role === 'notice') return (
                <div className="turn" key={key ?? i}><Notice item={{ type: 'notice', text, level: level ?? 'info' }} count={count} /></div>
              );
              return (
                <div className="turn" key={key ?? i}>
                  {work && <WorkLog turn={work} latestAnswer={!!text && i === view.messages.length - 1} agent={work.live ? view.activity : null} toolDetail={toolDetail} showThinking />}
                  {text && <div className="answer">
                    <Markdown text={text} streaming={streaming} />
                    {streaming && <span className="stream-caret" />}
                  </div>}
                  {!!text && <div className="remote-copy">{!streaming && <CopyButton text={text} />}</div>}
                </div>
              );
            })}
          </ReadingHistory.Provider>
          {preview && <div className="turn turn--user sending" role="status"><div className="user-msg"><div className="user-bubble">{preview}</div></div></div>}
          {!preview && !view.messages.length && !view.request && <div className="remote-empty"><Icon name="copilot" /><strong>What would you like to work on?</strong></div>}
        </div>
      </div>
      {away && <button className="jump-latest" type="button" onClick={latest}><Icon name="arrow-down" /> {unread ? 'New activity' : 'Latest'}</button>}
    </div>
  );
}

function ModelControls({ controls, send, busy }: { controls: Controls; send: (input: Input) => void; busy: boolean }) {
  const model = controls.models.find((m) => m.id === controls.model);
  if (!controls.models.length) return null;
  return (
    <>
      <select aria-label="Model" className="remote-picker" disabled={busy} value={model?.id ?? ''} onChange={(e) => send({ type: 'model', model: e.target.value })}>
        {!model && <option disabled value="">{modelLabel(controls.model)}</option>}
        {controls.models.map((m) => <option key={m.id} value={m.id}>{m.name}{m.multiplier != null ? ` · ${m.multiplier}×` : ''}</option>)}
      </select>
      {model && model.efforts.length > 0 && (
        <select aria-label="Thinking effort" className="remote-picker" disabled={busy} value={controls.effort ?? 'auto'}
          onChange={(e) => send({ type: 'model', model: model.id, effort: e.target.value })}>
          <option value="auto">Auto{model.defaultEffort && ` (${effortLabel(model.defaultEffort)})`}</option>
          {model.efforts.map((effort) => <option value={effort} key={effort}>{effortLabel(effort)}</option>)}
        </select>
      )}
    </>
  );
}

export function RemoteAgent({ view, client, message, setMessage, positions }: {
  view: AgentScreen; client: Client; message: string; setMessage: Dispatch<SetStateAction<string>>; positions?: Map<number, ChatPosition>;
}) {
  const compact = useMobileComposer();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [answered, setAnswered] = useState('');
  const [preview, setPreview] = useState<{ text: string; before: AgentScreen['messages'] } | null>(null);
  const echoed = preview && view.messages.some((m, i) => m.role === 'user' && m.text === preview.text &&
    (m.key ? !preview.before.some((p) => p.key === m.key) : i >= preview.before.length));
  useEffect(() => {
    if (!preview) return;
    if (echoed) return setPreview(null);
    if (busy) return;
    // The limited share shows only recent turns, not the host's queue.
    const timer = window.setTimeout(() => setPreview(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [preview, echoed, busy]);
  const request = view.request;
  const chat = view.workspace?.active ?? 0;
  const [position] = useState<ChatPosition>(() => positions?.get(chat) ?? {});
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    positions?.set(chat, position);
    const el = box.current;
    if (!el) return;
    if (position.caret) {
      el.setSelectionRange(position.caret.start, position.caret.end);
      el.scrollTop = position.caret.top;
    }
    return () => {
      position.caret = { start: el.selectionStart, end: el.selectionEnd, top: el.scrollTop };
    };
  }, [position, positions, chat, !!request]);
  const id = request && request.type !== 'local' ? request.id : '';
  const send = async (input: Input) => {
    setBusy(true);
    setError('');
    if (input.type === 'message') {
      setPreview({ text: input.text.trimEnd(), before: view.messages });
      setMessage('');
    }
    try {
      await client.send(input);
      if (input.type === 'reply') setAnswered(input.id);
    } catch (e) {
      if (input.type === 'message') {
        setPreview(null);
        setMessage((next) => next ? `${input.text}\n\n${next}` : input.text);
      }
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const stop = view.controls?.canStop && (
    <button type="button" className="send-btn stop" aria-label="Stop reply" title="Stop reply" disabled={busy} onClick={() => void send({ type: 'stop' })}>
      <Icon name="debug-stop" />
    </button>
  );
  return (
    <div className="chat remote-chat">
      <Transcript view={view} position={position} preview={echoed ? undefined : preview?.text} />
      {view.autoApprove && <div className="remote-auto" role="status"><Icon name="shield" /> Approve all is on at the host</div>}
      {error && <div role="alert">{error}</div>}
      {request ? (
        <div className="prompt-dock">
          <div className="find-wrap">
            <fieldset key={id} className={`qcard remote-prompt ${request.type === 'permission' ? 'attention' : 'ask'}`} disabled={busy || (!!id && id === answered)}>
              <div className="qcard-head"><Icon name={request.type === 'permission' ? 'shield' : 'question'} />
                {request.type === 'permission' ? 'Approval needed' : 'Copilot needs you'}
                <span className="grow" />{stop}
              </div>
              <div className="qcard-body remote-stack">
                <Prompt request={request} answer={(reply) => void send({ type: 'reply', id, reply })} />
              </div>
            </fieldset>
          </div>
        </div>
      ) : (
        <div className="composer-wrap">
          <form className="composer" onSubmit={(e) => {
            e.preventDefault();
            if (message.trim() && !busy) void send({ type: 'message', text: message });
          }}>
            <textarea ref={box} aria-label="Message Copilot" placeholder="Message Copilot" rows={2} value={message} maxLength={8192} onChange={(e) => setMessage(e.target.value)}
              {...(compact ? mobileChatInput : {})}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }} />
            <div className="composer-bar">
              {view.controls?.models.length ? (
                <ComposerTools>
                  <ModelControls controls={view.controls} busy={busy} send={(input) => void send(input)} />
                  <span className="grow" />
                </ComposerTools>
              ) : <span className="grow" />}
              {stop}
              <button type="submit" disabled={busy || !message.trim()} className="send-btn" aria-label="Send" title="Send"><Icon name="arrow-up" /></button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
