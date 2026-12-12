import { Suspense, useEffect, useRef, useState } from 'react';
import { act, captureNote, closeBay, learnsIn, maximizeBay, setAutoApprove, setProjectLearning, setSide } from '../../lib/api';
import { openOverlay, setDock, useUi } from '../../lib/store';
import type { BayDto, ItemDto } from '../../lib/types';
import { agentFolderItems } from '../folders';
import { statusClass } from '../Strip';
import { Icon, type MenuItem, showMenu } from '../ui';
import { InBay } from './bay';
import { Composer } from './Composer';
import { Dock } from '../lazy';
import { Hero } from './Hero';
import { PromptDock } from './Prompts';
import { RewindDialog } from './RewindDialog';
import { Transcript } from './Transcript';

const EMPTY: ItemDto[] = [];

function BayHead({ bay }: { bay: BayDto }) {
  const agent = bay.agent!;
  const [renaming, setRenaming] = useState<string | null>(null);
  const dockOpen = useUi((s) => s.dock[bay.id]?.open ?? false);
  const hasItems = useUi((s) => (s.transcripts[bay.id]?.length ?? 0) > 0);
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

  const moreMenu = (anchor: Element) => {
    const items: MenuItem[] = [
      { label: 'Rename', icon: 'edit', onSelect: () => setRenaming(bay.title) },
      { label: 'Save a note about this session', icon: 'bookmark', hint: 'Ctrl+Shift+S', onSelect: () => captureNote({ session: agent.sessionId, title: bay.title }) },
      { label: 'Learn from this conversation now', icon: 'lightbulb-sparkle', disabled: agent.incognito || notLearning, onSelect: () => void act({ type: 'learnNow', bay: bay.id }) },
      { label: 'Fork into a new session', icon: 'repo-forked', disabled: cantFork, onSelect: () => void act({ type: 'fork', bay: bay.id }) },
      { label: 'Fork into a worktree', icon: 'git-branch', tip: 'The copy works in a worktree of its own, so the two sessions don’t change the same files', disabled: cantFork, onSelect: () => void act({ type: 'fork', bay: bay.id, worktree: true }) },
      ...(worktree ? [{ label: 'Merge or open a pull request…', icon: 'git-merge', onSelect: () => openOverlay({ kind: 'worktree', bay: bay.id }) }] : []),
      { label: agent.autoApprove ? 'Ask before running tools' : 'Approve all tool calls', icon: 'shield', onSelect: () => void setAutoApprove(bay.id, !agent.autoApprove) },
      { label: 'Usage…', icon: 'graph', disabled: !agent.usage?.length, onSelect: () => openOverlay({ kind: 'usage', bay: bay.id }) },
      { label: 'Clear transcript', icon: 'clear-all', onSelect: () => void act({ type: 'clearTranscript', bay: bay.id }) },
      { sep: true },
      { label: 'Maximize', icon: 'screen-full', hint: 'Ctrl+Shift+Enter', onSelect: () => void maximizeBay(bay.id) },
      { label: 'Close', icon: 'close', hint: 'Ctrl+Shift+W', onSelect: () => void closeBay(bay.id) },
    ];
    showMenu(anchor, items, { alignRight: true });
  };

  return (
    <div className="bay-head">
      <span className={`dot ${statusClass(bay)}`} data-tip={agent.status.detail ? `${agent.status.label}: ${agent.status.detail}` : agent.status.label} />
      {renaming != null ? (
        <input
          className="input bay-title-input"
          autoFocus
          value={renaming}
          onChange={(e) => setRenaming(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save();
            if (e.key === 'Escape') setRenaming(null);
          }}
        />
      ) : (
        <span className="bay-title" data-tip="Double-click to rename" onDoubleClick={() => setRenaming(bay.title)}>
          {bay.title}
        </span>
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
      {!agent.deferred && (
        <button type="button" className="bay-crumb" data-tip={bay.cwd} onClick={(e) => folderMenu(e.currentTarget)}>
          <Icon name="folder" /> <span className="ellipsis">{bay.folder}</span>
        </button>
      )}
      {worktree && (
        <button
          type="button"
          className="bay-crumb worktree-chip"
          data-tip={worktree.busy ?? `Works in a worktree of its own, on the branch ${worktree.branch}${worktree.base ? ` (from ${worktree.base})` : ''}. Click to review it, merge it or open a pull request.`}
          onClick={() => openOverlay({ kind: 'worktree', bay: bay.id })}
        >
          {worktree.busy ? <span className="spinner sm" /> : <Icon name="git-branch" />} <span className="ellipsis">{worktree.branch}</span>
        </button>
      )}
      {mission && (
        <button type="button" className="bay-crumb" data-tip={`Working on mission: ${mission.title}`} onClick={() => void setSide('missions')}>
          <Icon name="rocket" /> <span className="ellipsis">{mission.title}</span>
        </button>
      )}
      <div className="bay-head-actions">
        {hasItems && (
          <button type="button" className="icon-btn sm" data-tip="Find in conversation" data-keys="Ctrl+F" aria-label="Find in conversation" onClick={() => window.dispatchEvent(new CustomEvent('gs-chat-find', { detail: bay.id }))}>
            <Icon name="search" />
          </button>
        )}
        <button type="button" className={`icon-btn sm ${dockOpen ? 'active' : ''}`} data-tip={dockOpen ? 'Hide side panel' : 'Files, changes and canvases'} onClick={() => setDock(bay.id, { open: !dockOpen })}>
          <Icon name="layout-sidebar-right" />
          {extras > 0 && !dockOpen && <span className="count" style={{ position: 'absolute', transform: 'translate(9px, -8px)', minWidth: 14, height: 14, fontSize: 9 }}>{extras}</span>}
        </button>
        <button type="button" className="icon-btn sm" data-tip="More" onClick={(e) => moreMenu(e.currentTarget)}>
          <Icon name="ellipsis" />
        </button>
      </div>
    </div>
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

export function AgentBay({ bay, visible }: { bay: BayDto; visible: boolean }) {
  const items = useUi((s) => s.transcripts[bay.id]) ?? EMPTY;
  const dockOpen = useUi((s) => s.dock[bay.id]?.open ?? false);
  const agent = bay.agent!;
  const extras = agent.canvases.length + agent.apps.length;
  const seen = useRef(extras);

  // A canvas or app the agent opens shows itself.
  useEffect(() => {
    if (extras > seen.current) {
      const last = agent.apps.length && extras - agent.canvases.length > (seen.current - agent.canvases.length) ? `app:${agent.apps[agent.apps.length - 1].view}` : agent.canvases.length ? `canvas:${agent.canvases[agent.canvases.length - 1].instanceId}` : 'files';
      setDock(bay.id, { open: true, tab: last });
    }
    seen.current = extras;
  }, [extras, agent.apps, agent.canvases, bay.id]);

  const empty = items.length === 0 && !agent.status.busy;
  return (
    <InBay.Provider value={bay.id}>
      <BayHead bay={bay} />
      {agent.compare != null && <CompareBar bay={bay} />}
      <div className="agent">
        {empty ? (
          <Hero bay={bay} />
        ) : (
          <div className="chat">
            <Transcript bay={bay} items={items} visible={visible} />
            <PromptDock bay={bay.id} items={items} cwd={bay.cwd || null} />
            <Composer bay={bay} />
          </div>
        )}
        {dockOpen && (
          <Suspense fallback={null}>
            <Dock bay={bay} />
          </Suspense>
        )}
      </div>
      {agent.rewind && <RewindDialog key={`${agent.rewind.index}:${agent.rewind.then}:${agent.rewind.model ?? ''}`} bay={bay} rewind={agent.rewind} />}
    </InBay.Provider>
  );
}
