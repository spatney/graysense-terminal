import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import type { Client } from './relay';
import type { AppScreen } from './app/protocol';
import '../styles/tokens.css';
import '../styles/base.css';
import '../styles/sidebar.css';
import '../styles/chat.css';
import { Icon } from '../components/Icon';
import { RemoteAccount } from './Account';
import { Join } from './Join';
import { forgetShare } from './tab';
import { ComposerKeyboard, watchRemoteViewport } from './viewport';

function takeLink() {
  const link = location.hash ? location.href : '';
  if (link) history.replaceState(null, '', location.pathname);
  // A newly opened tab can inherit a copy of the opener's sessionStorage.
  const navigation = performance.getEntriesByType('navigation')[0];
  const reload = navigation && 'type' in navigation && navigation.type === 'reload';
  if (link || (!reload && !('wasDiscarded' in document && document.wasDiscarded))) forgetShare();
  return link;
}

const Desktop = lazy(() => import('./app/Desktop'));
if (window.matchMedia('(prefers-color-scheme: light)').matches) document.documentElement.dataset.theme = 'paper';

function desktop(view: AppScreen, client: Client, disconnect: () => void) {
  return createPortal(
    <div className="web-desktop">
      {view.state ? (
        <Suspense fallback={<div className="remote-empty" role="status"><span className="spinner" /> Opening Graysense…</div>}>
          <Desktop key={view.epoch} state={view.state} epoch={view.epoch} client={client} disconnect={disconnect} />
        </Suspense>
      ) : (
        <div className="remote-empty">
          <Icon name="lock" />
          <strong role="status">Sharing paused</strong>
          <p>You’re still connected. On your PC, close Remote access or leave the private or sign-in screen to resume.</p>
          <button type="button" className="btn" onClick={disconnect}><Icon name="debug-disconnect" /> Disconnect</button>
        </div>
      )}
    </div>,
    document.body,
  );
}

function Browser() {
  const [initial, setInitial] = useState(takeLink);
  const restoreLink = useCallback((link: string) => setInitial((current) => current || link), []);
  const [entry, setEntry] = useState(0);
  const [composing, setComposing] = useState(false);
  useLayoutEffect(() => watchRemoteViewport(setComposing), []);
  useEffect(() => {
    // Opening a different private link in this tab may change just the fragment.
    const changed = () => {
      if (!location.hash) return;
      setInitial(takeLink());
      setEntry((n) => n + 1);
    };
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, []);
  return (
    <ComposerKeyboard value={composing}>
      <main className="remote-page">
        <div className="remote-box">
          <RemoteAccount initialLink={initial} onRedirectLink={restoreLink} beforeSignOut={() => { forgetShare(); setInitial(''); }}>
            {(account) => <Join key={`${account.user.uid}:${entry}`} account={account} initial={initial} desktop={desktop} />}
          </RemoteAccount>
        </div>
      </main>
    </ComposerKeyboard>
  );
}

createRoot(document.getElementById('root')!).render(<Browser />);
