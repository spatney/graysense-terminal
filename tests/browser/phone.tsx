import { type ComponentProps, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import '../../src/styles/tokens.css';
import '../../src/styles/base.css';
import '../../src/styles/sidebar.css';
import '../../src/styles/chat.css';
import '../../src/remote/remote.css';
import { ThemeProvider } from '../../src/components/ThemeProvider';
import Desktop from '../../src/remote/app/Desktop';
import type { SharedUi } from '../../src/remote/app/protocol';
import { Connected } from '../../src/remote/Connected';
import type { Client } from '../../src/remote/relay';
import { going, mission, NOW, prose, said, snapshot, subagent, user, writing } from './fixtures';

// Remote's two screens, connected: one chat, or (`#app`, or `#missions` at that page) all of Graysense.

const disconnect = () => {};

const chat: ComponentProps<typeof Connected>['screen'] = {
  kind: 'agent', title: 'Fix the checkout', status: 'Writing', autoApprove: false,
  messages: [{ role: 'user', text: 'Fix the checkout total' }, { role: 'assistant', text: 'Looking at the cart now.' }],
  controls: {
    model: 'opus', effort: 'medium', canStop: true,
    models: [{ id: 'opus', name: 'Claude Opus 5.6 (long context)', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', multiplier: 5 }],
  },
};

const helpers = [subagent('review-checkout', { description: 'Review how the checkout rounds totals' }), subagent('run-tests', { state: 'running', took: 0, since: NOW, step: 'Run', target: 'npm test' })];
const { app, settings, bays, sessions, missions, organizer, memory, plugins, mcp, sync, update, transcripts } = snapshot({
  bays: [going(1, { status: writing })],
  settings: location.hash === '#missions' ? { side_panel: 'missions' } : {},
  missions: [
    mission(1, { title: 'Round totals the same way in the cart and at checkout', dir: 'C:\\code\\shop', fromAgent: true, tags: ['checkout', 'pricing', 'bug'], notes: '**Today:** `cart.ts` rounds each line and `checkout.ts` rounds the sum.\n\n- [x] Find every place that rounds\n- [ ] Round once, at the end' }),
    mission(2, { title: 'Add a gift note' }),
    mission(3, { title: 'Fix totals that are a cent off', dir: 'C:\\code\\shop', tags: ['checkout'] }),
  ],
  organizer: {
    report: { id: 1, filed: 2, tagged: 2, left: 0, asked: true },
    same: [{ id: 9, missions: [3, 1], title: 'Round totals once, at the end', why: 'Both are about the cart and checkout rounding differently, which leaves totals a cent apart.' }],
  },
  transcripts: { 1: [user('Check the checkout'), ...helpers.map((x) => ({ type: 'subagent' as const, ...x })), said('Two agents are on it.')] },
}) as Required<ReturnType<typeof snapshot>>;
const mirrored: SharedUi = {
  app, settings, bays, sessions, missions, organizer, memory, plugins, mcp, sync, update, transcripts, stats: null, cpuHistory: [], activity: [], toasts: [], savedDraftSessions: [], drafts: {},
  reviewDraft: null, dock: {}, drawer: {}, drawerHeight: 260, settingsCat: 'appearance', memoryTab: 'notes', revealMission: null, revealMemory: null, revealEdit: false, captureTick: 0,
  settingsLink: 0, overlay: null, terminals: {}, subagents: { 1: helpers }, threads: { '1:review-checkout': { items: [user('Review it'), said(prose(9))], ready: true } },
};

/** The host takes what the browser changes, and shows it back. */
function Shared() {
  const [state, setState] = useState(mirrored);
  const [host] = useState<Client>(() => ({
    async send(input) {
      if (input.type === 'app' && input.call.kind === 'ui') {
        for (const c of input.call.changes) if (c.key === 'dock' || c.key === 'drafts') setState((s) => ({ ...s, [c.key]: { ...s[c.key], [c.bay]: c.value } }));
      }
      return null;
    },
    close() {},
  }));
  return createPortal(<div className="web-desktop"><Desktop state={state} epoch="1" client={host} disconnect={disconnect} /></div>, document.body);
}

createRoot(document.getElementById('root')!).render(
  <ThemeProvider>
    <main className="remote-page">
      <div className="remote-box">
        {location.hash ? <Shared /> : <Connected screen={chat} client={{ send: async () => null, close() {} }} disconnect={disconnect} />}
      </div>
    </main>
  </ThemeProvider>,
);
