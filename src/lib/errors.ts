import { duration } from './format';
import { native } from './platform';
import { useUi } from './store';

/** Enough to find out what went wrong, without filling the log. */
const MOST = 50;
const told = new Set<string>();

/** Put something that went wrong in the page in Graysense's log: nobody has its console open. */
export function report(where: string, error: unknown) {
  // `stack` starts with the message in Chromium.
  const text = `${where}: ${error instanceof Error ? (error.stack ?? String(error)) : String(error)}`;
  if (!native || told.size >= MOST || told.has(text)) return;
  told.add(text);
  void native.invoke('page_error', { text }).catch(() => {});
}

/** Busy for this long at once (ms), the page ignores clicks and keys. */
const STALLED_MS = 1000;

/** What there was to show: how much, never what it said. */
function load(): string {
  const s = useUi.getState();
  const here = s.bays.find((b) => b.id === s.app?.focused);
  const agents = s.bays.filter((b) => b.agent);
  const facts = [
    `${agents.length} sessions, ${agents.filter((b) => b.agent!.status.busy).length} working`,
    here?.agent && `${s.transcripts[here.id]?.length ?? 0} items in the one in front`,
    `${document.querySelectorAll('*').length} elements`,
    document.querySelector('.chat-find') && 'finding',
    s.overlay && `${s.overlay.kind} open`,
    document.hidden && 'hidden',
  ];
  return facts.filter(Boolean).join(', ');
}

function watchStalls() {
  if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('longtask')) return;
  // Some of the log is left for errors.
  let left = MOST / 2;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) if (e.duration >= STALLED_MS && left-- > 0) report('Stalled', `busy for ${duration(e.duration)}: ${load()}`);
  }).observe({ type: 'longtask', buffered: true });
}

export function installErrorLog() {
  watchStalls();
  window.addEventListener('error', (e) => {
    // The browser puts off some measuring to the next frame: nothing went wrong.
    if (!e.message.startsWith('ResizeObserver loop')) report('Uncaught', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => report('Unhandled', e.reason));
  document.addEventListener('securitypolicyviolation', (e) => report('Blocked', `${e.effectiveDirective} ${e.blockedURI}`));
}
