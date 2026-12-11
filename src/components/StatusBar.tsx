import { useEffect, useState } from 'react';
import { act, focusBay, restartToUpdate, setSide } from '../lib/api';
import { agoLong, bytes, hostName, human, modelLabel, plural } from '../lib/format';
import { showSyncSettings } from '../lib/nav';
import { type PagePerf, readPage, watchPage } from '../lib/perf';
import { quotaStatus, usageLine } from '../lib/quota';
import { focusComposer, openOverlay, useUi } from '../lib/store';
import type { QuotaDto, StatsDto } from '../lib/types';
import { nextWaiting } from '../lib/waiting';
import { Icon } from './ui';

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const w = 36;
  const h = 12;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(100, v) / 100) * (h - 1) - 0.5}`).join(' ');
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} fill="none" stroke="var(--accent)" strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Quota({ quota, cost, usage }: { quota: QuotaDto; cost?: number | null; usage: string }) {
  const s = quotaStatus(quota, cost);
  return (
    <span className={`status-item ${s.low ? 'warn' : ''}`} data-tip={usage ? `${s.tip}\n${usage}` : s.tip}>
      <Icon name="dashboard" /> {s.text}
    </span>
  );
}

/** Settings › Appearance › System stats: CPU and memory, and how the core and the page keep up. */
function PerfHud({ stats, cpu }: { stats: StatsDto; cpu: number[] }) {
  const [page, setPage] = useState<PagePerf | null>(null);
  useEffect(() => watchPage(), []);
  useEffect(() => setPage(readPage()), [stats]);
  const secs = Math.max(0.001, stats.windowMs / 1000);
  const rate = stats.updates / secs;
  const slow = stats.lockMaxMs > 100 || (page?.longTasks ?? 0) > 0;
  const tip = [
    `CPU ${stats.cpu.toFixed(0)}% · memory ${bytes(stats.memUsed)} of ${bytes(stats.memTotal)} · Graysense ${bytes(stats.appMem)}`,
    `Core: ${rate.toFixed(1)} updates/s, ${bytes(Math.round(stats.uiBytes / secs))}/s · slowest update ${stats.flushMaxMs.toFixed(1)} ms · busy for up to ${stats.lockMaxMs.toFixed(0)} ms at a time`,
    page ? `Page: slowest update applied in ${page.applyMax.toFixed(1)} ms · ${plural(page.longTasks, 'long task')} (${page.longMs.toFixed(0)} ms) · ${plural(page.slowFrames, 'late frame')}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <span className={`status-item ${slow ? 'warn' : ''}`} data-tip={tip}>
      <Spark values={cpu} /> {stats.cpu.toFixed(0)}% · {bytes(stats.appMem)} · {rate.toFixed(0)}/s
    </span>
  );
}

