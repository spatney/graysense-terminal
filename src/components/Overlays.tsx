import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { act, attachTo, captureNote, changeFolder, changeSettings, closeBay, closePane, goTo, maximizeBay, newAgentIn, newAgentInWorktreeOf, newSession, newShell, newShellIn, openSession, openSessionFile, openWorkspace, pickFiles, restartToUpdate, revealMemory, revealMission, search, setAutoApprove, setLayout, setMode, setSide, showCustomize, showMemory, toggleDrawer } from '../lib/api';
import { NARROW_WINDOW, statusClass, topBays } from '../lib/bays';
import { findMissions, STATUS_NAMES } from '../lib/missions';
import { rankNotes } from '../lib/notes';
import { NoteCapture } from './NoteCapture';
import { type NextItem, NextItemLabel, useNextUp } from './NextUp';
import { ago, baseName, contextLabel, effortLabel, human, plural, shortPath } from '../lib/format';
import { isImagePath, useImageUrl } from '../lib/images';
import { focusComposer, openOverlay, type Overlay, setDock, setDraft, toast, useUi } from '../lib/store';
import { THEMES } from '../lib/theme';
import type { ItemDto, MemoryDto, MissionDto, SearchHit } from '../lib/types';
import { nextWaiting, waitingPrompts } from '../lib/waiting';
import { changelog, notesIn } from '../lib/changelog';
import { slug } from '../lib/slash';
import { used } from '../lib/tips';
import { Markdown } from './Markdown';
import { SetupCard } from './agent/SetupCard';
import { AgentsOverview } from './AgentsOverview';
import { Icon, Kbd, Marked, Modal, copyText } from './ui';
import { CopySetupDialog, WorktreeDialog } from './lazy';
import { stopsText } from '../lib/closing';
import { goThroughMessages } from '../lib/nav';
import { disconnectRemote, native, web } from '../lib/platform';

// Keep the mode check at the import site so Vite omits the host-only chunk.
const RemoteDialog = import.meta.env.MODE === 'remote' || web ? RemoteConnection : lazy(() => import('../remote/RemoteDialog'));
const FileViewer = lazy(() => import('./FileViewer'));

function RemoteConnection({ onClose }: { onClose: () => void }) {
  return <Modal onClose={onClose} labelledBy="remote-title">
    <div className="modal-body"><h3 id="remote-title">Remote access</h3><p>Connected to a shared Graysense app. Sharing is managed on the host.</p></div>
    <div className="modal-foot">
      <button type="button" className="btn" onClick={onClose}>Back</button>
      <button type="button" className="btn danger" onClick={disconnectRemote}>Disconnect</button>
    </div>
  </Modal>;
}

export function Overlays() {
  const overlay = useUi((s) => s.overlay);
  if (!overlay) return null;
  const close = () => openOverlay(null);
  switch (overlay.kind) {
    case 'search':
      return <CommandBar initial={overlay.query ?? ''} onClose={close} />;
    case 'palette':
      return <CommandBar initial={overlay.mode === 'tabs' ? '@' : '> '} onClose={close} />;
    case 'shortcuts':
      return <Shortcuts onClose={close} />;
    case 'setup':
      return <SetupOverlay onClose={close} />;
    case 'remote':
      return <Suspense fallback={null}><RemoteDialog bay={overlay.bay} onClose={close} /></Suspense>;
    case 'agents':
      return <AgentsOverview onClose={close} />;
    case 'whatsNew':
      return <WhatsNew version={overlay.version} onClose={close} />;
    case 'savePrompt':
      return <SavePrompt o={overlay} onClose={close} />;
    case 'usage':
      return <Usage bay={overlay.bay} onClose={close} />;
    case 'workspaces':
      return <Workspaces save={overlay.save} onClose={close} />;
    case 'compare':
      return <Compare o={overlay} onClose={close} />;
    case 'confirm':
      return <Confirm o={overlay} onClose={close} />;
    case 'note':
      return <NoteOverlay o={overlay} onClose={close} />;
    case 'image':
      return <ImageOverlay key={overlay.path} path={overlay.path} onClose={close} />;
    case 'file':
      if (isImagePath(overlay.path)) return <ImageOverlay key={overlay.path} path={overlay.path} bay={overlay.bay} onClose={close} />;
      return (
        <Suspense fallback={<Modal onClose={close}><div className="modal-body" role="status">Opening file…</div></Modal>}>
          <FileViewer key={`${overlay.bay}:${overlay.path}`} {...overlay} onClose={close} />
        </Suspense>
      );
    case 'worktree':
      return (
        <Suspense fallback={null}>
          <WorktreeDialog key={overlay.bay} bay={overlay.bay} onClose={close} />
        </Suspense>
      );
    case 'worktreeSetup':
      return (
        <Suspense fallback={null}>
          <CopySetupDialog key={overlay.bay} bay={overlay.bay} onClose={close} />
        </Suspense>
      );
  }
}

