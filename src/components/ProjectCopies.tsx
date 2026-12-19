import { useEffect, useMemo, useState } from 'react';
import { act, cleanupWorktree, goTo, newAgent, pickFolder, worktreeDetails, worktreeList } from '../lib/api';
import { ago, baseName, bytes, inFolder, pathKey, plural, shortPath } from '../lib/format';
import { openOverlay, toast, useUi } from '../lib/store';
import type { BayId, CopyDetails, ManagedCopy } from '../lib/types';
import { Icon } from './ui';

type Detail = CopyDetails | { error: string };

function CopyRow({ copy, detail, refresh }: { copy: ManagedCopy; detail?: Detail; refresh: () => void }) {
  const { path, branch, id } = copy;
  const bay = useUi((s) => s.bays.find((b) => b.agent?.worktree && !b.agent.worktree.pending && pathKey(b.agent.worktree.path) === pathKey(path)));
  const used = useUi((s) => s.bays.some((b) => inFolder(b.cwd, path)));
  const sessions = useUi((s) => s.sessions.items);
  const last = useMemo(() => sessions.reduce((ts, item) => item.folder && inFolder(item.folder, path) ? Math.max(ts, item.modifiedTs) : ts, 0), [sessions, path]);
  const [removing, setRemoving] = useState(false);
  const agent = bay?.agent;
  const name = bay?.title || baseName(path);
  const d = detail && !('error' in detail) ? detail : null;
  const error = detail && 'error' in detail ? detail.error : null;
  const unused = !used && d?.unused && !d.partial;
  const modified = Math.max(last, d?.modified ?? 0);
  const stats = d ? [`${bytes(d.bytes)}${d.partial ? '+' : ''}`, modified && ago(modified)].filter(Boolean).join(' · ') : null;
  const changes = d?.files ? `${plural(d.files, 'file')} changed` : d?.ahead ? plural(d.ahead, 'commit') : d?.ignored ? 'Local files' : '';
  const description = () => {
    if (removing) return 'Removing…';
    if (agent?.worktree?.busy) return agent.worktree.busy;
    if (agent?.status.busy || agent?.status.attention) return agent.status.label;
    if (error) return 'Couldn’t check copy';
    if (unused) return 'Ready to clean up';
    return [used ? 'Open' : 'Kept', changes].filter(Boolean).join(' · ');
  };
  const status = description();
  const open = async (review: boolean) => {
    const target = bay?.id ?? await act<BayId>({ type: 'openWorktree', path, id });
    if (target == null) return;
    goTo(target);
    if (review) openOverlay({ kind: 'worktree', bay: target });
  };
  const cleanup = () => openOverlay({
    kind: 'confirm',
    title: `Clean up “${name}”?`,
    body: `Remove ${path} and its local branch ${branch}. There are no unmerged changes. Graysense will check again before removing it. Your project folder and conversation stay.`,
    confirm: 'Remove unused copy',
    danger: true,
    onConfirm: async () => {
      setRemoving(true);
      try {
        await cleanupWorktree(path, id);
        toast('ok', `Removed the unused copy ${name}.`);
      } catch (e) {
        toast('error', String(e));
      } finally {
        setRemoving(false);
        refresh();
      }
    },
  });
  return (
    <div className="copy-entry">
      <button type="button" className="copy-open" disabled={removing} data-tip={[branch, path, status, stats, error].filter(Boolean).join('\n')} onClick={() => void open(false)}>
        <Icon name="git-branch" />
        <span className="grow">
          <span className="ellipsis">{name}</span>
          <small className="ellipsis">{status}</small>
          {stats && <small className="ellipsis">{stats}</small>}
        </span>
      </button>
      {unused ? (
        <button type="button" className="icon-btn sm" disabled={removing} aria-label={`Clean up ${name}`} data-tip="Remove this unused copy…" onClick={cleanup}><Icon name="trash" /></button>
      ) : (
        <button type="button" className="icon-btn sm" disabled={removing} aria-label={`Review ${name}`} data-tip="Open and review changes" onClick={() => void open(true)}><Icon name="git-compare" /></button>
      )}
    </div>
  );
}

function Project({ repo, copies, details, refresh }: { repo: string; copies: ManagedCopy[]; details: Record<string, Detail>; refresh: () => void }) {
  const home = useUi((s) => s.app?.home);
  const main = useUi((s) => s.bays.find((b) => b.agent && !b.agent.worktree && !b.agent.deferred && b.agent.projectKey === pathKey(repo)));
  return (
    <details open className="copy-group">
      <summary data-tip={shortPath(repo, home)}>{baseName(repo)} <span className="faint">{copies.length}</span></summary>
      <div className="copy-entry">
        <button type="button" className="copy-open" data-tip={shortPath(repo, home)} onClick={() => main ? goTo(main.id) : void newAgent(repo)}>
          <Icon name="folder" /> Main project
        </button>
        <button type="button" className="icon-btn sm" aria-label={`New copy of ${baseName(repo)}`} data-tip="New agent in a separate copy" onClick={() => void newAgent(repo, true)}><Icon name="add" /></button>
      </div>
      {copies.map((copy) => <CopyRow key={copy.id || copy.path} copy={copy} detail={details[copy.path]} refresh={refresh} />)}
    </details>
  );
}

/** Only mounted when expanded. List first, then check one copy at a time off the core thread. */
export function ProjectCopies() {
  const revision = useUi((s) => s.app?.copyRevision);
  const [copies, setCopies] = useState<ManagedCopy[] | null>(null);
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [project, setProject] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [error, setError] = useState('');
  const refresh = () => setNonce((n) => n + 1);
  useEffect(() => {
    let live = true;
    const load = async () => {
      const list = await worktreeList(project);
      if (!live) return;
      setError('');
      setCopies(list);
      setDetails({});
      for (const { path } of list) {
        const detail = await worktreeDetails(path).catch((e) => ({ error: String(e) }));
        if (!live) return;
        setDetails((prev) => ({ ...prev, [path]: detail }));
      }
    };
    void load().catch((e) => live && setError(String(e)));
    return () => { live = false; };
  }, [revision, project, nonce]);
  const groups = new Map<string, ManagedCopy[]>();
  for (const copy of copies ?? []) {
    const key = pathKey(copy.repo);
    const group = groups.get(key);
    if (group) group.push(copy);
    else groups.set(key, [copy]);
  }
  const choose = async () => {
    const folder = await pickFolder('Find separate copies of a Git project');
    if (folder === project) refresh();
    else if (folder) setProject(folder);
  };
  return (
    <div className="copies-list">
      <div className="row">
        <button type="button" className="btn sm ghost" onClick={() => void choose()}><Icon name="folder-opened" /> Find project…</button>
        <span className="grow" />
        <button type="button" className="icon-btn sm" aria-label="Refresh project copies" data-tip="Refresh project copies" onClick={refresh}><Icon name="refresh" /></button>
      </div>
      {error ? <p role="alert">{error}</p> : !copies ? <span className="spinner sm" /> : !copies.length ? (
        <p>Work in a separate copy to try changes without editing your project folder. Copies you keep appear here.</p>
      ) : Array.from(groups, ([key, group]) => <Project key={key} repo={group[0].repo} copies={group} details={details} refresh={refresh} />)}
    </div>
  );
}
