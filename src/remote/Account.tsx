import { initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver, browserSessionPersistence, connectAuthEmulator, GoogleAuthProvider, initializeAuth, inMemoryPersistence,
  onAuthStateChanged, signInWithPopup, signOut, type Auth, type User,
} from 'firebase/auth';
import { connectDatabaseEmulator, forceWebSockets, getDatabase } from 'firebase/database';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { BrandMark, Icon } from '../components/Icon';
import { web } from '../lib/platform';
import { forgetShare } from './tab';
import './remote.css';

const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID;
const demo = import.meta.env.DEV && projectId === 'demo-graysense';
export const base = demo ? 'http://localhost:1420/remote/' : `https://${projectId}.web.app/`;

function setup() {
  const apiKey = demo ? 'demo' : import.meta.env.VITE_FIREBASE_API_KEY;
  const appId = demo ? 'demo' : import.meta.env.VITE_FIREBASE_APP_ID;
  const databaseURL = demo ? `https://${projectId}-default-rtdb.firebaseio.com` : import.meta.env.VITE_FIREBASE_DATABASE_URL;
  if (!projectId || !apiKey || !appId || !databaseURL) return null;
  const authDomain = location.hostname === `${projectId}.firebaseapp.com` ? location.hostname : `${projectId}.web.app`;
  const app = initializeApp({ projectId, apiKey, appId, databaseURL, authDomain }, 'graysense-remote');
  const auth = initializeAuth(app, { persistence: web ? browserSessionPersistence : inMemoryPersistence });
  forceWebSockets();
  const db = getDatabase(app);
  if (demo) {
    // Keep the popup and its embedded auth helper on the same site in development too.
    const host = location.hostname === 'localhost' ? 'localhost' : '127.0.0.1';
    connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
    connectDatabaseEmulator(db, '127.0.0.1', 9000);
  }
  return { auth, db };
}

const cloud = setup();
export type Account = NonNullable<typeof cloud> & { user: User };

function verifiedGoogle(user: User) {
  return user.emailVerified && user.providerData.some((p) => p.providerId === 'google.com');
}

function problem(e: unknown) {
  const code = e && typeof e === 'object' && 'code' in e ? e.code : e;
  switch (code) {
    case 'auth/popup-blocked': return 'Allow pop-ups for Graysense, then try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'cancelled': return 'Sign-in was cancelled. Try again when you’re ready.';
    case 'configuration':
    case 'auth/unauthorized-domain':
    case 'auth/operation-not-allowed': return 'Google sign-in isn’t enabled for this site. Check the Firebase configuration.';
    case 'auth/too-many-requests': return 'Too many attempts. Try again later.';
    case 'auth/network-request-failed': return 'Couldn’t reach Google. Check your connection and try again.';
    case 'listen': return 'Couldn’t start the local sign-in page. Check your network settings and try again.';
    case 'open': return 'Couldn’t open your default browser. Check your browser settings and try again.';
    case 'timeout': return 'Sign-in timed out. Try again to open a new browser tab.';
    default: return 'Google sign-in didn’t finish. Try again.';
  }
}

export function RemoteAccount({ children, beforeSignOut, desktopLogin, onClose, hasLink }: {
  children: (account: Account) => ReactNode;
  beforeSignOut?: () => void;
  desktopLogin?: (auth: Auth, signal: AbortSignal) => Promise<void>;
  onClose?: () => void;
  hasLink?: boolean;
}) {
  const [user, setUser] = useState<User | null | undefined>(web ? undefined : cloud?.auth.currentUser);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!cloud) return;
    const off = onAuthStateChanged(cloud.auth, (next) => {
      if (web && (!next || !verifiedGoogle(next))) forgetShare();
      setUser(next);
    });
    return () => {
      pending.current?.abort();
      off();
    };
  }, []);

  const login = async (auth: Auth) => {
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setMessage('');
    try {
      if (desktopLogin) await desktopLogin(auth, request.signal);
      else {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        // Open directly in the click handler so the browser allows the popup.
        await signInWithPopup(auth, provider, browserPopupRedirectResolver);
      }
    } catch (e) {
      if (!request.signal.aborted) setMessage(problem(e));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  };
  const logout = async (auth: Auth) => {
    setBusy(true);
    setMessage('');
    try {
      beforeSignOut?.();
      await signOut(auth);
    } catch {
      setMessage('Couldn’t sign out. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <header className="remote-header">
        <h2 id="remote-title">{desktopLogin ? <><Icon name="remote" /> Remote access</> : <><BrandMark /> Graysense Remote</>}</h2>
        {cloud && user && (
          <div className="remote-identity">
            <img width="16" height="16" src="/google.svg" alt="Google account" />
            <span className="ellipsis selectable" title={user.email ?? ''}>{user.email ?? user.displayName}</span>
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void logout(cloud.auth)}>Sign out</button>
          </div>
        )}
        {onClose && <button type="button" className="icon-btn" aria-label="Close remote access" onClick={onClose}><Icon name="close" /></button>}
      </header>
      {message && <div className="remote-error" role="alert">{message}</div>}
      {!cloud || !crypto.subtle ? (
        <p className="remote-body">{!cloud ? 'Remote access isn’t configured in this build. See Remote access in the README to set up Firebase.' : 'Open the HTTPS pairing link to use remote access.'}</p>
      ) : user === undefined ? (
        <div className="remote-body remote-wait" role="status"><span className="spinner sm" /> Checking sign-in…</div>
      ) : !user ? (
        <div className="remote-body remote-intro">
          <div className="remote-devices" aria-hidden><Icon name="device-desktop" /><span /><Icon name="lock" /><span /><Icon name="device-mobile" /></div>
          <h3>{desktopLogin ? 'Share this PC or connect to another' : hasLink ? 'Your private link is ready' : 'Connect to your PC'}</h3>
          <p>{desktopLogin
            ? 'Use the same Google account on both devices. You choose what to share after signing in.'
            : hasLink ? 'Sign in with the Google account you used to share from Graysense.' : 'You’ll need the private link and Google account from Remote access on your PC.'}</p>
          {busy ? (
            <div className="remote-wait" role="status">
              <span className="spinner sm" /> {desktopLogin ? 'Waiting for your browser…' : 'Waiting for Google…'}
              {desktopLogin && <button type="button" className="btn ghost" onClick={() => pending.current?.abort()}>Cancel</button>}
            </div>
          ) : (
            <button type="button" autoFocus={!!desktopLogin} className="remote-google" onClick={() => void login(cloud.auth)}>
              <img width="18" height="18" src="/google.svg" alt="" /> Sign in with Google
            </button>
          )}
          <small>{desktopLogin ? 'Opens your default browser. Your Copilot sign-in won’t change.' : 'Signing in here won’t change your Copilot account.'}</small>
        </div>
      ) : !verifiedGoogle(user) ? (
        <p className="remote-error" role="alert">Sign out and use a verified Google account to continue.</p>
      ) : children({ ...cloud, user })}
    </>
  );
}