/** What a session's model calls used, by model, and its premium requests. */
function Usage({ bay, onClose }: { bay: number; onClose: () => void }) {
  const b = useUi((s) => s.bays.find((x) => x.id === bay));
  const models = useUi((s) => s.app?.models ?? NONE);
  const usage = b?.agent?.usage ?? [];
  const name = (id: string) => models.find((m) => m.id === id)?.name || id;
  const total = usage.reduce((n, u) => n + u.input + u.output, 0);
  const cost = b?.agent?.premiumCost;
  return (
    <Modal onClose={onClose} width={560} labelledBy="usage-title">
      <div className="modal-body col" style={{ gap: 12 }}>
        <h3 id="usage-title" style={{ margin: 0 }}>
          Usage · {b?.title ?? 'this session'}
        </h3>
        <table className="usage-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Calls</th>
              <th>In</th>
              <th>Out</th>
              <th data-tip="Read from the prompt cache (usually cheaper)">Cached</th>
            </tr>
          </thead>
          <tbody>
            {usage.map((u) => (
              <tr key={u.model}>
                <td>{name(u.model)}</td>
                <td>{u.calls}</td>
                <td>{human(u.input)}</td>
                <td>{human(u.output)}</td>
                <td>{human(u.cacheRead)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <span className="faint">
          {human(total)} tokens in all{cost != null ? ` · ${plural(+cost.toFixed(2), 'premium request')}` : ''}
        </span>
      </div>
    </Modal>
  );
}

/** A stable empty list for selectors (a new one each time would never settle). */
const NONE: never[] = [];

/** Most models a message goes to at once. */
const MOST_MODELS = 4;

/** Send a message to several models at once, each in a copy of the session, to compare their answers side by side. */
function Compare({ o, onClose }: { o: Extract<Overlay, { kind: 'compare' }>; onClose: () => void }) {
  const b = useUi((s) => s.bays.find((x) => x.id === o.bay));
  const models = useUi((s) => s.app?.models ?? NONE);
  const conversation = useUi((s) => (s.transcripts[o.bay]?.length ?? 0) > 0);
  const agent = b?.agent;
  const [text, setText] = useState(o.text);
  const [picked, setPicked] = useState<string[]>(() => (agent?.model && models.some((m) => m.id === agent.model) ? [agent.model] : []));
  const [repo, setRepo] = useState(false);
  const [worktrees, setWorktrees] = useState(true);
  const folder = agent && !agent.deferred ? b?.cwd : null;
  useEffect(() => {
    if (!folder) return;
    let live = true;
    void act<boolean>({ type: 'inRepo', path: folder }).then((r) => live && setRepo(r === true));
    return () => {
      live = false;
    };
  }, [folder]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < MOST_MODELS ? [...p, id] : p));
  const cost = +picked.reduce((n, id) => n + (models.find((m) => m.id === id)?.multiplier ?? 0), 0).toFixed(2);
  const ready = picked.length >= 2 && !!text.trim();
  const send = async () => {
    if (!ready || (await act({ type: 'compare', bay: o.bay, text, models: picked, worktrees: repo && worktrees })) === undefined) return;
    setDraft(o.bay, '');
    onClose();
  };
  return (
    <Modal onClose={onClose} width={580} labelledBy="compare-title">
      <div className="modal-body col" style={{ gap: 10 }}>
        <h3 id="compare-title" style={{ margin: 0 }}>
          Send to several models
        </h3>
        <span className="faint">
          {conversation ? 'Each model gets a copy of this conversation and your message.' : 'Each model gets your message in a session of its own.'} They show side by side; keep the one you like best, and the others close.
        </span>
        <textarea
          className="textarea"
          aria-label="Message"
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="compare-models" role="group" aria-label="Models (up to four)">
          {models.map((m) => {
            const on = picked.includes(m.id);
            return (
              <label key={m.id} className={`compare-model${on ? ' on' : ''}`}>
                <input type="checkbox" aria-label={m.multiplier != null ? `${m.name}, ${Number(m.multiplier.toFixed(2))}×` : m.name} checked={on} disabled={!on && picked.length >= MOST_MODELS} onChange={() => toggle(m.id)} />
                <span className="grow ellipsis">{m.name}</span>
                {m.multiplier != null && <span className="faint">{Number(m.multiplier.toFixed(2))}×</span>}
              </label>
            );
          })}
        </div>
        {repo ? (
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={worktrees} onChange={(e) => setWorktrees(e.target.checked)} />
            Give each a separate copy (Git worktree) so their changes don't mix
          </label>
        ) : folder ? (
          <span className="faint" style={{ fontSize: 12 }}>
            They work in the same folder, so files one changes change for the others too.
          </span>
        ) : null}
        <div className="row" style={{ gap: 8 }}>
          <span className="faint grow" aria-live="polite">
            {picked.length < 2 ? 'Pick two to four models.' : cost > 0 ? `About ${plural(cost, 'premium request')} for this message.` : 'No premium requests for this message.'}
          </span>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!ready} data-keys="Ctrl+Enter" onClick={() => void send()}>
            {picked.length >= 2 ? `Send to ${picked.length} models` : 'Send'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Saved workspaces: keep what's open as one, and open, rename or delete them. */
function Workspaces({ save, onClose }: { save?: boolean; onClose: () => void }) {
  const list = useUi((s) => s.app?.workspaces ?? NONE);
  const open = useUi((s) => s.bays.filter((b) => b.owner == null).length);
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (save) field.current?.focus();
  }, [save]);
  const same = list.find((w) => w.name.toLowerCase() === name.trim().toLowerCase());
  const keep = async () => {
    if (!name.trim() || (await act({ type: 'workspaceSave', name })) === undefined) return;
    setName('');
  };
  const rename = async () => {
    if (!renaming) return;
    const { from, to } = renaming;
    if (to.trim() && to.trim() !== from && (await act({ type: 'workspaceRename', name: from, to })) === undefined) return;
    setRenaming(null);
  };
  const go = (w: string, replace: boolean) => {
    onClose();
    void openWorkspace(w, replace);
  };
  return (
    <Modal onClose={onClose} width={580} labelledBy="ws-title">
      <div className="modal-body col" style={{ gap: 12 }}>
        <h3 id="ws-title" style={{ margin: 0 }}>
          Workspaces
        </h3>
        <span className="faint">A workspace opens a set of sessions and terminals again, in the layout you had them. Workspaces are kept on this PC.</span>
        <form
          className="row"
          style={{ gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void keep();
          }}
        >
          <input
            ref={field}
            className="input grow"
            aria-label="Workspace name"
            placeholder={open ? `Name for the ${open === 1 ? 'open session' : `${open} open sessions and terminals`}` : 'Open some sessions to save them as a workspace'}
            value={name}
            disabled={!open}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" className="btn primary" disabled={!open || !name.trim()}>
            {same ? 'Replace' : 'Save'}
          </button>
        </form>
        {same && (
          <span className="faint" style={{ fontSize: 12, marginTop: -6 }}>
            Replaces the saved {same.name}.
          </span>
        )}
        {list.length ? (
          <ul className="ws-list" aria-label="Saved workspaces">
            {list.map((w) => (
              <li key={w.name} className="ws-row">
                {renaming?.from === w.name ? (
                  <input
                    className="input grow"
                    autoFocus
                    data-keep-escape
                    aria-label={`New name for ${w.name}`}
                    value={renaming.to}
                    onChange={(e) => setRenaming({ from: w.name, to: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void rename();
                      else if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <span className="grow ws-name">
                    {w.name}
                    <span className="faint"> · {plural(w.bays, 'session')}</span>
                  </span>
                )}
                <button type="button" className="btn sm" data-tip="Open beside what’s open" onClick={() => go(w.name, false)}>
                  Open
                </button>
                <button type="button" className="btn sm ghost" data-tip="Close what’s open and open this instead" onClick={() => go(w.name, true)}>
                  Switch to
                </button>
                <button type="button" className="icon-btn sm" aria-label={`Rename ${w.name}`} data-tip="Rename" onClick={() => setRenaming({ from: w.name, to: w.name })}>
                  <Icon name="edit" />
                </button>
                <button type="button" className="icon-btn sm" aria-label={`Delete ${w.name}`} data-tip="Delete" onClick={() => void act({ type: 'workspaceDelete', name: w.name })}>
                  <Icon name="trash" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <span className="faint">No saved workspaces yet.</span>
        )}
      </div>
    </Modal>
  );
}

/** Keep a message as a prompt, or change one: a name, and text with {{placeholders}} to fill in. */
function SavePrompt({ o, onClose }: { o: Extract<Overlay, { kind: 'savePrompt' }>; onClose: () => void }) {
  const [name, setName] = useState(o.name ?? '');
  const [text, setText] = useState(o.text);
  const save = async () => {
    if ((await act({ type: 'promptSave', id: o.id, name, text })) === undefined) return;
    onClose();
    if (o.id == null) toast('ok', `Saved. Type /${slug(name || text.split('\n')[0])} to use it.`);
  };
  return (
    <Modal onClose={onClose} width={560} labelledBy="prompt-title">
      <div className="modal-body col" style={{ gap: 10 }}>
        <h3 id="prompt-title" style={{ margin: 0 }}>
          {o.id == null ? 'Save as a prompt' : 'Change prompt'}
        </h3>
        <input className="input" aria-label="Name" placeholder="Name (what you type after /)" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea className="textarea" aria-label="Prompt" rows={6} value={text} onChange={(e) => setText(e.target.value)} />
        <span className="faint" style={{ fontSize: 12 }}>
          Write {'{{like this}}'} for parts to fill in each time: Tab goes from one to the next.
        </span>
        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          {o.id != null && (
            <button
              type="button"
              className="btn danger"
              onClick={() => {
                void act({ type: 'promptDelete', id: o.id! });
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={!text.trim()} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** A version's notes, from the changelog built in. */
function WhatsNew({ version, onClose }: { version?: string; onClose: () => void }) {
  const [notes, setNotes] = useState<{ version: string; notes: string } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void changelog().then((c) => live && setNotes(notesIn(c, version) ?? notesIn(c)));
    return () => {
      live = false;
    };
  }, [version]);
  return (
    <Modal onClose={onClose} width={680} labelledBy="whats-new-title">
      <div className="modal-body row" style={{ paddingBottom: 6 }}>
        <h3 id="whats-new-title" className="grow" style={{ margin: 0 }}>
          What's new{notes ? ` in ${notes.version}` : ''}
        </h3>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="modal-body whats-new selectable">{notes === undefined ? <span className="spinner" /> : notes ? <Markdown text={notes.notes} /> : <p>No notes for this version.</p>}</div>
    </Modal>
  );
}

/** The setup card over the window (from the account menu), until Copilot can be used. */
function SetupOverlay({ onClose }: { onClose: () => void }) {
  const setup = useUi((s) => s.app?.setup ?? null);
  useEffect(() => {
    if (!setup) onClose();
  }, [setup, onClose]);
  if (!setup) return null;
  return (
    <Modal onClose={onClose} width={520} labelledBy="setup-title">
      <div className="modal-body">
        <SetupCard setup={setup} />
      </div>
    </Modal>
  );
}

/** An image, large: its name and size, and what you can do with the file. */
function ImageOverlay({ path, bay, onClose }: { path: string; bay?: number; onClose: () => void }) {
  const url = useImageUrl(path);
  const [size, setSize] = useState<[number, number] | null>(null);
  const name = baseName(path);
  return (
    <Modal onClose={onClose} width="auto" className="image-viewer" labelledBy="image-title">
      <div className="image-viewer-head">
        <Icon name="file-media" />
        <h3 id="image-title" className="ellipsis" data-tip={path}>
          {name}
        </h3>
        {size && (
          <span className="faint">
            {size[0]} × {size[1]}
          </span>
        )}
        <span className="grow" />
        {bay != null && (
          <button type="button" className="icon-btn" aria-label="Attach to message" data-tip="Attach to message" onClick={() => { onClose(); void attachTo(bay, path); }}>
            <Icon name="attach" />
          </button>
        )}
        <button type="button" className="icon-btn" aria-label="Open" data-tip="Open" onClick={() => void act({ type: 'openPath', path })}>
          <Icon name="link-external" />
        </button>
        <button type="button" className="icon-btn" aria-label="Reveal in File Explorer" data-tip="Reveal in File Explorer" onClick={() => void act({ type: 'revealPath', path })}>
          <Icon name="folder-opened" />
        </button>
        <button type="button" className="icon-btn" aria-label="Copy path" data-tip="Copy path" onClick={() => void copyText(path, 'Path copied')}>
          <Icon name="copy" />
        </button>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="image-viewer-body">
        {url === undefined ? <span className="spinner" /> : url === null ? <p className="faint">Graysense can’t show this image. It may have been moved or deleted.</p> : <img src={url} alt={name} onLoad={(e) => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])} />}
      </div>
    </Modal>
  );
}

/** Ctrl+Shift+S: save a note from anywhere. Files dropped on the window while it's open go in it. */
function NoteOverlay({ o, onClose }: { o: Extract<Overlay, { kind: 'note' }>; onClose: () => void }) {
  return (
    <Modal onClose={onClose} width={540} labelledBy="note-title">
      <div className="nts-modal-head">
        <Icon name="bookmark" />
        <h3 id="note-title">Save a note</h3>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="nts-modal-body">
        <NoteCapture initial={o} autoFocus dropTarget="overlay" onSaved={onClose} onCancel={onClose} />
        <div className="nts-modal-hint">Write what happened and who it was for, then drop in the files or links you used. Ask about it later in Memory › Notes, or just ask an agent.</div>
      </div>
    </Modal>
  );
}

/** Arrow keys move through `count` items; Enter runs one. */
function useListKeys(count: number, run: (i: number, e: React.KeyboardEvent) => void) {
  const [hot, setHot] = useState(0);
  useEffect(() => setHot((h) => Math.min(h, Math.max(0, count - 1))), [count]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHot((h) => (count ? (h + 1) % count : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHot((h) => (count ? (h - 1 + count) % count : 0));
    } else if (e.key === 'Enter' && count) {
      e.preventDefault();
      run(hot, e);
    }
  };
  return { hot, setHot, onKeyDown };
}

function scrollHot(list: HTMLElement | null) {
  list?.querySelector('.finder-item.hot')?.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------ command bar

const SEARCH_MODES = [
  { mode: 'all', label: 'All', prefix: '', icon: 'search' },
  { mode: 'next', label: 'Next up', prefix: '!', icon: 'checklist' },
  { mode: 'sessions', label: 'Sessions', prefix: '@', icon: 'list-flat' },
  { mode: 'files', label: 'Files', prefix: '#', icon: 'file' },
  { mode: 'commands', label: 'Commands', prefix: '>', icon: 'terminal-cmd' },
] as const;

export function parseQuery(raw: string): { mode: (typeof SEARCH_MODES)[number]['mode']; q: string } {
  const query = raw.trim();
  const match = SEARCH_MODES.find((m) => m.prefix && query.startsWith(m.prefix));
  return { mode: match?.mode ?? 'all', q: match ? query.slice(match.prefix.length).trimStart() : query };
}

const RECENT_KEY = 'gs-recent-commands';

/** The commands run lately, the latest first. */
export function recentCommands(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function ranCommand(id: string) {
  localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentCommands().filter((x) => x !== id)].slice(0, 8)));
}

/** `all` for `q`, best first, those run lately (`recent`) ahead of others that match about as well. */
export function rankCommands(all: Command[], q: string, recent: string[]): Command[] {
  const boost = (c: Command) => {
    const i = recent.indexOf(c.id);
    return i < 0 ? 0 : Math.max(0, 30 - 4 * i);
  };
  return all
    .map((c) => ({ c, score: fuzzy(q, `${c.label} ${c.detail ?? ''} ${c.group}`) }))
    .filter((x) => x.score >= 0)
    .map((x) => ({ c: x.c, score: x.score + boost(x.c) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}

type Entry = { kind: 'next'; item: NextItem } | { kind: 'command'; c: Command } | { kind: 'note'; note: MemoryDto } | { kind: 'mission'; m: MissionDto } | { kind: 'hit'; h: SearchHit };

/**
 * One bar for everything (Ctrl+K): open sessions, notes, missions, past sessions, files and commands. `>`
 * narrows it to commands (Ctrl+Shift+P opens it so), `@` to sessions, `#` to files. Commands run
 * lately come first.
 */
function CommandBar({ initial, onClose }: { initial: string; onClose: () => void }) {
  const [query, setQuery] = useState(initial);
  const { mode, q } = parseQuery(query);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const status = useUi((s) => s.app?.search);
  const home = useUi((s) => s.app?.home);
  const focusedAgent = useUi((s) => s.bays.find((b) => b.id === s.app?.focused && b.kind === 'agent')?.id ?? null);
  const memories = useUi((s) => s.memory.memories);
  const missions = useUi((s) => s.missions);
  const nextUp = useNextUp();
  const commands = useCommands();
  const [recent] = useState(recentCommands);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => used('bar'), []);

  useEffect(() => {
    if (mode === 'commands' || mode === 'next') return setHits([]);
    let live = true;
    const t = window.setTimeout(
      () =>
        void search(q, 50)
          .then((h) => live && setHits(h))
          .catch(() => {}),
      q ? 70 : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [q, mode, status?.sessions, status?.files]);

  const sections = useMemo(() => {
    const out: { title: string; entries: Entry[] }[] = [];
    const add = (title: string, entries: Entry[]) => entries.length > 0 && out.push({ title, entries });
    const cmd = (cs: Command[]): Entry[] => cs.map((c) => ({ kind: 'command', c }));
    const featured = new Set<string>();
    const hit = (kind: SearchHit['kind']): Entry[] => hits
      .filter((h) => h.kind === kind && !(h.kind === 'session' && h.sessionId && featured.has(h.sessionId)))
      .map((h) => ({ kind: 'hit', h }));
    const tabs = commands.filter((c) => c.group === 'Tabs');
    // Past sessions come from the index, with what was said in them.
    const others = commands.filter((c) => c.group !== 'Tabs' && c.group !== 'Sessions');
    if (mode === 'next' || (mode === 'all' && !q)) {
      const words = q.toLowerCase().split(/\s+/);
      const work = mode === 'next' ? nextUp.filter((item) => {
        const text = `${item.title} ${item.detail} ${item.action}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }) : nextUp.slice(0, 3);
      add(mode === 'next' ? '' : 'Next up', work.map((item) => ({ kind: 'next', item })));
      if (mode === 'next') return out;
      for (const item of work) if (item.session) featured.add(item.session);
    }
    if (mode === 'commands') {
      if (q) add('', cmd(rankCommands(others, q, recent).slice(0, 50)));
      else {
        const lately = recent.map((id) => others.find((c) => c.id === id)).filter((c): c is Command => !!c);
        add('Recently used', cmd(lately));
        for (const group of [...new Set(others.map((c) => c.group))].filter((g) => g !== 'Recent folders' && g !== 'Model')) {
          add(group, cmd(others.filter((c) => c.group === group && !lately.includes(c))));
        }
        add('Recent folders', cmd(others.filter((c) => c.group === 'Recent folders' && !lately.includes(c)).slice(0, 4)));
      }
    } else if (mode === 'sessions') {
      add('Open', cmd(q ? rankCommands(tabs, q, []) : tabs));
      add('Sessions', hit('session'));
    } else if (mode === 'files') {
      add('Files in sessions', hit('file'));
    } else {
      add('Open', cmd(q ? rankCommands(tabs, q, []).slice(0, 3) : []));
      const notes = q ? rankNotes(memories.filter((m) => m.kind === 'note' && m.state === 'active'), q).slice(0, 4) : [];
      add('Notes', notes.map(({ note }) => ({ kind: 'note', note })));
      add('Missions', findMissions(missions, q).slice(0, 4).map((m) => ({ kind: 'mission', m })));
      add('Sessions', hit('session'));
      add('Files in sessions', hit('file'));
      add('Commands', cmd(q ? rankCommands(others, q, recent).slice(0, 5) : []));
    }
    return out;
  }, [commands, hits, memories, missions, mode, q, recent, nextUp]);
  const entries = useMemo(() => sections.flatMap((s) => s.entries), [sections]);

  const open = async (h: SearchHit, e?: { ctrlKey?: boolean; shiftKey?: boolean }) => {
    if (h.kind === 'session' && h.sessionId) {
      await openSession(h.sessionId);
    } else if (h.path) {
      if (e?.shiftKey && focusedAgent != null) {
        await act({ type: 'attach', bay: focusedAgent, paths: [h.path] });
        focusComposer(focusedAgent);
        toast('ok', `Attached ${baseName(h.path)}`);
      } else if (e?.ctrlKey) void act({ type: 'revealPath', path: h.path });
      else openSessionFile(focusedAgent, h.path, h.line);
    }
  };
  const run = (i: number, e?: { ctrlKey?: boolean; shiftKey?: boolean }) => {
    const en = entries[i];
    if (!en) return;
    onClose();
    if (en.kind === 'next') en.item.open();
    else if (en.kind === 'command') {
      if (en.c.group !== 'Tabs') ranCommand(en.c.id);
      en.c.run();
    } else if (en.kind === 'note') {
      if (e?.ctrlKey) void act<number>({ type: 'noteAsk', question: q, ids: [en.note.id] }).then((b) => b != null && goTo(b));
      else revealMemory(en.note.id);
    } else if (en.kind === 'mission') revealMission(en.m.id);
    else void open(en.h, e);
  };
  const { hot, setHot, onKeyDown } = useListKeys(entries.length, (i, e) => run(i, e));
  useEffect(() => scrollHot(list.current), [hot]);
  const current = entries[hot];
  const updateQuery = (value: string) => {
    setQuery(value);
    setHot(0);
    if (list.current) list.current.scrollTop = 0;
  };

  const row = (en: Entry, i: number) => {
    const cls = `finder-item ${i === hot ? 'hot' : ''}`;
    const pick = { onPointerMove: () => setHot(i), onClick: (e: React.MouseEvent) => run(i, e) };
    if (en.kind === 'next') {
      return (
        <button key={en.item.key} type="button" className={`${cls} next-item`} {...pick}>
          <NextItemLabel item={en.item} />
        </button>
      );
    }
    if (en.kind === 'command') {
      const c = en.c;
      return (
        <button key={`c:${c.id}`} type="button" className={cls} {...pick}>
          {c.dot ? <span className={`dot ${c.dot}`} /> : <Icon name={c.icon} />}
          <span className="finder-item-main">
            <span className="finder-item-title">{c.label}</span>
            {c.detail && <span className="finder-item-sub">{c.detail}</span>}
          </span>
          {q && mode !== 'sessions' && c.group !== 'Tabs' && <span className="finder-item-meta">{c.group}</span>}
          {c.keys && <Kbd keys={c.keys} />}
        </button>
      );
    }
    if (en.kind === 'note') {
      const note = en.note;
      return (
        <button key={`n:${note.id}`} type="button" className={cls} {...pick}>
          <Icon name="bookmark" />
          <span className="finder-item-main">
            <span className="finder-item-title">{note.text.split('\n')[0]}</span>
            {note.attachments.length > 0 && <span className="finder-item-sub">{note.attachments.map((a) => a.name).join(' · ')}</span>}
          </span>
          <span className="finder-item-meta">{ago(note.created)}</span>
        </button>
      );
    }
    if (en.kind === 'mission') {
      const m = en.m;
      return (
        <button key={`m:${m.id}`} type="button" className={cls} {...pick}>
          <Icon name="rocket" />
          <span className="finder-item-main">
            <span className="finder-item-title">{m.title}</span>
            <span className="finder-item-sub">{m.dir ? `${STATUS_NAMES[m.status]} · ${baseName(m.dir)}` : STATUS_NAMES[m.status]}</span>
          </span>
          <span className="finder-item-meta">{ago(m.finished ?? m.created)}</span>
        </button>
      );
    }
    const h = en.h;
    return (
      <button key={`${h.kind}:${h.sessionId ?? h.path}`} type="button" className={cls} {...pick}>
        <Icon name={h.kind === 'session' ? 'comment-discussion' : 'file'} />
        <span className="finder-item-main">
          <span className="finder-item-title">
            <Marked text={h.title} ranges={h.titleRanges} />
            {h.line != null && <span className="faint"> :{h.line}</span>}
          </span>
          {h.snippet ? (
            <span className="finder-item-sub">
              <Marked text={h.snippet} ranges={h.snippetRanges} />
            </span>
          ) : (
            h.location && <span className="finder-item-sub">{shortPath(h.location, home)}</span>
          )}
        </span>
        <span className="finder-item-meta">{h.modified ? ago(h.modified) : ''}</span>
      </button>
    );
  };

  let at = 0;
  const empty = mode === 'next' ? (q ? 'No matching work.' : 'All caught up. Requests, reviews and unfinished sessions appear here.')
    : mode === 'commands' ? 'No matching commands.' : !status?.built && mode !== 'sessions' ? 'Indexing sessions and files…' : q ? 'Nothing matches.' : mode === 'files' ? 'No files yet.' : 'Type to search.';
  return (
    <Modal onClose={onClose} className="finder" width={660} labelledBy="finder-title">
      <div className="finder-input">
        <Icon name={SEARCH_MODES.find((m) => m.mode === mode)!.icon} />
        <input id="finder-title" ref={input} autoFocus value={query} placeholder="Search sessions, notes, missions, files and commands" aria-label="Search or run a command" onChange={(e) => updateQuery(e.target.value)} onKeyDown={onKeyDown} spellCheck={false} />
        {status?.building && mode !== 'commands' && mode !== 'next' && <span className="spinner sm" data-tip="Updating the index" />}
      </div>
      <div className="finder-modes" role="group" aria-label="Search in">
        {SEARCH_MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            aria-pressed={mode === m.mode}
            aria-label={m.label}
            onClick={() => {
              updateQuery(m.prefix ? `${m.prefix} ${q}` : q);
              input.current?.focus();
            }}
          >
            {m.label}
            {m.prefix && <Kbd keys={[m.prefix]} />}
          </button>
        ))}
      </div>
      <div className="finder-list" ref={list}>
        {entries.length === 0 && <div className="finder-empty">{empty}</div>}
        {sections.map((s) => (
          <div key={s.title || 'all'}>
            {s.title && <div className="finder-group section-label">{s.title}</div>}
            {s.entries.map((en) => row(en, at++))}
          </div>
        ))}
      </div>
      <div className="finder-foot">
        {current && (
          <span>
            <Kbd keys={['↵']} /> {current.kind === 'command' ? (current.c.group === 'Tabs' ? 'Go' : 'Run') : 'Open'}
          </span>
        )}
        {current?.kind === 'note' && (
          <span>
            <Kbd keys={['Ctrl', '↵']} /> Ask Copilot
          </span>
        )}
        {current?.kind === 'hit' && current.h.kind === 'file' && (
          <span>
            <Kbd keys={['Ctrl', '↵']} /> Reveal file
          </span>
        )}
        {focusedAgent != null && current?.kind === 'hit' && current.h.kind === 'file' && (
          <span>
            <Kbd keys={['Shift', '↵']} /> Attach file
          </span>
        )}
        <span className="grow" />
        <span>
          <Kbd keys={['Esc']} /> Close
        </span>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ palette

interface Command {
  id: string;
  label: string;
  icon: string;
  /** A status dot in place of the icon (`statusClass`). */
  dot?: string;
  /** Said beside the label, smaller (a tab's folder). */
  detail?: string;
  group: string;
  keys?: string[];
  run: () => void;
}

/** Fuzzy subsequence score (higher is better), or -1. */
export function fuzzy(query: string, text: string): number {
  const q = query.toLowerCase().trim();
  if (!q) return 0;
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 100 - direct + (direct === 0 || t[direct - 1] === ' ' ? 20 : 0);
  let ti = 0;
  let score = 0;
  for (const ch of q) {
    if (ch === ' ') continue;
    const at = t.indexOf(ch, ti);
    if (at < 0) return -1;
    score += at === ti ? 3 : 1;
    ti = at + 1;
  }
  return score;
}

/** The text of the last finished answer in items. */
function lastAnswer(items: (ItemDto | undefined)[] | undefined): string | null {
  const it = items?.findLast((i) => i?.type === 'assistant' && i.done && i.text.trim());
  return it?.type === 'assistant' ? it.text : null;
}

function useCommands(): Command[] {
  const s = useUi.getState();
  const top = topBays(s.bays);
  const focused = top.find((b) => b.id === s.app?.focused) ?? null;
  const split = s.app?.split ?? [];
  const paned = !!focused && split.length > 1 && split.includes(focused.id);
  const cmds: Command[] = [
    { id: 'new', label: 'New session', icon: 'comment-discussion', group: 'Start', keys: ['Ctrl', 'Shift', 'N'], run: () => void newSession() },
    ...(!web ? [{ id: 'new-incognito', label: 'New incognito session (no memory)', icon: 'eye-closed', group: 'Start', run: () => void newSession(undefined, true) }] : []),
    { id: 'new-in', label: 'New agent in folder…', icon: 'folder-opened', group: 'Start', run: () => void newAgentIn() },
    { id: 'new-worktree', label: 'New agent in a separate copy (Git worktree)…', icon: 'git-branch', group: 'Start', run: () => void newAgentInWorktreeOf() },
    { id: 'term', label: 'New terminal', icon: 'terminal', group: 'Start', keys: ['Ctrl', 'Shift', 'T'], run: () => void newShell() },
    { id: 'term-in', label: 'New terminal in folder…', icon: 'folder', group: 'Start', run: () => void newShellIn() },
    { id: 'remote', label: 'Remote access…', icon: 'remote', group: 'Graysense', run: () => setTimeout(() => openOverlay({ kind: 'remote' })) },
    { id: 'idea', label: 'Capture an idea', icon: 'rocket', group: 'Start', keys: ['Ctrl', 'Shift', 'I'], run: () => captureIdea() },
    { id: 'note', label: 'Save a note', icon: 'bookmark', group: 'Start', keys: ['Ctrl', 'Shift', 'S'], run: () => setTimeout(() => captureNote()) },
    { id: 'p-notes', label: 'Show notes', icon: 'archive', group: 'Go', run: () => void showMemory('notes') },
    { id: 'search', label: 'Search sessions and files', icon: 'search', group: 'Go', keys: ['Ctrl', 'K'], run: () => setTimeout(() => openOverlay({ kind: 'search' })) },
    ...(waitingPrompts(s.bays, s.transcripts).length ? [{ id: 'waiting', label: 'Go to what needs you', icon: 'bell-dot', group: 'Go', keys: ['Ctrl', 'Shift', 'A'], run: () => setTimeout(() => nextWaiting()) }] : []),
    { id: 'agents', label: 'Show all agents', icon: 'organization', group: 'Go', keys: ['Ctrl', 'Shift', 'O'], run: () => setTimeout(() => openOverlay({ kind: 'agents' })) },
    { id: 'p-sessions', label: 'Find a session', icon: 'comment-discussion', group: 'Go', keys: ['Ctrl', 'Shift', 'H'], run: () => setTimeout(() => openOverlay({ kind: 'palette', mode: 'tabs' })) },
    { id: 'p-missions', label: 'Show missions', icon: 'rocket', group: 'Go', run: () => void setSide('missions') },
    ...(s.organizer && s.missions.filter((m) => m.status !== 'done').length > 1
      ? [{ id: 'organize', label: 'Organize missions with Copilot', icon: 'wand', group: 'Missions', run: () => void Promise.resolve(setSide('missions')).then(() => act({ type: 'missionsOrganize' })) }]
      : []),
    { id: 'p-memory', label: 'Show memory', icon: 'lightbulb-sparkle', group: 'Go', keys: ['Ctrl', 'Shift', 'M'], run: () => void setSide('memory') },
    { id: 'p-review', label: 'Review what agents learned', icon: 'checklist', group: 'Go', run: () => void showMemory('review') },
    { id: 'p-mcp', label: 'Show MCP servers', icon: 'server-process', group: 'Go', run: () => void showCustomize('mcp') },
    { id: 'p-plugins', label: 'Show plugins', icon: 'extensions', group: 'Go', run: () => void showCustomize('plugins') },
    { id: 'p-prompts', label: 'Show saved prompts', icon: 'comment', group: 'Go', run: () => void showCustomize('prompts') },
    { id: 'p-skills', label: 'Show custom agents and skills', icon: 'sparkle', group: 'Go', run: () => void showCustomize('skills') },
    { id: 'p-settings', label: 'Open settings', icon: 'settings-gear', group: 'Go', keys: ['Ctrl', ','], run: () => void setSide('settings') },
    { id: 'p-toggle', label: 'Show or hide the sidebar', icon: 'layout-sidebar-left', group: 'View', keys: ['Ctrl', 'Shift', 'B'], run: () => toggleSidebar() },
    ...THEMES.map((t) => ({ id: `theme-${t.id}`, label: `Theme: ${t.name} (${t.mode.toLowerCase()})`, icon: 'symbol-color', group: 'View', run: () => void changeSettings({ theme: t.id }) })),
    ...(['grid', 'columns', 'rows'] as const).map((l) => ({ id: `layout-${l}`, label: `Side by side: ${{ grid: 'Arrange automatically', columns: 'Columns', rows: 'Rows' }[l]}`, icon: { grid: 'layout', columns: 'split-horizontal', rows: 'split-vertical' }[l], group: 'View', run: () => void setLayout(l) })),
    { id: 'zoom-in', label: 'Zoom in', icon: 'zoom-in', group: 'View', keys: ['Ctrl', '='], run: () => zoomBy(0.1) },
    { id: 'zoom-out', label: 'Zoom out', icon: 'zoom-out', group: 'View', keys: ['Ctrl', '-'], run: () => zoomBy(-0.1) },
    { id: 'zoom-reset', label: 'Reset zoom', icon: 'screen-normal', group: 'View', keys: ['Ctrl', '0'], run: () => void changeSettings({ zoom: 1 }) },
    {
      id: 'memory-toggle',
      label: s.settings?.['memory.enabled'] ? 'Turn memory off' : 'Turn memory on',
      icon: 'lightbulb-sparkle',
      group: 'Memory',
      run: () => void act({ type: 'setSettings', changes: { 'memory.enabled': !s.settings?.['memory.enabled'] } }),
    },
    { id: 'whats-new', label: `What's new in Graysense${s.app?.version ? ` ${s.app.version}` : ''}`, icon: 'megaphone', group: 'Graysense', run: () => setTimeout(() => openOverlay({ kind: 'whatsNew', version: s.app?.version })) },
    { id: 'updates', label: 'Check for updates', icon: 'cloud-download', group: 'Graysense', run: () => void act({ type: 'updateCheck' }) },
    ...(s.update?.phase === 'ready' ? [{ id: 'restart', label: `Restart to update to ${s.update.nextVersion ?? 'the new version'}`, icon: 'debug-restart', group: 'Graysense', run: () => void restartToUpdate() }] : []),
    { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard', group: 'Graysense', keys: ['Ctrl', '/'], run: () => setTimeout(() => openOverlay({ kind: 'shortcuts' })) },
    { id: 'config', label: 'Reveal Graysense data folder', icon: 'folder-library', group: 'Graysense', run: () => s.app && void act({ type: 'revealPath', path: s.app.configDir }) },
    ...(top.length ? [{ id: 'ws-save', label: 'Save the open sessions as a workspace…', icon: 'save', group: 'Workspaces', run: () => setTimeout(() => openOverlay({ kind: 'workspaces', save: true })) }] : []),
    { id: 'ws-manage', label: 'Manage workspaces…', icon: 'multiple-windows', group: 'Workspaces', run: () => setTimeout(() => openOverlay({ kind: 'workspaces' })) },
    ...(s.app?.workspaces ?? []).flatMap((w) => [
      { id: `ws-open-${w.name}`, label: `Open workspace: ${w.name}`, icon: 'multiple-windows', detail: plural(w.bays, 'session'), group: 'Workspaces', run: () => void openWorkspace(w.name) },
      ...(top.length ? [{ id: `ws-switch-${w.name}`, label: `Switch to workspace: ${w.name}`, icon: 'multiple-windows', detail: 'Closes what’s open', group: 'Workspaces', run: () => void openWorkspace(w.name, true) }] : []),
    ]),
  ];
  if (focused) {
    const here = focused.kind === 'agent' ? 'This session' : 'This terminal';
    cmds.push(
      { id: 'close', label: `Close “${focused.title}”`, icon: 'close', group: here, keys: ['Ctrl', 'Shift', 'W'], run: () => void closeBay(focused.id) },
      ...(paned
        ? [
            { id: 'max', label: s.app?.maximized ? 'Show side by side' : 'Maximize this pane', icon: s.app?.maximized ? 'screen-normal' : 'screen-full', group: here, keys: ['Ctrl', 'Shift', '↵'], run: () => void maximizeBay(focused.id) },
            { id: 'pane-close', label: 'Close this pane (it stays open)', icon: 'close', group: here, run: () => void closePane(focused.id) },
          ]
        : []),
      { id: 'reveal', label: 'Reveal folder in File Explorer', icon: 'folder-opened', group: here, run: () => void act({ type: 'revealPath', path: focused.cwd }) },
      { id: 'vscode', label: 'Open folder in VS Code', icon: 'vscode', group: here, run: () => void act({ type: 'openInVsCode', path: focused.cwd }) },
    );
    if (focused.agent) {
      const agent = focused.agent;
      const drawer = !!s.drawer[focused.id] && s.bays.some((b) => b.owner === focused.id);
      cmds.push(
        { id: 'drawer', label: drawer ? 'Hide the terminal' : agent.worktree?.pending ? 'Create copy and open terminal' : 'Show session terminal', icon: 'terminal', group: here, keys: ['Ctrl', 'J'], run: () => setTimeout(() => void toggleDrawer(focused.id)) },
        { id: 'cd', label: agent.deferred ? 'Start this session in a folder…' : 'Change folder…', icon: 'arrow-swap', group: here, run: () => void changeFolder(focused.id) },
        ...(agent.status.busy ? [{ id: 'stop', label: 'Stop the agent', icon: 'debug-stop', group: here, keys: ['Esc'], run: () => void act({ type: 'abort', bay: focused.id }) }] : []),
        ...(!web ? [{ id: 'approve-all', label: agent.autoApprove ? 'Ask before running tools' : 'Approve all tool calls', icon: 'shield', group: here, run: () => void setAutoApprove(focused.id, !agent.autoApprove) }] : []),
        ...(['interactive', 'plan', 'autopilot'] as const)
          .filter((m) => m !== agent.mode)
          .map((m) => ({ id: `mode-${m}`, label: `Mode: ${{ interactive: 'Ask', plan: 'Plan', autopilot: 'Autopilot' }[m]}`, icon: { interactive: 'comment', plan: 'checklist', autopilot: 'rocket' }[m], group: here, keys: ['Shift', 'Tab'], run: () => void setMode(focused.id, m) })),
        { id: 'rename', label: 'Rename…', icon: 'edit', group: here, run: () => setTimeout(() => window.dispatchEvent(new CustomEvent('gs-rename', { detail: focused.id }))) },
        ...(!agent.status.busy ? [{ id: 'compare', label: 'Send to several models…', icon: 'versions', group: here, run: () => setTimeout(() => openOverlay({ kind: 'compare', bay: focused.id, text: useUi.getState().drafts[focused.id] ?? '' })) }] : []),
        { id: 'attach', label: web ? 'Upload files…' : 'Attach files…', icon: 'attach', group: here, run: () => {
          if (web) window.dispatchEvent(new CustomEvent('gs-upload', { detail: focused.id }));
          else void pickFiles().then((paths) => paths.length && act({ type: 'attach', bay: focused.id, paths }));
        } },
        { id: 'show-files', label: 'Show files', icon: 'files', group: here, run: () => setDock(focused.id, { open: true, tab: 'files' }) },
        ...(agent.usage?.length ? [{ id: 'usage', label: 'Show usage', icon: 'graph', group: here, run: () => setTimeout(() => openOverlay({ kind: 'usage', bay: focused.id })) }] : []),
        { id: 'show-changes', label: 'Show changes', icon: 'diff', group: here, run: () => setDock(focused.id, { open: true, tab: 'changes' }) },
        ...(lastAnswer(s.transcripts[focused.id]) ? [{ id: 'copy-answer', label: 'Copy the last answer', icon: 'copy', group: here, run: () => void copyText(lastAnswer(useUi.getState().transcripts[focused.id]) ?? '') }] : []),
        ...(agent.sessionId && !agent.deferred ? [{ id: 'fork', label: 'Fork this conversation', icon: 'repo-forked', group: here, run: () => void act({ type: 'fork', bay: focused.id }) }] : []),
        ...(s.transcripts[focused.id]?.length
          ? [
              { id: 'find', label: 'Find in conversation', icon: 'search', group: here, keys: ['Ctrl', 'F'], run: () => setTimeout(() => window.dispatchEvent(new CustomEvent('gs-chat-find', { detail: focused.id }))) },
              { id: 'message-up', label: 'Go to your previous message', icon: 'arrow-up', group: here, keys: ['Alt', '↑'], run: () => setTimeout(() => goThroughMessages(focused.id, -1)) },
              { id: 'message-down', label: 'Go to your next message', icon: 'arrow-down', group: here, keys: ['Alt', '↓'], run: () => setTimeout(() => goThroughMessages(focused.id, 1)) },
            ]
          : []),
        { id: 'learn', label: 'Learn from this conversation now', icon: 'lightbulb-sparkle', group: here, run: () => void act({ type: 'learnNow', bay: focused.id }) },
        { id: 'clear', label: 'Clear transcript', icon: 'clear-all', group: here, run: () => void act({ type: 'clearTranscript', bay: focused.id }) },
        ...(agent.sessionId && !agent.deferred ? [{ id: 'fork-worktree', label: 'Fork into a separate copy (Git worktree)', icon: 'git-branch', group: here, run: () => void act({ type: 'fork', bay: focused.id, worktree: true }) }] : []),
        ...(agent.worktree && !agent.worktree.pending
          ? [{ id: 'worktree', label: `Review changes, merge or open a pull request for ${agent.worktree.branch}…`, icon: 'git-merge', group: here, run: () => setTimeout(() => openOverlay({ kind: 'worktree', bay: focused.id })) }]
          : []),
      );
      const models = s.app?.models ?? [];
      const current = models.find((m) => m.id === (agent.model ?? s.settings?.default_model));
      for (const e of current?.efforts.length ? ['auto', ...current.efforts] : []) {
        const name = e === 'auto' ? 'Auto' : effortLabel(e);
        cmds.push({ id: `effort-${e}`, label: `Thinking: ${name}${(agent.effort ?? 'auto') === e ? ' (current)' : ''}`, icon: 'lightbulb', group: 'Model', run: () => void act({ type: 'setModel', bay: focused.id, model: current!.id, effort: e }) });
      }
      for (const t of current?.contexts.length ? ['auto', ...current.contexts.map((c) => c.tier)] : []) {
        const size = current!.contexts.find((c) => c.tier === t);
        cmds.push({ id: `context-${t}`, label: `Context window: ${size ? contextLabel(size) : 'Auto'}${(agent.contextTier ?? 'auto') === t ? ' (current)' : ''}`, icon: 'layers', group: 'Model', run: () => void act({ type: 'setModel', bay: focused.id, model: current!.id, context: t }) });
      }
      for (const m of models) {
        if (m.id === current?.id) continue;
        cmds.push({ id: `model-${m.id}`, label: `Switch to ${m.name || m.id}`, icon: 'sparkle', group: 'Model', run: () => void act({ type: 'setModel', bay: focused.id, model: m.id }) });
      }
    }
  }
  for (const b of top) {
    cmds.push({ id: `tab-${b.id}`, label: b.title, icon: b.kind === 'shell' ? 'terminal' : 'comment-discussion', dot: b.kind === 'agent' ? statusClass(b) : undefined, detail: b.folder, group: 'Tabs', run: () => goTo(b.id) });
  }
  for (const dir of (s.settings?.recent_dirs ?? []).slice(0, 8)) {
    cmds.push({ id: `dir-${dir}`, label: `Open agent in ${shortPath(dir, s.app?.home)}`, icon: 'folder', group: 'Recent folders', run: () => void act<number>({ type: 'newAgent', dir }).then((b) => typeof b === 'number' && goTo(b)) });
  }
  for (const ses of s.sessions.items.slice(0, 60)) {
    cmds.push({ id: `ses-${ses.id}`, label: `Resume: ${ses.title}`, icon: 'history', group: 'Sessions', run: () => void openSession(ses.id) });
  }
  return cmds;
}

export function captureIdea() {
  void setSide('missions');
  useUi.setState((s) => ({ captureTick: s.captureTick + 1 }));
}

/** Ctrl+Shift+B: the sidebar's list, or a rail of icons. In a narrow window, open it over the sessions. */
export function toggleSidebar() {
  const s = useUi.getState();
  if (window.matchMedia?.(NARROW_WINDOW).matches) useUi.setState({ sidebarPeek: !s.sidebarPeek });
  else void changeSettings({ sidebar_collapsed: !s.settings?.sidebar_collapsed });
}

export function zoomBy(delta: number) {
  const z = useUi.getState().settings?.zoom ?? 1;
  const next = Math.round(Math.min(1.6, Math.max(0.7, z + delta)) * 10) / 10;
  void changeSettings({ zoom: next });
}

// ------------------------------------------------------------------ shortcuts

const SHEET: [string, [string[], string][]][] = [
  [
    'General',
    [
      [['Ctrl', 'K'], 'Search: ! next up, > commands, @ sessions, # files'],
      [['Ctrl', 'Shift', 'P'], 'Commands'],
      [['Ctrl', '/'], 'Keyboard shortcuts'],
      [['Ctrl', 'Shift', 'B'], 'Show or hide the sidebar'],
      [['Ctrl', 'Shift', 'O'], 'All agents'],
      [['Ctrl', 'Shift', 'H'], 'Find a session'],
      [['Ctrl', 'Shift', 'M'], 'Memory'],
      [['Ctrl', 'Shift', 'I'], 'Capture an idea'],
      [['Ctrl', 'Shift', 'S'], 'Save a note'],
      [['Ctrl', ','], 'Settings'],
      [['Esc'], 'Back from a page to the session'],
      [['Ctrl', '=', '/', '-'], 'Zoom in / out'],
    ],
  ],
  [
    'Sessions',
    [
      [['Ctrl', 'Shift', 'N'], 'New session'],
      [['Ctrl', 'Shift', 'T'], 'New terminal in this folder'],
      [['Ctrl', 'J'], 'This session’s terminal'],
      [['Ctrl', 'Shift', 'W'], 'Close the session'],
      [['Ctrl', 'Tab'], 'Next session'],
      [['Ctrl', 'Alt', '1–9'], 'Go to a session'],
      [['Ctrl', 'Click'], 'Open to the side (in the sidebar)'],
      [['Ctrl', 'Shift', '↵'], 'Maximize a pane side by side'],
      [['Ctrl', 'Shift', 'L'], 'Arrange side by side'],
    ],
  ],
  [
    'Approvals and questions',
    [
      [['Ctrl', 'Shift', 'A'], 'Go to what needs you'],
      [['Y'], 'Allow'],
      [['A'], 'Allow for the session'],
      [['N'], 'Deny, or say why'],
      [['1–9'], 'Pick an answer'],
      [['Esc'], 'Back to your message'],
    ],
  ],
  [
    'Message box',
    [
      [['↵'], 'Send'],
      [['Shift', '↵'], 'New line'],
      [['Esc'], 'Stop the agent'],
      [['↑'], 'Previous message'],
      [['/'], 'Commands'],
      [['Shift', 'Tab'], 'Next mode (Ask, Plan, Autopilot)'],
      [['Ctrl', 'F'], 'Find in the conversation'],
      [['Alt', '↑', '/', '↓'], 'Go through your messages'],
    ],
  ],
  [
    'Missions',
    [
      [['↵'], 'Read a mission'],
      [['Alt', '↑', '/', '↓'], 'Previous / next one'],
      [['F2'], 'Edit it'],
      [['Del'], 'Delete it'],
      [['Ctrl', 'F'], 'Search them'],
    ],
  ],
  [
    'Terminal',
    [
      [['Ctrl', 'C'], 'Copy selection (or interrupt)'],
      [['Ctrl', 'V'], 'Paste'],
      [['Ctrl', 'F'], 'Find'],
      [['Ctrl', '↑', '/', '↓'], 'Previous / next command'],
      [['Ctrl', 'Click'], 'Open a link, or a file in VS Code'],
      [['Ctrl', '=', '/', '-'], 'Font size'],
    ],
  ],
];

function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Modal onClose={onClose} width={720} labelledBy="shortcuts-title">
      <div className="modal-body row" style={{ paddingBottom: 10 }}>
        <h3 id="shortcuts-title" className="grow" style={{ margin: 0 }}>
          Keyboard shortcuts
        </h3>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="shortcuts">
        {SHEET.map(([group, rows]) => (
          <div key={group} className="col" style={{ gap: 0 }}>
            <div className="section-label" style={{ padding: '10px 0 4px' }}>
              {group}
            </div>
            {rows.map(([keys, what]) => (
              <div key={what} className="shortcut-row">
                <span>{what}</span>
                <Kbd keys={keys} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** The window is being closed, which would stop something. Above any other dialog, which stays as it is. */
export function ClosingDialog() {
  const stops = useUi((s) => s.closing);
  // Only once it's asked does the window wait for the answer: a page that can't show this mustn't hold it open.
  useEffect(() => {
    if (stops) void native?.invoke('close_heard');
  }, [stops]);
  if (!stops) return null;
  const o = {
    kind: 'confirm' as const,
    title: 'Close Graysense?',
    body: stopsText(stops),
    confirm: 'Close',
    danger: stops.commands > 0,
    onConfirm: () => void native?.invoke('close_now'),
  };
  return <Confirm o={o} onClose={() => useUi.setState({ closing: null })} />;
}

function Confirm({ o, onClose }: { o: Extract<Overlay, { kind: 'confirm' }>; onClose: () => void }) {
  return (
    <Modal onClose={onClose} width={420} labelledBy="confirm-title">
      <div className="modal-body">
        <h3 id="confirm-title">{o.title}</h3>
        <p>{o.body}</p>
      </div>
      <div className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        {o.other && (
          <button
            type="button"
            className={`btn ${o.other.danger ? 'danger' : ''}`}
            onClick={() => {
              onClose();
              o.other!.run();
            }}
          >
            {o.other.label}
          </button>
        )}
        <button
          type="button"
          autoFocus
          className={`btn ${o.danger ? 'danger' : 'primary'}`}
          onClick={() => {
            onClose();
            o.onConfirm();
          }}
        >
          {o.confirm}
        </button>
      </div>
    </Modal>
  );
}
