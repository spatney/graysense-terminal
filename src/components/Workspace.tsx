import { Activity, Suspense, memo, useMemo, useRef } from 'react';
import { focusBay } from '../lib/api';
import { pageOf, topBays } from '../lib/bays';
import { useDrag, useRowDrag } from '../lib/drag';
import { useFileDrag } from '../lib/drop';
import { DRAWER_MIN, useUi } from '../lib/store';
import type { BayDto, BayId } from '../lib/types';
import { appDistance } from '../remote/viewport';
import { AgentBay } from './agent/AgentBay';
import { Hero } from './agent/Hero';
import { TerminalBay } from './lazy';
import { Page } from './Page';
import type { PaneMode } from './panes';
import { Boundary, Icon } from './ui';

const NONE: BayId[] = [];

function DropHint({ bay }: { bay: BayDto }) {
  const files = useFileDrag((s) => (s.over === bay.id ? s.count : 0));
  const mission = useDrag((s) => (s.mission?.overBay === bay.id ? s.mission : null));
  if (!files && !mission) return null;
  const busy = bay.agent?.status.busy && !bay.agent.deferred;
  const label = mission
    ? bay.kind === 'agent'
      ? busy
        ? 'Busy: drop it on an idle agent'
        : 'Delegate to this agent'
      : 'Missions go to agents'
    : bay.kind === 'agent'
      ? `Attach ${files === 1 ? 'file' : `${files} files`}`
      : 'Paste path into terminal';
  return (
    <div className={`bay-drop${mission && (busy || bay.kind !== 'agent') ? ' no' : ''}`}>
      <div>
        <Icon name={mission ? (busy ? 'watch' : bay.kind === 'agent' ? 'rocket' : 'circle-slash') : bay.kind === 'agent' ? 'attach' : 'terminal'} />
        {label}
      </div>
    </div>
  );
}

/** A sidebar row dragged over the sessions: it opens beside the one in front. */
function SplitDropHint() {
  const beside = useRowDrag((s) => s.beside);
  const title = useUi((s) => (beside == null ? null : (s.bays.find((b) => b.id === beside)?.title ?? null)));
  if (title == null) return null;
  return (
    <div className="split-drop" aria-hidden>
      <div>
        <Icon name="split-horizontal" /> Open “{title}” to the side
      </div>
    </div>
  );
}

/** The drawer's top edge: drag to make the terminal taller or shorter, leaving the conversation room. */
function DrawerResize({ owner }: { owner: BayId }) {
  const start = useRef<{ y: number; h: number; max: number } | null>(null);
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.classList.add('dragging');
    const cell = document.querySelector<HTMLElement>(`[data-bay-drop="${owner}"]`)?.offsetHeight ?? window.innerHeight;
    start.current = { y: e.clientY, h: useUi.getState().drawerHeight, max: Math.max(DRAWER_MIN, cell - 220) };
  };
  const move = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    useUi.setState({ drawerHeight: Math.round(Math.min(s.max, Math.max(DRAWER_MIN, s.h - appDistance(e.clientY - s.y)))) });
  };
  const up = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    start.current = null;
    e.currentTarget.classList.remove('dragging');
    localStorage.setItem('gs-drawer-h', String(useUi.getState().drawerHeight));
  };
  return <div className="drawer-resize" role="separator" aria-orientation="horizontal" aria-label="Resize the terminal" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />;
}

interface Place {
  col: number;
  row: number;
  span: number;
}

/**
 * One bay in the grid. A session's own terminal sits in its session's cell, over the room the
 * session leaves it (`drawer`: its drawer is open; how tall is the grid's `--drawer-h`). Every bay
 * stays mounted where it is in the list (a terminal mounting again starts its shell again), so one
 * moving from a drawer to a place of its own keeps its shell. Renders again only when its bay, or
 * where it sits, changes.
 */
const BayFrame = memo(function BayFrame({ bay, focused, hidden, col, row, span, drawer, pane }: { bay: BayDto; focused: boolean; hidden: boolean; col: number; row: number; span: number; drawer: boolean; pane: PaneMode }) {
  const owned = bay.owner != null;
  const style: React.CSSProperties = {
    viewTransitionName: hidden ? undefined : `bay-${bay.id}`,
    gridColumn: col ? `${col} / span ${span}` : undefined,
    gridRow: row ? String(row) : undefined,
  };
  return (
    <div
      className={`bay${focused ? ' focused' : ''}${hidden ? ' hidden' : ''}${owned ? ' drawer' : ''}${drawer ? ' has-drawer' : ''}`}
      style={style}
      data-bay-drop={bay.id}
      onPointerDownCapture={() => {
        // A session's terminal is part of its session.
        const front = bay.owner ?? bay.id;
        if (useUi.getState().app?.focused !== front) void focusBay(front);
      }}
    >
      <Boundary label={bay.kind === 'agent' ? 'This session' : 'This terminal'}>
        {bay.kind === 'agent' ? (
          // A session out of sight keeps its state, but its updates wait (React renders them when there's time).
          <Activity mode={hidden ? 'hidden' : 'visible'}>
            <AgentBay bay={bay} visible={!hidden} pane={pane} />
          </Activity>
        ) : (
          <Suspense fallback={null}>
            <TerminalBay bay={bay} visible={!hidden} focused={focused} pane={pane} />
          </Suspense>
        )}
      </Boundary>
      {owned && !hidden && <DrawerResize owner={bay.owner!} />}
      <DropHint bay={bay} />
    </div>
  );
});

