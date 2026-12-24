import { beforeAuthStateChanged } from 'firebase/auth';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from '../components/Icon';
import type { AppScreen } from './app/protocol';
import { base, type Account } from './Account';
import { isPrivateLink, readLink } from './pairing';
import { type Client, joinRelay, type Screen } from './relay';
import { dropKept, forgetShare, keepShare, keptShare, rememberShare, resumeShare } from './tab';
import { Connected } from './Connected';
import { QrScanner, type ScanResult } from './QrScanner';

export function Join({ account, initial = '', onActive, desktop }: {
  account: Account;
  initial?: string;
  onActive?: (connected: boolean) => void;
  desktop?: (view: AppScreen, client: Client, disconnect: () => void) => ReactNode;
}) {
  const { auth, user, db } = account;
  const [start] = useState(() => {
    const kept = desktop ? keptShare(base, user.uid) : null;
    // Whoever kept the last link most likely wants to keep the one that replaces it.
    if (initial) return { link: isPrivateLink(base, initial) ? initial : '', resume: false, keep: !!kept };
    const tab = desktop ? resumeShare(base, user.uid) : '';
    if (tab) return { link: tab, resume: true, keep: kept?.link === tab };
    return { link: kept?.link ?? '', resume: !!kept?.auto, keep: !!kept };
  });
  const [link, setLink] = useState(start.link);
  const [keep, setKeep] = useState(start.keep);
  const [connecting, setConnecting] = useState<'connect' | 'resume' | null>(start.resume ? 'resume' : null);
  const [screen, setScreen] = useState<Screen>();
  const [error, setError] = useState(initial && !link ? 'That link is incomplete. Copy a new private link from your PC.' : '');
  const [scanning, setScanning] = useState(false);
  const finishScan = useCallback((result: ScanResult) => {
    setScanning(false);
    if (result && 'link' in result) setLink(result.link);
    setError(result && 'error' in result ? result.error : '');
  }, []);
  const active = useRef<Client | null>(null);
  useEffect(() => {
    if (!connecting) return;
    let live = true;
    let paired = false;
    const end = (reason: string, keepPairing = false) => {
      if (!live) return;
      live = false;
      // Mobile browsers can drop the connection before pagehide during a refresh.
      if (desktop && !keepPairing) forgetShare();
      active.current?.close();
      setScreen(undefined);
      setError(reason);
      setConnecting(null);
    };
    void readLink(base, link).then((pair) => {
      if (live) active.current = joinRelay(db, user.uid, pair, (view) => {
        if (!live) return;
        if (desktop && !paired) {
          rememberShare(base, user.uid, link);
          if (keep) keepShare(base, user.uid, link, true);
          paired = true;
        }
        if (view.kind !== 'app') return setScreen(view);
        if (!desktop) return end('Open this full-app link in a web browser.');
        // The regular desktop frontend expects updates before command results.
        flushSync(() => setScreen(view));
      }, end);
    }).catch(() => end('Couldn’t open that private link. Copy it again from your PC.'));
    // Refresh closes the old peer. A new page must pair again, never replay pending input.
    const leave = () => end('', true);
    // Remove the device while the current account can still write its room.
    const off = beforeAuthStateChanged(auth, (next) => {
      if (next?.uid !== user.uid) end('');
    });
    window.addEventListener('pagehide', leave);
    return () => {
      live = false;
      off();
      window.removeEventListener('pagehide', leave);
      active.current?.close();
      active.current = null;
    };
  }, [connecting, link, keep, auth, db, user.uid, desktop]);
  const connected = !!screen;
  useEffect(() => {
    onActive?.(connected);
    return () => onActive?.(false);
  }, [connected, onActive]);
  const isKept = useCallback(() => keptShare(base, user.uid)?.link === link.trim(), [user.uid, link]);
  const disconnect = useCallback(() => {
    if (desktop) {
      forgetShare();
      // A kept link stays, but waits for Connect from now on.
      if (isKept()) keepShare(base, user.uid, link, false);
    }
    active.current?.close();
    setScreen(undefined);
    setConnecting(null);
  }, [desktop, isKept, user.uid, link]);
  const chooseKeep = (on: boolean) => {
    // Kept at once: waiting for the first connection could lose it to a restart.
    if (on && !keepShare(base, user.uid, link, false)) return setError('This browser blocks site storage, so it can’t keep the link.');
    if (!on && isKept()) dropKept(base, user.uid);
    setKeep(on);
  };
  if (screen && active.current) {
    if (screen.kind === 'app') return desktop?.(screen, active.current, disconnect);
    return <Connected screen={screen} client={active.current} disconnect={disconnect} />;
  }
  const canScan = (import.meta.env.MODE === 'remote' || import.meta.env.DEV) && !!desktop && typeof navigator.mediaDevices?.getUserMedia === 'function';
  if (canScan && scanning) return <QrScanner base={base} onFinish={finishScan} />;
  const ready = isPrivateLink(base, link);
  // After Change, the way back to a link that can't be scanned again from here.
  const kept = desktop && !ready ? keptShare(base, user.uid) : null;
  const invalid = 'Use the full private link from Remote access on your PC.';
  const paste = async () => {
    try {
      const value = await navigator.clipboard.readText();
      if (!isPrivateLink(base, value)) return setError(invalid);
      setLink(value.trim());
      setError('');
    } catch {
      setError('Clipboard access is blocked. Paste the link into the field instead.');
    }
  };
  return (
    <form className="remote-body remote-stack remote-join" onSubmit={(e) => {
      e.preventDefault();
      if (!ready) return setError(invalid);
      setError('');
      setConnecting('connect');
    }}>
      <h3>Connect to {desktop ? 'your PC' : 'another PC'}</h3>
      {ready ? (
        <>
          <p>{desktop ? 'Only connect to a PC you trust. This tab reconnects on refresh until you disconnect or sharing ends.' : 'Use the same Google account on both devices. Only connect to a PC you trust.'}</p>
          <div className={`remote-ready${error ? ' retry' : ''}`} role="status">
            <Icon name={error ? 'link' : 'pass-filled'} /> {error ? 'Private link' : 'Private link ready'}
            {!connecting && <button type="button" className="btn sm ghost" onClick={() => {
              if (desktop) forgetShare();
              setLink('');
              setError('');
            }}>Change</button>}
          </div>
          {desktop && (
            <label className="remote-consent remote-keep">
              <input type="checkbox" checked={keep} disabled={!!connecting} onChange={(e) => chooseKeep(e.target.checked)} />
              <span>
                Keep this link on this device
                <small>Reconnect after closing this page or restarting, for as long as your PC keeps sharing. Only for a device that’s yours.</small>
              </span>
            </label>
          )}
        </>
      ) : (
        <>
          <p>On the other PC, open <b>Remote access</b> from your account menu. Choose <b>Share this PC</b>, start sharing and {canScan ? <>choose <b>Show QR code</b> or <b>Copy private link</b>.</> : 'copy the private link.'}</p>
          {canScan && (
            <button type="button" className={`btn lg${link.trim() ? '' : ' primary'}`} onClick={() => setScanning(true)}>
              <Icon name="device-camera" /> Scan QR code
            </button>
          )}
          {kept && (
            <button type="button" className="btn lg" onClick={() => { setLink(kept.link); setKeep(true); setError(''); }}>
              <Icon name="history" /> Use the link kept here
            </button>
          )}
          <div className="remote-field">
            <label htmlFor="remote-link">Private link</label>
            <span className="remote-paste">
              <input id="remote-link" className="input remote-link" autoComplete="off" autoCapitalize="none" spellCheck={false} required placeholder="Paste your private link" aria-invalid={!!error && !!link.trim()}
                value={link} onChange={(e) => { setLink(e.target.value); setError(''); }} />
              {typeof navigator.clipboard?.readText === 'function' && <button type="button" className="btn" onClick={() => void paste()}><Icon name="clippy" /> Paste</button>}
            </span>
          </div>
        </>
      )}
      {error && <div className="remote-error" role="alert">{error}</div>}
      {connecting ? (
        <div className="remote-wait" role="status"><span className="spinner sm" /> {connecting === 'resume' ? 'Reconnecting…' : 'Connecting…'} <button type="button" className="btn" onClick={disconnect}>Cancel</button></div>
      ) : (!canScan || link.trim()) && (
        <button type="submit" className="btn primary lg" disabled={!link.trim()}><Icon name="plug" /> {error && ready ? 'Reconnect' : 'Connect'}</button>
      )}
    </form>
  );
}
