import { DOCK_WIDTH, type DockState, useUi } from './store';
import type { BayDto, BayId } from './types';

/** Side panels across restarts: the ones left open, and how wide the last one was made. */
const STORE = 'gs-docks';
const KEEP = 100;

interface SavedDocks {
  width: number;
  /** By session, the latest last. */
  open: Record<string, Pick<DockState, 'tab' | 'width'>>;
}

/** The session a panel belongs to, if it can be opened again. */
const sessionOf = (b: BayDto) => (b.agent?.resumable && !b.agent.incognito ? b.agent.sessionId : null);

/** What a panel can show again: a canvas or an app is there only while its session runs. */
function lasting(tab: string): string | null {
  if (tab.startsWith('agent:')) return 'agents';
  return ['agents', 'changes', 'files'].includes(tab) ? tab : null;
}

function load(): SavedDocks {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<SavedDocks> | null;
    const open = Object.entries(v?.open ?? {}).filter(([, d]) => typeof d?.tab === 'string' && Number.isFinite(d.width));
    return { width: Number.isFinite(v?.width) ? v!.width! : DOCK_WIDTH, open: Object.fromEntries(open) };
  } catch {
    return { width: DOCK_WIDTH, open: {} };
  }
}

let installed = false;

/** Keep which sessions have their side panel open, and open it again when they're back. */
export function installDocks() {
  if (installed) return;
  installed = true;
  let saved = load();
  let written = JSON.stringify(saved);
  const seen = new Set<BayId>();
  useUi.setState({ dockWidth: saved.width });

  useUi.subscribe((s, prev) => {
    if (!s.ready || (s.dock === prev.dock && s.bays === prev.bays && prev.ready)) return;
    const back: Record<BayId, DockState> = {};
    const open = { ...saved.open };
    let { width } = saved;
    for (const b of s.bays) {
      const session = sessionOf(b);
      const dock = s.dock[b.id];
      const before = prev.dock[b.id];
      if (before && dock && dock.width !== before.width) width = dock.width;
      if (!session) continue;
      const last = open[session];
      const first = !seen.has(b.id);
      seen.add(b.id);
      if (first && last && !dock) {
        back[b.id] = { open: true, ...last };
        continue;
      }
      delete open[session];
      const tab = dock?.open && lasting(dock.tab);
      if (tab) open[session] = { tab, width: dock.width };
    }
    saved = { width, open: Object.fromEntries(Object.entries(open).slice(-KEEP)) };
    const json = JSON.stringify(saved);
    if (json !== written) {
      written = json;
      try {
        localStorage.setItem(STORE, json);
      } catch {
        /* storage unavailable: the panels just aren't remembered */
      }
    }
    if (Object.keys(back).length || width !== s.dockWidth) useUi.setState((now) => ({ dock: { ...now.dock, ...back }, dockWidth: width }));
  });
}
