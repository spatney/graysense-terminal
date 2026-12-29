import { useCallback, useEffect, useState } from 'react';
import { act, restartToUpdate, setSide, showSettings } from '../lib/api';
import { agoLong, bytes, hostName, plural } from '../lib/format';
import { web } from '../lib/platform';
import { showSyncSettings } from '../lib/nav';
import { type PagePerf, readPage, watchPage } from '../lib/perf';
import { quotaStatus, requestCount, resetLabel } from '../lib/quota';
import { openOverlay, useUi } from '../lib/store';
import type { AppDto, StatsDto, SyncDto, UpdateStatus } from '../lib/types';
import { Icon, Popover } from './ui';

/** Up to two letters for an account: "octo-cat" → "OC", "sapatney" → "SA". */
export function initials(login: string | null | undefined): string {
  const parts = (login ?? '').split(/[-_.\s]+/).filter(Boolean);
  const two = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] ?? '').slice(0, 2);
  return two.toUpperCase() || 'G';
}

/** What under the account wants a look: setup, a failed or waiting sync, an update to restart into. */
function wants(app: AppDto, sync: SyncDto | null, update: UpdateStatus | null): 'warn' | 'accent' | null {
  if (app.setup || app.client === 'failed' || sync?.pending || sync?.lastError) return 'warn';
  return update?.phase === 'ready' ? 'accent' : null;
}

/** The line under the account's name: what's wrong, else the premium allowance. */
function accountLine(app: AppDto): { text: string; warn: boolean } {
  if (app.setup) return { text: { missing: 'Copilot isn’t set up', signedOut: 'Sign in to Copilot', failed: 'Copilot unavailable' }[app.setup.kind], warn: true };
  if (app.client === 'failed') return { text: 'Copilot unavailable', warn: true };
  if (app.client !== 'ready') return { text: 'Starting Copilot…', warn: false };
  const q = app.quota;
  if (!q) return { text: 'Copilot', warn: false };
  if (q.unlimited) return { text: 'Unlimited premium requests', warn: false };
  const low = quotaStatus(q).low;
  if (q.entitlement > 0) {
    const left = Math.max(0, q.entitlement - q.used);
    if (left === 0 && q.overage > 0) return { text: `${requestCount(q.overage)} premium requests over`, warn: true };
    return { text: `${requestCount(left)} premium requests left`, warn: low };
  }
  return { text: `${Math.round(q.remainingPercent)}% of premium requests left`, warn: low };
}

function Avatar({ login, pip }: { login: string | null | undefined; pip: 'warn' | 'accent' | null }) {
  return (
    <span className="avatar" aria-hidden>
      {initials(login)}
      {pip && <span className={`pip ${pip}`} />}
    </span>
  );
}

/** The sidebar's foot: who Copilot works as, and a menu with the allowance, updates, sync, memory and Graysense itself. */
export function AccountButton({ compact = false }: { compact?: boolean }) {
  const app = useUi((s) => s.app);
  const sync = useUi((s) => s.sync);
  const update = useUi((s) => s.update);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setAnchor(null), []);
  if (!app) return null;
  const login = app.account?.login;
  const name = login ?? 'Copilot';
  const line = accountLine(app);
  const detail = line.text === name ? null : line.text;
  const pip = wants(app, sync, update);
  return (
    <>
      <button
        type="button"
        className={`${compact ? 'sb-icon' : 'sb-account'}${anchor ? ' open' : ''}`}
        aria-label="Account and Graysense"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        data-tip={anchor ? undefined : detail ? `${name} · ${detail}` : name}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <Avatar login={login} pip={pip} />
        {!compact && (
          <span className="sb-who">
            <b>{name}</b>
            {detail && <small className={line.warn ? 'warn' : undefined}>{detail}</small>}
          </span>
        )}
      </button>
      {anchor && <AccountMenu anchor={anchor} onClose={close} />}
    </>
  );
}

/** Up and Down step through the menu's rows. */
function arrowKeys(e: React.KeyboardEvent<HTMLDivElement>) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)'));
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  const down = e.key === 'ArrowDown';
  rows[at < 0 ? (down ? 0 : rows.length - 1) : (at + (down ? 1 : rows.length - 1)) % rows.length].focus();
}

