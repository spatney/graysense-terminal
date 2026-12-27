import { type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { act, captureNote, closeBay, closePane, learnsIn, maximizeBay, revealMission, runInTerminal, setAutoApprove, setProjectLearning, toggleDrawer, worktreeReview } from '../../lib/api';
import { statusClass } from '../../lib/bays';
import { inFolder, plural } from '../../lib/format';
import { dockOf, openOverlay, openSubagent, setDock, toast, useUi } from '../../lib/store';
import type { BayDto, ItemDto, SubagentDto } from '../../lib/types';
import { agentFolderItems } from '../folders';
import { RunCommand } from '../Markdown';
import { besideItem, type PaneMode, paneItems } from '../panes';
import { Icon, type MenuItem, showMenu } from '../ui';
import { InBay } from './bay';
import { Composer } from './Composer';
import type { FilePosition } from './Dock';
import { CopySetupNotice, Dock } from '../lazy';
import { Hero } from './Hero';
import { PromptDock } from './Prompts';
import { RewindDialog } from './RewindDialog';
import { Transcript } from './Transcript';

const EMPTY: ItemDto[] = [];

/** Count the actual changes (including terminal edits), not just the agent's file history. */
function CopyChip({ bay }: { bay: BayDto }) {
  const a = bay.agent!;
  const w = a.worktree!;
  const [count, setCount] = useState<number | null>(null);
  const [error, setError] = useState('');
  const busy = w.pending || !!w.busy || a.status.busy;
  useEffect(() => {
    if (busy) return;
    let timer = 0;
    let request = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      const n = ++request;
      timer = window.setTimeout(() => {
        void worktreeReview(w.path, false).then(
          (review) => {
            if (request !== n) return;
            setCount(review.files.length);
            setError('');
          },
          (e) => {
            if (request === n) setError(String(e));
          },
        );
      }, 500);
    };
    const command = (e: Event) => {
      if (inFolder((e as CustomEvent<string>).detail, w.path)) refresh();
    };
    refresh();
    window.addEventListener('gs-terminal-command', command);
    window.addEventListener('gs-file-saved', command);
    window.addEventListener('focus', refresh);
    return () => {
      request++;
      window.clearTimeout(timer);
      window.removeEventListener('gs-terminal-command', command);
      window.removeEventListener('gs-file-saved', command);
      window.removeEventListener('focus', refresh);
    };
  }, [w.path, busy, a.turns]);
  const summary = !busy && !error && count != null ? ` · ${plural(count, 'file')} changed` : '';
  return (
    <button
      type="button"
      className="bay-crumb worktree-chip"
      data-tip={w.busy ?? (error || `${w.branch}${w.base ? ` → ${w.base}` : ''}\n${w.path}\nReview changes, merge or open a pull request`)}
      aria-label={`Separate copy${summary} · Review changes`}
      onClick={() => openOverlay({ kind: 'worktree', bay: bay.id })}
    >
      {w.busy ? <span className="spinner sm" /> : <Icon name={error ? 'warning' : 'git-branch'} />}
      <span className="ellipsis">Separate copy{summary}</span>
      <span className="copy-review-link">Review</span>
    </button>
  );
}

const onSubagents = (tab: string | undefined) => tab === 'agents' || !!tab?.startsWith('agent:');

/** To the subagents the session started, once it has. */
function SubagentsButton({ bay }: { bay: number }) {
  const list = useUi((s) => s.subagents[bay]);
  const open = useUi((s) => !!s.dock[bay]?.open && onSubagents(s.dock[bay].tab));
  if (!list?.length) return null;
  const working = list.filter((x) => x.state === 'running').length;
  const asking = list.some((x) => x.asking);
  const what = asking ? 'A subagent needs your approval' : working ? `${plural(working, 'subagent')} working` : plural(list.length, 'subagent');
  const show = (x: SubagentDto[]) => (x.length === 1 ? openSubagent(bay, x[0].id) : setDock(bay, { open: true, tab: 'agents' }));
  return (
    <button type="button" className={`icon-btn sm sub-btn${open ? ' on' : ''}${asking ? ' asking' : working ? ' working' : ''}`} data-tip={open ? 'Hide subagents' : what}
      aria-label={`Subagents: ${what}`} aria-pressed={open} onClick={() => (open ? setDock(bay, { open: false }) : show(list))}>
      <Icon name="hubot" />
      <span className="sess-tool-label">Subagents</span>
      <span className="count sess-count">{working || list.length}</span>
    </button>
  );
}

