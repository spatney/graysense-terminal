import { lazy, Suspense, useMemo, useState } from 'react';
import { BrandMark, Icon } from '../components/Icon';
import type { ChatPosition } from './RemoteAgent';
import type { Client, Input, Screen, Workspace } from './relay';

const RemoteShell = lazy(() => import('./RemoteShell'));
const RemoteAgent = lazy(() => import('./RemoteAgent').then((m) => ({ default: m.RemoteAgent })));

function Sessions({ workspace, open, close, navigate, busy, error }: {
  workspace: Workspace;
  open: boolean;
  close: () => void;
  navigate: (input: Input) => Promise<boolean>;
  busy: boolean;
  error: string;
}) {
  const [creating, setCreating] = useState(false);
  const [folder, setFolder] = useState<number | null>(null);
  const valid = workspace.folders.some((f) => f.id === folder);
  return (
    <>
      {open && <div className="remote-shade" onClick={close} />}
      <aside className={`sidebar remote-sidebar${open ? ' open' : ''}`} aria-label="Remote sessions" data-keep-escape="" onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (creating) setCreating(false);
          else close();
        }
      }}>
        <div className="sb-top">
          <div className="sb-brand"><BrandMark /> Graysense</div>
          <button type="button" className="icon-btn remote-nav-toggle" aria-label="Close sessions" onClick={close}><Icon name="close" /></button>
        </div>
        <div className="sb-nav">
          {!creating ? (
            <div className="sb-new">
              <button type="button" className="sb-new-main" disabled={busy} onClick={() => { setFolder(null); setCreating(true); }}>
                <Icon name="add" /> New session
              </button>
            </div>
          ) : (
            <form className="remote-stack" onSubmit={(e) => {
              e.preventDefault();
              if (valid && !busy) void navigate({ type: 'create', folder }).then((ok) => { if (ok) setCreating(false); });
            }}>
              <label>Start a session in
                <select autoFocus aria-label="Session folder" className="select" value={valid ? folder ?? '' : 'gone'} disabled={busy}
                  onChange={(e) => setFolder(e.target.value === '' ? null : Number(e.target.value))}>
                  {!valid && <option value="gone" disabled>Choose another folder</option>}
                  {workspace.folders.map((f) => <option key={f.id ?? 'default'} value={f.id ?? ''}>{f.label}</option>)}
                </select>
              </label>
              <div className="remote-row">
                <button type="button" className="btn ghost" disabled={busy} onClick={() => setCreating(false)}>Cancel</button>
                <button type="submit" className="btn primary" disabled={busy || !valid}>Start session</button>
              </div>
            </form>
          )}
          {error && <div role="alert">{error}</div>}
        </div>
        <nav className="sb-list" aria-label="Open on host">
          <div className="sb-sec">Open <span className="sb-open-count">{workspace.tabs.length}</span></div>
          {workspace.tabs.map((tab) => {
            const active = tab.id === workspace.active;
            return (
              <button type="button" key={tab.id} className={`sb-row${active ? ' on' : ''}`} aria-current={active || undefined}
                disabled={busy} title={`${tab.title} · ${tab.folder} · ${tab.status}`} onClick={() => {
                  setCreating(false);
                  if (active) close();
                  else void navigate({ type: 'select', id: tab.id });
                }}>
                {tab.kind === 'shell' ? <Icon name="terminal" /> : <span className={`dot ${tab.state}`} />}
                <span className="sb-title">{tab.title}</span>
                <span className={`sb-meta${tab.state === 'attention' ? ' warn' : ''}`}>{tab.state === 'idle' ? tab.folder : tab.status}</span>
              </button>
            );
          })}
        </nav>
      </aside>
    </>
  );
}

export function Connected({ screen, client, disconnect }: { screen: Exclude<Screen, { kind: 'app' }>; client: Client; disconnect: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [positions] = useState(() => new Map<number, ChatPosition>());
  const workspace = screen.workspace;
  const active = workspace?.active;
  const selected = workspace?.tabs.find((t) => t.id === active);
  // Even an in-flight key or click belongs to the view the device saw.
  const bound = useMemo<Client>(() => active === undefined ? client : {
    send: (input) => client.send({ ...input, target: active }),
    close: client.close,
  }, [active, client]);
  const navigate = async (input: Input) => {
    setBusy(true);
    setError('');
    try {
      await bound.send(input);
      setOpen(false);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const attention = workspace?.tabs.filter((t) => t.state === 'attention').length;
  return (
    <section className="remote-live">
      {workspace && <Sessions workspace={workspace} open={open} close={() => setOpen(false)} busy={busy} error={error} navigate={navigate} />}
      <div className="remote-main">
        <header className="remote-head">
          {workspace && <button type="button" className="icon-btn remote-nav-toggle" aria-label="Sessions" aria-expanded={open} onClick={() => setOpen(true)}>
            <Icon name="layout-sidebar-left" />
            {!!attention && <span className="dot attention" />}
          </button>}
          {screen.kind === 'agent' ? <span className={`dot ${selected?.state ?? 'idle'}`} /> : <Icon name={screen.kind === 'shell' ? 'terminal' : 'remote'} />}
          <div className="remote-title">
            <strong className="ellipsis">{screen.title}</strong>
            <span className="ellipsis">{[selected?.folder, screen.kind === 'agent' ? screen.status : 'Remote'].filter(Boolean).join(' · ')}</span>
          </div>
          <button type="button" className="btn sm ghost" onClick={disconnect}><Icon name="debug-disconnect" /> Disconnect</button>
        </header>
        <Suspense fallback={<div className="remote-empty" role="status"><span className="spinner" /> Opening session…</div>}>
          {screen.kind === 'shell' ? <RemoteShell key={active} view={screen} client={bound} /> : screen.kind === 'agent' ? (
            <RemoteAgent key={active} view={screen} client={bound} positions={positions} message={drafts[active ?? 0] ?? ''}
              setMessage={(text) => setDrafts((d) => ({ ...d, [active ?? 0]: typeof text === 'string' ? text : text(d[active ?? 0] ?? '') }))} />
          ) : (
            <div className="remote-empty">
              <BrandMark />
              <strong>Choose an open chat or start a new session</strong>
              <button className="btn primary remote-nav-toggle" type="button" onClick={() => setOpen(true)}>Open sessions</button>
            </div>
          )}
        </Suspense>
      </div>
    </section>
  );
}
