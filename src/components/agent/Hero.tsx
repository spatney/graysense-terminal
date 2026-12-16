import { changeFolder, showSettings, startInWorktree } from '../../lib/api';
import { baseName, shortPath } from '../../lib/format';
import { fillDraft, useUi } from '../../lib/store';
import type { BayDto } from '../../lib/types';
import { agentFolderItems, recentFolderItems } from '../folders';
import { NextUp } from '../NextUp';
import { Icon, showMenu } from '../ui';
import { Composer, START_HINT } from './Composer';
import { SetupCard } from './SetupCard';

const SUGGESTIONS: { icon: string; label: string; prompt: string }[] = [
  { icon: 'book', label: 'Explain a codebase', prompt: 'Walk me through how this project is organized and how the main pieces fit together.' },
  { icon: 'bug', label: 'Find and fix a bug', prompt: 'Help me find and fix a bug: ' },
  { icon: 'beaker', label: 'Write tests', prompt: 'Add focused tests for the most important behavior that is not covered yet.' },
  { icon: 'checklist', label: 'Plan a feature', prompt: 'Plan this feature with me before writing code: ' },
];

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Up late';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

/** An empty session, or the home screen when `bay` is null. */
export function Hero({ bay }: { bay: BayDto | null }) {
  const root = useUi((s) => s.app?.sessionsRoot);
  const home = useUi((s) => s.app?.home);
  const defaultDir = useUi((s) => s.app?.defaultDir);
  const folders = useUi((s) => s.settings?.session_folders ?? true);
  const dirs = useUi((s) => s.settings?.recent_dirs);
  const setup = useUi((s) => s.app?.setup ?? null);
  const agent = bay?.agent ?? null;
  const id = bay?.id ?? 0;
  const pendingWorktree = agent?.worktree?.pending ? agent.worktree : null;
  const automatic = agent ? agent.deferred : folders;
  const path = pendingWorktree?.repo ?? (automatic ? root : bay?.cwd ?? defaultDir);
  const folder = pendingWorktree ? `Worktree of ${baseName(pendingWorktree.repo)}` : automatic ? 'New session folder' : path ? baseName(path) : 'Choose folder';
  const location = path && shortPath(path, home);
  const tip = pendingWorktree
    ? `Your first message creates a worktree of ${location} on its own branch.`
    : automatic && location
      ? `Your first message creates a new folder in ${location}.`
      : location;
  const open = (dir?: string) => void changeFolder(bay?.id ?? null, dir);
  const showHome = !bay || (agent?.deferred && !pendingWorktree && !agent.incognito);
  const recent = showHome ? recentFolderItems(dirs ?? [], home, open) : [];
  const folderMenu = (anchor: Element) => {
    if (bay) return showMenu(anchor, agentFolderItems(bay));
    showMenu(anchor, [
      { label: 'Choose a folder…', icon: 'folder-opened', onSelect: () => open() },
      ...(recent.length ? [{ section: 'Recent folders' } as const, ...recent] : []),
      { sep: true },
      { label: 'Sessions folder settings', icon: 'settings-gear', onSelect: () => void showSettings('agents') },
    ]);
  };

  return (
    <div className="chat fresh">
      <div className="hero">
        <header className="hero-heading">
          <div className="hero-greeting">
            <Icon name={agent?.incognito ? 'eye-closed' : 'copilot'} />
            {agent?.incognito ? 'Incognito: this session won’t use or add to memory.' : greeting()}
          </div>
          <h1>What shall we build?</h1>
        </header>
        <Composer
          bay={bay}
          autoFocus
          placeholder={START_HINT}
          folder={
            <button type="button" className="bay-crumb" aria-label={`Working folder: ${folder}`} aria-description={tip} aria-haspopup="menu" data-tip={tip ?? folder} onClick={(e) => folderMenu(e.currentTarget)}>
              <Icon name={pendingWorktree ? 'git-branch' : automatic ? 'new-folder' : 'folder'} />
              <span className="ellipsis">{folder}</span>
              <Icon name="chevron-down" />
            </button>
          }
        />
        {agent?.overlap && (
          <div className="hero-overlap" role="status">
            <Icon name="warning" />
            <span className="grow">{agent.overlap.text}</span>
            {agent.overlap.worktree && (
              <button
                type="button"
                className="btn sm"
                data-tip="Close this session and open one that gets a worktree of the repository on a branch of its own when you send the first message, so the agents don't change each other's files"
                onClick={() => void startInWorktree(id)}
              >
                <Icon name="git-branch" /> Start in a worktree instead
              </button>
            )}
          </div>
        )}
        {showHome && !setup && <NextUp />}
        {setup ? (
          <SetupCard setup={setup} />
        ) : (
          <div className="hero-starts">
            <section>
              <h2>Suggested prompts</h2>
              {SUGGESTIONS.map((s) => (
                <button key={s.label} type="button" className="hero-link" onClick={() => fillDraft(id, s.prompt)}>
                  <Icon name={s.icon} />
                  <span className="ellipsis">{s.label}</span>
                  <Icon name="arrow-right" />
                </button>
              ))}
            </section>
            {recent.length > 0 && (
              <section>
                <h2>Recent folders</h2>
                {recent.slice(0, 3).map((item) => (
                  <button key={item.tip} type="button" className="hero-link" data-tip={item.tip} onClick={item.onSelect}>
                    <Icon name={item.icon} />
                    <span className="ellipsis">{item.label}</span>
                    <small className="ellipsis">{item.detail}</small>
                  </button>
                ))}
                <button type="button" className="hero-link" onClick={() => open()}>
                  <Icon name="folder-opened" /> Choose a folder…
                </button>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