/** The session's header: its name (a menu), where it works, and its tools. */
function SessionHead({ bay, pane }: { bay: BayDto; pane: PaneMode }) {
  const agent = bay.agent!;
  const [renaming, setRenaming] = useState<string | null>(null);
  // Files, changes and canvases: the panel's subagents have a button of their own.
  const dockOpen = useUi((s) => !!s.dock[bay.id]?.open && !onSubagents(s.dock[bay.id].tab));
  const hasItems = useUi((s) => (s.transcripts[bay.id]?.length ?? 0) > 0);
  const drawerOpen = useUi((s) => !!s.drawer[bay.id] && s.bays.some((b) => b.owner === bay.id));
  const pinned = useUi((s) => (agent.sessionId ? (s.sessions.items.find((x) => x.id === agent.sessionId)?.pinned ?? false) : false));
  const missions = useUi((s) => s.missions);
  const notLearning = useUi((s) => !agent.incognito && (s.settings?.['memory.enabled'] ?? true) && !learnsIn(s.settings, agent.projectKey));
  const mission = agent.mission != null ? missions.find((m) => m.id === agent.mission) : null;
  const extras = agent.canvases.length + agent.apps.length;
  const worktree = agent.worktree && !agent.worktree.pending ? agent.worktree : null;
  const cantFork = !agent.sessionId || agent.deferred || agent.status.busy;

  // Rename… from the command bar.
  useEffect(() => {
    const rename = (e: Event) => (e as CustomEvent).detail === bay.id && setRenaming(bay.title);
    window.addEventListener('gs-rename', rename);
    return () => window.removeEventListener('gs-rename', rename);
  }, [bay.id, bay.title]);

  const save = () => {
    if (renaming != null && renaming.trim() !== bay.title) void act({ type: 'rename', bay: bay.id, name: renaming });
    setRenaming(null);
  };

  const folderMenu = (anchor: Element) => showMenu(anchor, agentFolderItems(bay));

  const menu = (anchor: Element, alignRight: boolean) => {
    const sid = agent.sessionId;
    const items: MenuItem[] = [
      { label: 'Rename', icon: 'edit', onSelect: () => setRenaming(bay.title) },
      { label: 'Remote access…', icon: 'remote', disabled: agent.incognito, onSelect: () => openOverlay({ kind: 'remote', bay: bay.id }) },
      ...(sid && !agent.deferred ? [{ label: pinned ? 'Unpin' : 'Pin', icon: pinned ? 'pinned' : 'pin', onSelect: () => void act({ type: 'pinSession', id: sid, pinned: !pinned }) }] : []),
      ...besideItem(bay),
      { sep: true },
      { label: 'Save a note about this session', icon: 'bookmark', hint: 'Ctrl+Shift+S', onSelect: () => captureNote({ session: agent.sessionId, title: bay.title }) },
      { label: 'Learn from this conversation now', icon: 'lightbulb-sparkle', disabled: agent.incognito || notLearning, onSelect: () => void act({ type: 'learnNow', bay: bay.id }) },
      { label: 'Fork into a new session', icon: 'repo-forked', disabled: cantFork, onSelect: () => void act({ type: 'fork', bay: bay.id }) },
      { label: 'Fork into a separate copy', icon: 'git-branch', tip: 'Continue in a new Git worktree with the current uncommitted changes', disabled: cantFork, onSelect: () => void act({ type: 'fork', bay: bay.id, worktree: true }) },
      ...(worktree ? [{ label: 'Review changes in this copy…', icon: 'git-merge', onSelect: () => openOverlay({ kind: 'worktree', bay: bay.id }) }] : []),
      ...(worktree ? [{ label: 'Set up environment…', icon: 'tools', onSelect: () => openOverlay({ kind: 'worktreeSetup', bay: bay.id }) }] : []),
      { label: agent.autoApprove ? 'Ask before running tools' : 'Approve all tool calls', icon: 'shield', onSelect: () => void setAutoApprove(bay.id, !agent.autoApprove) },
      { label: 'Usage…', icon: 'graph', disabled: !agent.usage?.length, onSelect: () => openOverlay({ kind: 'usage', bay: bay.id }) },
      { label: 'Clear transcript', icon: 'clear-all', onSelect: () => void act({ type: 'clearTranscript', bay: bay.id }) },
      { sep: true },
      ...paneItems(bay, pane),
      { label: 'Close', icon: 'close', hint: 'Ctrl+Shift+W', onSelect: () => void closeBay(bay.id) },
    ];
    showMenu(anchor, items, { alignRight });
  };

  const status = agent.status.detail ? `${agent.status.label}: ${agent.status.detail}` : agent.status.label;
  return (
    <header className="sess-head">
      {renaming != null ? (
        <input
          className="input sess-title-input"
          autoFocus
          value={renaming}
          aria-label="Session name"
          onChange={(e) => setRenaming(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
            if (e.key === 'Escape') setRenaming(null);
          }}
        />
      ) : (
        <button type="button" className="sess-title" data-tip={status} aria-label={`${bay.title}: session menu`} aria-haspopup="menu" onClick={(e) => menu(e.currentTarget, false)}>
          <span className={`dot ${statusClass(bay)}`} />
          <span className="ellipsis">{bay.title}</span>
          <Icon name="chevron-down" />
        </button>
      )}
      {agent.incognito && (
        <span className="badge" data-tip="Doesn't use or add to memory">
          Incognito
        </span>
      )}
      {notLearning && !agent.deferred && (
        <button
          type="button"
          className="badge"
          data-tip={`Graysense doesn't learn from ${agent.project || 'this project'}. Agents here still get your memories. Click to learn here again.`}
          onClick={() => void setProjectLearning(agent.projectKey, true, agent.project || undefined)}
        >
          Not learning
        </button>
      )}
      {!agent.deferred && !agent.worktree?.pending && (
        <button type="button" className="bay-crumb" data-tip={bay.cwd} onClick={(e) => folderMenu(e.currentTarget)}>
          <Icon name="folder" /> <span className="ellipsis">{bay.folder}</span>
        </button>
      )}
      {worktree && <CopyChip key={worktree.path} bay={bay} />}
      {agent.worktree?.pending && (
        <span className="badge" role="status">
          {agent.worktree.busy ? <span className="spinner sm" /> : <Icon name="git-branch" />} {agent.worktree.busy ?? 'Separate copy on first message'}
        </span>
      )}
      {mission && mission.status !== 'review' && (
        <button type="button" className="bay-crumb" data-tip={`Show mission: ${mission.title}`} onClick={() => revealMission(mission.id)}>
          <Icon name="rocket" /> <span className="ellipsis">{mission.title}</span>
        </button>
      )}
      <div className="sess-actions">
        <SubagentsButton bay={bay.id} />
        {hasItems && (
          <button type="button" className="icon-btn sm" data-tip="Find in conversation" data-keys="Ctrl+F" aria-label="Find in conversation" onClick={() => window.dispatchEvent(new CustomEvent('gs-chat-find', { detail: bay.id }))}>
            <Icon name="search" />
          </button>
        )}
        <button type="button" className={`icon-btn sm${drawerOpen ? ' on' : ''}`} data-tip={drawerOpen ? 'Hide the terminal' : agent.worktree?.pending ? 'Create copy and open terminal' : 'Show session terminal'} data-keys="Ctrl+J" aria-label="Terminal" aria-pressed={drawerOpen} onClick={() => void toggleDrawer(bay.id)}>
          <Icon name="terminal" />
          <span className="sess-tool-label">Terminal</span>
        </button>
        <button type="button" className={`icon-btn sm${dockOpen ? ' on' : ''}`} data-tip={dockOpen ? 'Hide side panel' : 'Files, changes and canvases'} aria-label="Files, changes and canvases" aria-pressed={dockOpen} onClick={() => {
          const tab = useUi.getState().dock[bay.id]?.tab;
          setDock(bay.id, { open: !dockOpen, ...(onSubagents(tab) ? { tab: 'files' } : {}) });
        }}>
          <Icon name={dockOpen ? 'layout-sidebar-right-off' : 'files'} />
          <span className="sess-tool-label">Files</span>
          {extras > 0 && !dockOpen && <span className="count sess-count">{extras}</span>}
        </button>
        <button type="button" className="icon-btn sm" data-tip="More" aria-label="More" aria-haspopup="menu" onClick={(e) => menu(e.currentTarget, true)}>
          <Icon name="ellipsis" />
        </button>
        {pane === 'split' && (
          <button type="button" className="icon-btn sm" data-tip="Close this pane (the session stays open)" aria-label="Close this pane" onClick={() => void closePane(bay.id)}>
            <Icon name="close" />
          </button>
        )}
        {pane === 'zoomed' && (
          <button type="button" className="icon-btn sm" data-tip="Show side by side" data-keys="Ctrl+Shift+Enter" aria-label="Show side by side" onClick={() => void maximizeBay(bay.id)}>
            <Icon name="screen-normal" />
          </button>
        )}
      </div>
    </header>
  );
}

