import { lazy } from 'react';
import { loadHighlighter } from '../lib/highlight';

// What the first screen doesn't need loads on its own, after it: the window shows sooner, and
// all of it loads soon after in idle time, so opening any of it later is instant.
const load = {
  missions: () => import('./panels/MissionsPanel'),
  memory: () => import('./panels/MemoryPanel'),
  customize: () => import('./panels/CustomizePage'),
  settings: () => import('./panels/SettingsPanel'),
  terminal: () => import('./terminal/TerminalBay'),
  dock: () => import('./agent/Dock'),
  worktree: () => import('./agent/WorktreeDialog'),
  copySetup: () => import('./agent/CopySetup'),
  copies: () => import('./ProjectCopies'),
};

export const MissionsPanel = lazy(() => load.missions().then((m) => ({ default: m.MissionsPanel })));
export const MissionDragGhost = lazy(() => load.missions().then((m) => ({ default: m.MissionDragGhost })));
export const MemoryPanel = lazy(() => load.memory().then((m) => ({ default: m.MemoryPanel })));
export const CustomizePage = lazy(() => load.customize().then((m) => ({ default: m.CustomizePage })));
export const SettingsPanel = lazy(() => load.settings().then((m) => ({ default: m.SettingsPanel })));
export const TerminalBay = lazy(() => load.terminal().then((m) => ({ default: m.TerminalBay })));
export const Dock = lazy(() => load.dock().then((m) => ({ default: m.Dock })));
export const WorktreeDialog = lazy(() => load.worktree().then((m) => ({ default: m.WorktreeDialog })));
export const CopySetupNotice = lazy(() => load.copySetup().then((m) => ({ default: m.CopySetupNotice })));
export const CopySetupDialog = lazy(() => load.copySetup().then((m) => ({ default: m.CopySetupDialog })));
export const ProjectCopies = lazy(() => load.copies().then((m) => ({ default: m.ProjectCopies })));

/** Load the rest of the app while nothing else is going on. */
export function preloadRest() {
  const queue = [load.terminal, load.dock, loadHighlighter, load.missions, load.memory, load.customize, load.settings, load.worktree, load.copySetup, load.copies];
  const next = () => {
    const chunk = queue.shift();
    if (!chunk) return;
    const preload = () => {
      void chunk().catch((error) => console.warn('Could not preload a view', error)).then(next);
    };
    if (window.requestIdleCallback) window.requestIdleCallback(preload, { timeout: 4000 });
    else window.setTimeout(preload, 150);
  };
  next();
}