function Item({ icon, label, status, accent, warn, hint, autoFocus, onClick }: { icon: string; label: string; status?: string | null; accent?: boolean; warn?: boolean; hint?: string; autoFocus?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="menu-item" data-autofocus={autoFocus || undefined} onClick={onClick}>
      <Icon name={icon} />
      <span className="ellipsis">{label}</span>
      {status && <span className={`menu-status${accent ? ' accent' : ''}${warn ? ' warn' : ''}`}>{status}</span>}
      {hint && <span className="hint">{hint}</span>}
    </button>
  );
}

function syncStatus(sync: SyncDto): { text: string; warn: boolean } {
  if (sync.busy) return { text: 'Syncing…', warn: false };
  if (sync.pending) return { text: 'Needs you', warn: true };
  if (sync.lastError) return { text: 'Failed', warn: true };
  return { text: sync.lastSync ? `Synced ${agoLong(sync.lastSync)}` : 'Not synced yet', warn: false };
}

function AccountMenu({ anchor, onClose }: { anchor: HTMLElement; onClose: () => void }) {
  const app = useUi((s) => s.app);
  const settings = useUi((s) => s.settings);
  const sync = useUi((s) => s.sync);
  const update = useUi((s) => s.update);
  const learning = useUi((s) => s.memory.learning);
  const sharing = useUi((s) => s.sharing);
  if (!app || !settings) return null;
  const run = (fn: () => unknown) => () => {
    onClose();
    void fn();
  };
  const q = app.quota;
  const qs = q ? quotaStatus(q) : null;
  const left = q && q.entitlement > 0 && !q.unlimited ? Math.max(0, q.entitlement - q.used) : null;
  const reset = q ? resetLabel(q.resetDate) : '';
  const memoryOn = settings['memory.enabled'];
  const s = sync?.repo ? syncStatus(sync) : null;
  const setupLabel = app.setup ? { missing: 'Set up Copilot', signedOut: 'Sign in to Copilot', failed: 'Copilot is unavailable' }[app.setup.kind] : null;
  return (
    <Popover anchor={anchor} onClose={onClose} label="Account and Graysense" className="acct-pop" onKeyDown={arrowKeys}>
      <div className="acct-head">
        <Avatar login={app.account?.login} pip={null} />
        <span className="sb-who">
          <b>{app.account?.login ?? 'Copilot'}</b>
          <small>{app.account ? `Copilot · ${hostName(app.account.host).replace(/^ on /, '') || 'github.com'}` : app.client === 'ready' ? 'The Copilot runtime is running' : 'Copilot'}</small>
        </span>
      </div>
      {setupLabel && <Item icon="warning" label={setupLabel} status="What to do" warn autoFocus onClick={run(() => openOverlay({ kind: 'setup' }))} />}
      {!app.setup && app.client === 'failed' && <Item icon="error" label="Copilot is unavailable" status={app.clientError ? 'Details' : null} warn onClick={run(() => openOverlay({ kind: 'setup' }))} />}
      {q && qs && (
        <div className={`acct-quota${qs.low ? ' low' : ''}`} data-tip={qs.tip}>
          <div className="acct-quota-row">
            <span>Premium requests</span>
            <b>{q.unlimited ? 'Unlimited' : left != null ? `${requestCount(left)} of ${requestCount(q.entitlement)} left` : qs.text}</b>
          </div>
          {!q.unlimited && (
            <span className={`ctx-meter${qs.low ? ' warn' : ''}`}>
              <i style={{ width: `${Math.max(2, Math.min(100, q.remainingPercent))}%` }} />
            </span>
          )}
          {(reset || q.overage > 0) && <span className="faint">{[q.overage > 0 ? `${requestCount(q.overage)} extra billed` : '', reset].filter(Boolean).join(' · ')}</span>}
        </div>
      )}
      <div className="menu-sep" />
      {update?.phase === 'ready' && <Item icon="cloud-download" label="Restart to update" status={update.nextVersion ? `${update.nextVersion} is ready` : 'Ready'} accent autoFocus={!setupLabel} onClick={run(restartToUpdate)} />}
      {update?.phase === 'downloading' && <Item icon="cloud-download" label="Downloading an update" status={`${Math.round((update.progress ?? 0) * 100)}%`} onClick={run(() => showSettings('updates'))} />}
      {s && sync && <Item icon={s.warn ? 'warning' : 'cloud'} label={sync.pending || sync.lastError ? 'GitHub sync' : 'Sync now'} status={s.text} warn={s.warn} onClick={run(() => (sync.pending || sync.lastError || sync.busy ? showSyncSettings() : act({ type: 'syncNow' })))} />}
      <Item icon="lightbulb-sparkle" label="Memory" status={memoryOn ? (learning > 0 ? 'On · learning' : 'On') : 'Off'} warn={!memoryOn} onClick={run(() => setSide('memory'))} />
      <Item icon="remote" label="Remote access" status={web ? 'Connected' : sharing ? sharing.paused ? 'Paused' : 'Sharing' : 'Share or connect'} warn={!!sharing} onClick={run(() => openOverlay({ kind: 'remote' }))} />
      <div className="menu-sep" />
      <Item icon="settings-gear" label="Settings" hint="Ctrl+," onClick={run(() => setSide('settings'))} />
      <Item icon="keyboard" label="Keyboard shortcuts" hint="Ctrl+/" onClick={run(() => openOverlay({ kind: 'shortcuts' }))} />
      <Item icon="megaphone" label={`What’s new in ${app.version}`} onClick={run(() => openOverlay({ kind: 'whatsNew', version: app.version }))} />
      <Item icon="info" label="About Graysense" status={app.version} onClick={run(() => showSettings('updates'))} />
    </Popover>
  );
}

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const w = 36;
  const h = 12;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - (Math.min(100, v) / 100) * (h - 1) - 0.5}`).join(' ');
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={pts} fill="none" stroke="var(--text-faint)" strokeWidth="1.2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Settings › Appearance › System stats: CPU and memory, and how the core and the page keep up. */
export function PerfLine() {
  const on = useUi((s) => s.settings?.performance_hud ?? false);
  const stats = useUi((s) => s.stats);
  const cpu = useUi((s) => s.cpuHistory);
  if (!on || !stats) return null;
  return <PerfHud stats={stats} cpu={cpu} />;
}

function PerfHud({ stats, cpu }: { stats: StatsDto; cpu: number[] }) {
  const [page, setPage] = useState<PagePerf | null>(null);
  useEffect(() => watchPage(), []);
  useEffect(() => setPage(readPage()), [stats]);
  const secs = Math.max(0.001, stats.windowMs / 1000);
  const rate = stats.updates / secs;
  const slow = stats.lockMaxMs > 100 || (stats.paintMaxMs ?? 0) > 250 || (page?.longTasks ?? 0) > 0;
  const tip = [
    `CPU ${stats.cpu.toFixed(0)}% · memory ${bytes(stats.memUsed)} of ${bytes(stats.memTotal)} · Graysense ${bytes(stats.appMem)}`,
    `Core: ${rate.toFixed(1)} updates/s, ${bytes(Math.round(stats.uiBytes / secs))}/s · slowest update ${stats.flushMaxMs.toFixed(1)} ms · busy for up to ${stats.lockMaxMs.toFixed(0)} ms at a time`,
    page ? `Page: slowest update applied in ${page.applyMax.toFixed(1)} ms${stats.paintMaxMs == null ? '' : `, on screen in ${stats.paintMaxMs.toFixed(0)} ms`} · ${plural(page.longTasks, 'long task')} (${page.longMs.toFixed(0)} ms) · ${plural(page.slowFrames, 'late frame')}` : null,
    page?.cadence ? `Frames: ${page.cadence.onTime}% on time at ~${page.cadence.hz} Hz · ${page.cadence.missed} missed` : null,
    page?.inputMax != null ? `Input to next frame: up to ${page.inputMax.toFixed(1)} ms` : null,
    page?.shifts != null ? `Layout: ${plural(page.shifts, 'unexpected shift')} · score ${page.shiftScore.toFixed(3)}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div className={`sb-perf${slow ? ' warn' : ''}`} data-tip={tip} data-live-tip="" aria-description={tip}>
      <Spark values={cpu} />
      <span>CPU {stats.cpu.toFixed(0)}%</span>
      <span>{bytes(stats.appMem)}</span>
      <span>{rate.toFixed(0)}/s</span>
    </div>
  );
}
