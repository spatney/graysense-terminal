import { beforeAuthStateChanged } from 'firebase/auth';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';
import { Icon, Modal } from '../components/ui';
import { newSession, newShell } from '../lib/api';
import { plural, shortPath } from '../lib/format';
import { type ShareScope, type Sharing, toast, useUi } from '../lib/store';
import type { BayDto, BayId } from '../lib/types';
import { type Account, base, RemoteAccount } from './Account';
import { appSource } from './app/host';
import { desktopLogin } from './desktopLogin';
import { Join } from './Join';
import { newLink, readLink } from './pairing';
import { hostRelay } from './relay';
import { shareable, sourceFor, workspaceSource } from './source';
import { useTerminals } from './terminals';

// Only the visible status goes in the store. Never persist or mirror the link.
let link = '';

function share({ auth, user, db }: Account, scope: ShareScope) {
  if (useUi.getState().sharing || auth.currentUser !== user) return;
  let stopRelay: (() => void) | undefined;
  let ready = false;
  let paused = false;
  const close = () => {
    if (useUi.getState().sharing?.stop !== stop) return false;
    link = '';
    off();
    window.removeEventListener('pagehide', close);
    stopRelay?.();
    useUi.setState({ sharing: null });
    return true;
  };
  const stop = () => {
    if (close()) toast('info', 'Sharing stopped. The link is revoked. Running commands may continue.');
  };
  const off = beforeAuthStateChanged(auth, (u) => {
    if (u?.uid !== user.uid || !u.emailVerified) close();
  });
  const end = (reason: string) => {
    if (close()) toast('warn', reason);
  };
  const status = (devices: number | null) => {
    if (devices !== null) ready = true;
    useUi.setState({ sharing: { scope, devices, reconnecting: ready && devices === null, paused, stop } });
  };
  const pause = (value: boolean) => {
    paused = value;
    const current = useUi.getState().sharing;
    if (current?.stop === stop) status(current.devices);
  };
  const terminalClosed = () => {
    const current = useUi.getState().sharing;
    if (current?.stop !== stop) return;
    scope = { kind: 'workspace', terminal: null };
    status(current.devices);
  };
  window.addEventListener('pagehide', close);
  link = newLink(base);
  status(null);
  void readLink(base, link).then((pair) => {
    if (useUi.getState().sharing?.stop !== stop) return;
    const source = scope.kind === 'app' ? appSource(pause) : scope.kind === 'workspace' ? workspaceSource(scope.terminal, terminalClosed) : sourceFor(scope.bay);
    stopRelay = hostRelay(db, user.uid, pair, source, status, end);
  }).catch(() => end('Couldn’t share this selection. Check that it’s still open and try again.'));
}

const scopes = [
  { kind: 'single', icon: 'comment-discussion', title: 'One session', detail: 'One chat or terminal' },
  { kind: 'workspace', icon: 'layers', title: 'Workspace', detail: 'All regular chats' },
  { kind: 'app', icon: 'device-desktop', title: 'Full app', detail: 'Mirror this window' },
] as const;