/** Keep a review next to the work, including when the session has been reopened. */
function MissionReview({ bay }: { bay: BayDto }) {
  const missions = useUi((s) => s.missions);
  const agent = bay.agent!;
  if (agent.status.busy || agent.status.attention) return null;
  const ready = missions.filter((m) => m.status === 'review' && (m.bay === bay.id || (m.bay == null && m.sessionId && m.sessionId === agent.sessionId)));
  if (!ready.length) return null;
  const finish = async (id: number) => {
    if (await act({ type: 'missionStatus', id, status: 'done' }) !== undefined) {
      toast('ok', 'Mission marked done', ['Undo', { type: 'missionStatus', id, status: 'review' }]);
    }
  };
  return (
    <section className="mission-review" aria-label="Missions ready for review">
      {ready.map((m) => (
        <div key={m.id} className="mission-review-row">
          <button type="button" className="bay-crumb" data-tip={`Show on the board: ${m.title}`} onClick={() => revealMission(m.id)}>
            <Icon name="rocket" /> <b>Ready for review</b> <span className="ellipsis">{m.title}</span>
          </button>
          {agent.changedFiles.length > 0 && (
            <button type="button" className="btn sm ghost" onClick={() => setDock(bay.id, { open: true, tab: 'changes' })}>
              View changes
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => void finish(m.id)}>
            <Icon name="check" /> Mark done
          </button>
        </div>
      ))}
    </section>
  );
}

/** A copy in a comparison: its model, and keeping it (the others close) or ending the comparison. */
function CompareBar({ bay }: { bay: BayDto }) {
  const agent = bay.agent!;
  const group = agent.compare;
  const copies = useUi((s) => (group == null ? 0 : s.bays.filter((b) => b.agent?.compare === group).length));
  const model = useUi((s) => s.app?.models.find((m) => m.id === agent.model));
  if (copies < 2) return null;
  return (
    <div className="compare-bar">
      <Icon name="versions" />
      <span className="compare-name ellipsis">{model?.name ?? agent.model ?? 'Default model'}</span>
      {model?.multiplier != null && <span className="faint">{Number(model.multiplier.toFixed(2))}×</span>}
      <span className="grow" />
      <button type="button" className="btn sm primary" data-tip="Keep this session; the other copies close" onClick={() => void act({ type: 'compareKeep', bay: bay.id })}>
        Keep this one
      </button>
      <button type="button" className="icon-btn sm" aria-label="Stop comparing" data-tip="Stop comparing (every copy stays open)" onClick={() => void act({ type: 'compareEnd', bay: bay.id })}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** What's shown in a session: which one that is, and how commands in it run. */
function InSession({ bay, children }: { bay: number; children: ReactNode }) {
  const run = useCallback((command: string, lang?: string) => runInTerminal(bay, command, lang), [bay]);
  return (
    <InBay.Provider value={bay}>
      <RunCommand.Provider value={run}>{children}</RunCommand.Provider>
    </InBay.Provider>
  );
}

export function AgentBay({ bay, visible, pane = 'single' }: { bay: BayDto; visible: boolean; pane?: PaneMode }) {
  const items = useUi((s) => s.transcripts[bay.id]) ?? EMPTY;
  const sending = useUi((s) => s.sending[bay.id]);
  const dockOpen = useUi((s) => s.dock[bay.id]?.open ?? false);
  const agent = bay.agent!;
  const { canvases, apps } = agent;
  const seen = useRef<Set<string> | null>(null);
  const files = useRef<FilePosition | null>(null);

  // Only an interactive view takes the stage. A report stays available without interrupting chat or the current tab.
  useEffect(() => {
    const tabs = [...canvases.filter((c) => c.canvasId === 'checklist').map((c) => `canvas:${c.instanceId}`), ...apps.map((a) => `app:${a.view}`)];
    const before = seen.current;
    const added = before && tabs.findLast((id) => !before.has(id));
    seen.current = new Set(tabs);
    if (added) setDock(bay.id, { open: true, tab: added });
  }, [canvases, apps, bay.id]);

  // Starting a blank session counts as busy, but it isn't a turn. Keep the same input when it becomes ready.
  const startingBlank = agent.status.kind === 'booting' && !agent.resumable && !agent.turns && !agent.sentHistory.length;
  const empty = items.length === 0 && !sending && !agent.handoff && (!agent.status.busy || startingBlank);
  return (
    <InSession bay={bay.id}>
      <SessionHead bay={bay} pane={pane} />
      {agent.worktree && !agent.worktree.pending && !agent.worktree.busy && (
        <Suspense fallback={null}>
          <CopySetupNotice key={agent.worktree.id || agent.worktree.path} bay={bay.id} w={agent.worktree} />
        </Suspense>
      )}
      <MissionReview bay={bay} />
      {agent.compare != null && <CompareBar bay={bay} />}
      <div className="agent">
        {empty ? (
          <Hero bay={bay} />
        ) : (
          <div className="chat">
            <Transcript bay={bay} items={items} visible={visible} sending={sending} />
            <PromptDock bay={bay.id} items={items} cwd={bay.cwd || null} />
            <Composer bay={bay} autoFocus={!!sending && visible} />
          </div>
        )}
        {dockOpen && (
          <Suspense fallback={<aside className="dock" style={{ width: dockOf(bay.id).width }} />}>
            <Dock bay={bay} files={files} />
          </Suspense>
        )}
      </div>
      {agent.rewind && <RewindDialog key={agent.rewind.requestId} bay={bay} rewind={agent.rewind} />}
    </InSession>
  );
}
