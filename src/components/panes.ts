import { closePane, maximizeBay, openBeside } from '../lib/api';
import { topBays } from '../lib/bays';
import { useUi } from '../lib/store';
import type { BayDto } from '../lib/types';
import type { MenuItem } from './ui';

/** How a bay shows: alone, as a pane of the side-by-side view, alone for now out of one (maximized), or as a copy in a comparison. */
export type PaneMode = 'single' | 'split' | 'zoomed' | 'compare';

/** A pane of the side-by-side view: maximize it (or show the others again), or close it. */
export function paneItems(bay: BayDto, pane: PaneMode): MenuItem[] {
  if (pane !== 'split' && pane !== 'zoomed') return [];
  return [
    pane === 'zoomed'
      ? { label: 'Show side by side', icon: 'screen-normal', hint: 'Ctrl+Shift+Enter', onSelect: () => void maximizeBay(bay.id) }
      : { label: 'Maximize', icon: 'screen-full', hint: 'Ctrl+Shift+Enter', onSelect: () => void maximizeBay(bay.id) },
    ...(pane === 'split' ? [{ label: 'Close this pane', icon: 'close', tip: 'It stays open in the sidebar', onSelect: () => void closePane(bay.id) }] : []),
  ];
}

/** Show another open session or terminal beside this one. */
export function besideItem(bay: BayDto): MenuItem[] {
  const others = topBays(useUi.getState().bays).filter((b) => b.id !== bay.id);
  if (!others.length) return [];
  return [{ label: 'Show beside this', icon: 'split-horizontal', submenu: others.map((o): MenuItem => ({ label: o.title, icon: o.kind === 'shell' ? 'terminal' : 'comment-discussion', onSelect: () => void openBeside(o.id) })) }];
}