function PrivateLink() {
  const [qr, setQr] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'failed'>();
  useEffect(() => {
    if (copied !== 'yes') return;
    const timer = setTimeout(() => setCopied(undefined), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <div className={`remote-link-panel${qr ? ' with-qr' : ''}`}>
      <div className="remote-stack">
        <h3>Connect another device</h3>
        <p>Open the private link in a browser on your other device. Sign in with the same Google account.</p>
        <div className="remote-actions">
          <button type="button" className="btn lg primary" onClick={() => void copy()} aria-live="polite">
            <Icon name={copied === 'yes' ? 'check' : 'copy'} /> {copied === 'yes' ? 'Link copied' : 'Copy private link'}
          </button>
          <button type="button" className="btn lg" aria-expanded={qr} onClick={() => setQr(!qr)}>
            <Icon name={qr ? 'eye-closed' : 'device-mobile'} /> {qr ? 'Hide QR code' : 'Show QR code'}
          </button>
        </div>
        {copied === 'failed' && <div role="alert" className="remote-error">Couldn’t copy. Allow clipboard access or scan the QR code.</div>}
        <small><Icon name="lock" /> Keep the link and QR code private.</small>
      </div>
      {qr && <figure className="remote-qr">
        <QRCodeSVG value={link} size={196} level="M" marginSize={4} title="Private pairing QR code" />
        <figcaption>Scan with your phone’s camera</figcaption>
      </figure>}
    </div>
  );
}

function ActiveShare({ sharing: { scope, devices, reconnecting, stop }, onClose }: { sharing: Sharing; onClose: () => void }) {
  const id = scope.kind === 'app' ? null : scope.kind === 'workspace' ? scope.terminal : scope.bay;
  const target = useUi((s) => s.bays.find((b) => b.id === id));
  const full = scope.kind === 'app';
  const title = full ? 'Full app' : scope.kind === 'workspace' ? 'Workspace' : target?.title ?? 'One session';
  const detail = full ? 'The same view and controls on both devices' : scope.kind === 'workspace'
    ? `All regular chats${target ? ` and terminal · ${target.title}` : ' · No terminals'}` : `${target?.agent ? 'Chat' : 'Terminal'} · ${target?.folder ?? ''}`;
  return (
    <>
      <div className="remote-body remote-stack remote-active">
        <div className="remote-summary">
          <Icon name="broadcast" />
          <div className="remote-target"><strong className="ellipsis" title={title}>{title}</strong><span className="ellipsis" title={detail}>{detail}</span></div>
          <span className={`remote-status${devices == null ? ' waiting' : ''}`} role="status">
            {devices == null ? <span className="spinner sm" /> : <Icon name="circle-filled" />}
            {devices == null ? reconnecting ? 'Reconnecting…' : 'Preparing link…' : devices ? `${plural(devices, 'device')} connected` : 'Link ready · 0 devices'}
          </span>
        </div>
        {devices == null
          ? <p>{reconnecting ? 'Devices disconnected. They can use the same link again when this PC is online.' : 'Waiting for a connection to Firebase. Check your internet connection if this takes a while.'}</p>
          : <PrivateLink />}
        {full && <div className="remote-callout"><Icon name="debug-pause" /><span><b>Mirroring is paused.</b> Close this dialog to resume. Incognito and sign-in screens also pause sharing.</span></div>}
      </div>
      <div className="remote-foot">
        <button type="button" className="btn danger" onClick={stop}><Icon name="debug-stop" /> Stop sharing</button>
        <small>Closing this dialog keeps sharing on.</small>
        <button type="button" className="btn" autoFocus onClick={onClose}>{full ? 'Close and resume' : 'Done'}</button>
      </div>
    </>
  );
}

function targetName(b: BayDto, home?: string) {
  return [b.agent ? 'Chat' : 'Terminal', b.title, b.agent?.worktree?.branch ?? b.copyBranch, b.agent?.deferred ? '' : shortPath(b.cwd, home)].filter(Boolean).join(' · ');
}

function SessionPicker({ workspace, onChange, initial, onClose }: {
  workspace: boolean; onChange: (scope: ShareScope) => void; initial?: BayId; onClose: () => void;
}) {
  const bays = useUi((s) => s.bays);
  const home = useUi((s) => s.app?.home);
  const terminals = useTerminals();
  const choice = (id: BayId | null | undefined) => id == null ? null : { id, shell: terminals[id] };
  const [selected, setSelected] = useState(() => choice(workspace ? null : initial ?? useUi.getState().app?.focused));
  const available = bays.filter((b) => shareable(b, bays) && (b.agent ? !workspace : !!terminals[b.id]));
  const target = available.find((b) => b.id === selected?.id && (b.agent || terminals[b.id] === selected.shell));
  const allowed = !!target || (workspace && !selected);
  const auto = workspace ? bays.some((b) => b.agent?.autoApprove && shareable(b, bays)) : target?.agent?.autoApprove;
  const term = target?.kind === 'shell';
  return (
    <>
      {workspace && <p>Each device can switch between current and future chats independently. Incognito chats stay private.</p>}
      {!workspace && !available.length ? (
        <div className="remote-stack remote-none">
          <strong>No sessions to share</strong>
          <p>Open a regular chat or terminal first. Incognito sessions and sign-in screens stay private.</p>
          <div className="remote-actions">
            <button type="button" className="btn" onClick={() => { onClose(); void newSession(); }}><Icon name="add" /> New session</button>
            <button type="button" className="btn" onClick={() => { onClose(); void newShell(); }}><Icon name="terminal" /> New terminal</button>
          </div>
        </div>
      ) : (
        <label className="remote-field">
          {workspace ? 'Include a terminal (optional)' : 'Session or terminal'}
          <select className="select" title={target && targetName(target, home)} value={target?.id ?? (allowed ? '' : 'choose')}
            onChange={(e) => setSelected(choice(e.target.value === '' ? null : Number(e.target.value)))}>
            {!allowed && <option value="choose" disabled>{workspace ? 'That terminal closed. Choose again' : 'Choose an open session or terminal'}</option>}
            {workspace && <option value="">No terminal</option>}
            {available.map((b) => <option key={b.id} value={b.id}>{targetName(b, home)}</option>)}
          </select>
        </label>
      )}
      {(workspace || target?.agent) && <div className="remote-callout"><Icon name="comment-discussion" /><span>
        Devices can read recent messages, visible thinking and tool previews, send prompts, answer questions and approve individual requests.
        {workspace && ' They can also stop replies, switch models and start chats in the default or open chat folders.'}
      </span></div>}
      {(term || auto) && <div className="remote-callout warning"><Icon name="warning" /><span>
        {term && 'Devices can see terminal output and run commands with your privileges on this PC. '}
        {auto && (workspace ? 'Approve all is on in at least one chat.' : 'Approve all is on for this session.')}
      </span></div>}
      <ShareFooter allowed={allowed} scope={workspace ? 'workspace' : 'single'} start={() => {
        if (workspace && allowed) onChange({ kind: 'workspace', terminal: target?.id ?? null });
        else if (!workspace && target) onChange({ kind: 'single', bay: target.id });
      }} />
    </>
  );
}

function FullApp({ start }: { start: () => void }) {
  const [consent, setConsent] = useState(false);
  return (
    <>
      <p>Both devices follow the same session, typing and actions. Mirroring pauses for incognito sessions, sign-in screens and this dialog.</p>
      <div className="remote-callout warning"><Icon name="warning" /><span>
        <b>Full control of Graysense.</b> A paired browser can run commands with your privileges and change files, chats, drafts, Missions, Memory, Customize and Settings.
      </span></div>
      <label className="remote-consent"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        Allow full app control until I stop sharing, sign out or quit
      </label>
      <ShareFooter scope="app" allowed={consent} start={start} />
    </>
  );
}

function ShareFooter({ scope, allowed, start }: { scope: ShareScope['kind']; allowed: boolean; start: () => void }) {
  return (
    <div className="remote-foot">
      <small><Icon name="lock" /><span>Same Google account and private link required.<br />
        {scope === 'single' ? 'Stop sharing or close the session to revoke access.' : 'Stop sharing, sign out or quit to revoke access.'}</span></small>
      <button type="button" className="btn lg primary" disabled={!allowed} onClick={start}>
        <Icon name="broadcast" /> {scope === 'single' ? 'Start sharing' : scope === 'workspace' ? 'Share workspace' : 'Share full app'}
      </button>
    </div>
  );
}

function Setup({ account, bay, connected, onActive, onClose }: {
  account: Account; bay?: BayId; connected: boolean; onActive: (active: boolean) => void; onClose: () => void;
}) {
  const [mode, setMode] = useState<ShareScope['kind'] | 'connect'>('single');
  return (
    <>
      {!connected && <div className="remote-nav" role="group" aria-label="Remote access mode">
        <button type="button" autoFocus={mode !== 'connect'} aria-pressed={mode !== 'connect'} onClick={() => { if (mode === 'connect') setMode('single'); }}><Icon name="broadcast" /> Share this PC</button>
        <button type="button" aria-pressed={mode === 'connect'} onClick={() => setMode('connect')}><Icon name="plug" /> Connect</button>
      </div>}
      {mode === 'connect' ? <Join account={account} onActive={onActive} /> : (
        <div className="remote-body remote-stack remote-share">
          <div role="radiogroup" aria-label="What to share" className="remote-scopes">
            {scopes.map(({ kind, title, icon, detail }) => (
              <label key={kind}>
                <Icon name={icon} />
                <input type="radio" name="scope" value={kind} aria-label={title} checked={mode === kind} onChange={() => setMode(kind)} />
                <strong>{title}</strong><span>{detail}</span>
              </label>
            ))}
          </div>
          {mode === 'app' ? <FullApp start={() => share(account, { kind: 'app' })} /> : (
            <SessionPicker key={mode} workspace={mode === 'workspace'} initial={bay} onChange={(scope) => share(account, scope)} onClose={onClose} />
          )}
        </div>
      )}
    </>
  );
}

export default function RemoteDialog({ bay, onClose }: { bay?: BayId; onClose: () => void }) {
  const [connected, setConnected] = useState(false);
  const sharing = useUi((s) => s.sharing);
  return (
    <Modal onClose={onClose} labelledBy="remote-title" width={connected ? 1100 : 612} className="remote-modal">
      <div className="remote-box">
        <RemoteAccount desktopLogin={desktopLogin} onClose={onClose} beforeSignOut={() => useUi.getState().sharing?.stop()}>
          {(account) => sharing ? <ActiveShare sharing={sharing} onClose={onClose} /> : (
            <Setup key={account.user.uid} account={account} bay={bay} connected={connected} onActive={setConnected} onClose={onClose} />
          )}
        </RemoteAccount>
      </div>
    </Modal>
  );
}