/**
 * What shows: while one of a comparison's sessions is in front, the comparison side by side; while
 * one of the side-by-side view's sessions is in front (not maximized), all of them; otherwise the
 * one in front. A session's own terminal shows in its drawer, never as a pane. Maximized is only
 * ever one pane of the side-by-side view.
 */
export function shownBays(bays: BayDto[], current: BayDto, split: BayId[], maximized: boolean): { visible: BayDto[]; comparing: boolean } {
  const top = topBays(bays);
  const zoomed = maximized && split.includes(current.id);
  const group = current.agent?.compare;
  const compared = group != null && !zoomed ? top.filter((b) => b.agent?.compare === group) : [];
  if (compared.length > 1) return { visible: compared, comparing: true };
  if (!zoomed && split.includes(current.id)) {
    const panes = split.map((id) => top.find((b) => b.id === id)).filter((b): b is BayDto => b != null);
    if (panes.length > 1) return { visible: panes, comparing: false };
  }
  return { visible: [current], comparing: false };
}

export function Workspace() {
  const bays = useUi((s) => s.bays);
  const focused = useUi((s) => s.app?.focused ?? null);
  const maximized = useUi((s) => s.app?.maximized ?? false);
  const split = useUi((s) => s.app?.split ?? NONE);
  const layout = useUi((s) => s.settings?.layout ?? 'grid');
  const page = useUi((s) => pageOf(s.settings?.side_panel));
  const drawers = useUi((s) => s.drawer);
  const drawerH = useUi((s) => s.drawerHeight);
  const top = useMemo(() => topBays(bays), [bays]);
  if (!top.length) {
    return (
      <>
        <Page />
        {!page && <Welcome />}
      </>
    );
  }
  const current = top.find((b) => b.id === focused) ?? top[0];
  const { visible, comparing } = shownBays(bays, current, split, maximized);
  const n = visible.length;
  let cols = 1;
  let rows = 1;
  if (comparing || layout === 'columns') cols = n;
  else if (layout === 'rows') rows = n;
  else {
    cols = Math.ceil(Math.sqrt(n));
    rows = Math.ceil(n / cols);
  }
  // Automatic: the last pane takes up its row's empty cells.
  const spare = layout === 'columns' || layout === 'rows' || comparing ? 0 : cols * rows - n;
  const place = new Map<BayId, Place>(visible.map((b, i) => [b.id, { col: (i % cols) + 1, row: Math.floor(i / cols) + 1, span: i === n - 1 ? spare + 1 : 1 }]));
  const owners = new Set(bays.map((b) => b.owner).filter((o) => o != null));
  const pane: PaneMode = comparing ? 'compare' : n > 1 ? 'split' : maximized && split.includes(current.id) ? 'zoomed' : 'single';
  return (
    <>
      <Page />
      <section
        className={`bays${n === 1 ? ' single' : ' split'}${page ? ' hidden' : ''}`}
        data-split-drop=""
        style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`, '--drawer-h': `${drawerH}px` } as React.CSSProperties}
      >
        {bays.map((b) => {
          // A session's own terminal shows in its session's cell while its drawer is open.
          const at = place.get(b.owner ?? b.id);
          const shown = !!at && !page && (b.owner == null || !!drawers[b.owner]);
          const drawer = b.owner == null && shown && !!drawers[b.id] && owners.has(b.id);
          return (
            <BayFrame
              key={b.id}
              bay={b}
              focused={b.owner == null && b.id === current.id}
              hidden={!shown}
              col={shown && at ? at.col : 0}
              row={shown && at ? at.row : 0}
              span={shown && at ? at.span : 1}
              drawer={drawer}
              pane={pane}
            />
          );
        })}
        <SplitDropHint />
      </section>
    </>
  );
}

/** No bays open: the home screen, a composer that starts a new session. */
function Welcome() {
  return (
    <section className="bays single">
      <div className="bay" data-bay-drop="">
        <Hero bay={null} />
      </div>
    </section>
  );
}
