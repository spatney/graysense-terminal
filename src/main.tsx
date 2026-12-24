import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/sidebar.css';
import './styles/chat.css';
// The panels load on their own after the window is up, but not their styles: parts of the window
// outside them use some (saving a note uses the notes' styles), and styles are cheap.
import './styles/panels/mcp.css';
import './styles/panels/memory.css';
import './styles/panels/missions.css';
import './styles/panels/notes.css';
import './styles/panels/plugins.css';
import './styles/panels/customize.css';
import './styles/panels/settings.css';
import './styles/panels/sync.css';
import './styles/pages.css';
import { App } from './App';
import { MarkdownActions } from './components/Markdown';
import { ThemeProvider } from './components/ThemeProvider';
import { copyText } from './components/ui';
import { act, connect, openLink } from './lib/api';
import { installClosing } from './lib/closing';
import { installDocks } from './lib/docks';
import { installDrafts } from './lib/drafts';
import { installErrorLog } from './lib/errors';
import { installKeyClock } from './lib/focus';
import { focusComposer, useUi } from './lib/store';
import { listen } from '@tauri-apps/api/event';

installErrorLog();

// The page is the app: no browser context menu, no reload or zoom keys.
window.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement;
  if (!t.closest('input, textarea, .selectable, .xterm')) e.preventDefault();
});
window.addEventListener('keydown', (e) => {
  if ((e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) && !import.meta.env.DEV) e.preventDefault();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MarkdownActions.Provider value={{ openLink, copyText }}>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </MarkdownActions.Provider>
  </StrictMode>,
);

installDrafts();
installDocks();
installClosing();
installKeyClock();
// Minimized or covered, nobody sees updates: the core sends fewer, bigger ones.
document.addEventListener('visibilitychange', () => void act({ type: 'windowVisible', visible: document.visibilityState === 'visible' }));
// The summon key brought Graysense to the front: the keyboard goes to the message box.
void listen('summon', () => {
  const s = useUi.getState();
  const bay = s.bays.find((b) => b.id === s.app?.focused);
  if (bay?.kind === 'agent') focusComposer(bay.id);
  else if (!s.bays.length) focusComposer(0);
});
void connect().catch((e) => {
  console.error('could not reach the Graysense core', e);
});