export function StatusBar() {
  const app = useUi((s) => s.app);
  const settings = useUi((s) => s.settings);
  const bays = useUi((s) => s.bays);
  const update = useUi((s) => s.update);
  const stats = useUi((s) => s.stats);
  const cpu = useUi((s) => s.cpuHistory);
  const learning = useUi((s) => s.memory.learning);
  const sync = useUi((s) => s.sync);
  if (!app || !settings) return null;
  const focused = bays.find((b) => b.id === app.focused);
  const working = bays.filter((b) => b.agent?.status.busy);
  const waiting = bays.filter((b) => b.agent?.status.attention);
  const agent = focused?.agent;

  const setupLabel = { missing: 'Copilot not set up', signedOut: 'Sign in to Copilot', failed: 'Copilot unavailable' };
  const account = app.account ? `Signed in as ${app.account.login}${hostName(app.account.host)}` : 'The Copilot runtime is running';
  const client = app.setup ? (
    <button type="button" className={`status-item ${app.setup.kind === 'signedOut' ? 'warn' : 'danger'}`} data-tip="What to do about it" onClick={() => openOverlay({ kind: 'setup' })}>
      <Icon name={app.setup.kind === 'signedOut' ? 'account' : 'error'} /> {setupLabel[app.setup.kind]}
    </button>
  ) : app.client === 'ready' ? (
      <span className="status-item" data-tip={account}>
        <Icon name="copilot" /> Copilot
      </span>
    ) : app.client === 'failed' ? (
      <span className="status-item danger" data-tip={app.clientError ?? 'The Copilot runtime failed to start'}>
        <Icon name="error" /> Copilot unavailable
      </span>
    ) : (
      <span className="status-item">
        <span className="spinner sm" /> Starting Copilot…
      </span>
    );

  return (
    <footer className="status">
      {client}
      {waiting.length > 0 ? (
        <button
          type="button"
          className="status-item warn"
          data-tip="Go to what needs you" data-keys="Ctrl+Shift+A"
          onClick={() => {
            if (nextWaiting()) return;
            void focusBay(waiting[0].id);
            focusComposer(waiting[0].id);
          }}
        >
          <span className="dot attention" /> {waiting.length === 1 ? `${waiting[0].title} needs you` : `${waiting.length} agents need you`}
        </button>
      ) : working.length > 0 ? (
        <button type="button" className="status-item accent" data-tip="Show all agents" data-keys="Ctrl+Shift+O" onClick={() => openOverlay({ kind: 'agents' })}>
          <span className="dot busy" /> {working.length === 1 ? '1 agent working' : `${working.length} agents working`}
        </button>
      ) : null}
      {focused && (
        <button type="button" className="status-item" data-tip={`${focused.cwd} · reveal in File Explorer`} onClick={() => void act({ type: 'revealPath', path: focused.cwd })}>
          <Icon name="folder" /> {focused.folder}
        </button>
      )}
      {agent && !agent.deferred && (
        <>
          <span className="status-item" data-tip="Model">
            <Icon name="sparkle" /> {modelLabel(agent.model, app.models)}
          </span>
          {(agent.tokensIn > 0 || agent.tokensOut > 0) && (
            <span className="status-item" data-tip="Tokens in · out this session">
              <Icon name="arrow-swap" /> {human(agent.tokensIn)} · {human(agent.tokensOut)}
            </span>
          )}
          {agent.context && agent.context[1] > 0 && (
            <span className="status-item" data-tip={`Context window: ${human(agent.context[0])} of ${human(agent.context[1])} tokens`}>
              <Icon name="layers" /> {Math.round((agent.context[0] / agent.context[1]) * 100)}%
            </span>
          )}
        </>
      )}
      <span className="status-spacer" />
      {app.quota && <Quota quota={app.quota} cost={agent?.premiumCost} usage={usageLine(agent?.usage, app.models)} />}
      {sync?.repo && (
        <button
          type="button"
          className={`status-item ${sync.lastError || sync.pending ? 'warn' : ''}`}
          data-tip={sync.pending ? 'GitHub sync is waiting for you' : (sync.lastError ?? (sync.busy ? 'Syncing with GitHub…' : `Synced with ${sync.repo}${sync.lastSync ? `. Last sync ${agoLong(sync.lastSync)}` : ''}`))}
          onClick={() => void showSyncSettings()}
        >
          {sync.busy ? <span className="spinner sm" /> : <Icon name={sync.lastError || sync.pending ? 'warning' : 'cloud'} />}
          {sync.busy ? <span className="shimmer">Syncing…</span> : sync.pending ? 'Sync needs you' : sync.lastError ? 'Sync failed' : sync.changes ? 'Sync pending' : 'Synced'}
        </button>
      )}
      <button type="button" className={`status-item ${settings['memory.enabled'] ? '' : 'warn'}`} data-tip={settings['memory.enabled'] ? 'Memory is on' : 'Memory is off'} onClick={() => void setSide('memory')}>
        <Icon name="lightbulb-sparkle" />
        {learning > 0 ? <span className="shimmer">Learning…</span> : settings['memory.enabled'] ? 'Memory' : 'Memory off'}
      </button>
      {update?.phase === 'ready' && (
        <button type="button" className="status-item accent" data-tip="Restart to install the update" onClick={() => void restartToUpdate()}>
          <Icon name="cloud-download" /> Restart to update
        </button>
      )}
      {update?.phase === 'downloading' && (
        <button type="button" className="status-item" onClick={() => void setSide('settings')}>
          <Icon name="cloud-download" /> Updating {Math.round((update.progress ?? 0) * 100)}%
        </button>
      )}
      {settings.performance_hud && stats && <PerfHud stats={stats} cpu={cpu} />}
      <button type="button" className="status-item" data-tip="Keyboard shortcuts" data-keys="Ctrl+/" onClick={() => openOverlay({ kind: 'shortcuts' })}>
        <Icon name="keyboard" />
      </button>
      <button
        type="button"
        className="status-item"
        data-tip="About Graysense"
        onClick={() =>
          void setSide('settings').then(() => window.setTimeout(() => document.getElementById('settings-updates')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 90))
        }
      >
        v{app.version}
      </button>
    </footer>
  );
}
