import { lazy } from 'react';
import { loadHighlighter } from '../lib/highlight';

// What the first screen doesn't need loads on its own, after it: the window shows sooner, and
// all of it loads soon after in idle time, so opening any of it later is instant.
const load = {
  sessions: () => import('./panels/SessionsPanel'),
  missions: () => import('./panels/MissionsPanel'),
  memory: () => import('./panels/MemoryPanel'),
  mcp: () => import('./panels/McpPanel'),
  plugins: () => import('./panels/PluginsPanel'),
  settings: () => import('./panels/SettingsPanel'),
  terminal: () => import('./terminal/TerminalBay'),
  dock: () => import('./agent/Dock'),
  worktree: () => import('./agent/WorktreeDialog'),
};

export const SessionsPanel = lazy(() => load.sessions().then((m) => ({ default: m.SessionsPanel })));
export const MissionsPanel = lazy(() => load.missions().then((m) => ({ default: m.MissionsPanel })));
export const MissionDragGhost = lazy(() => load.missions().then((m) => ({ default: m.MissionDragGhost })));
export const MemoryPanel = lazy(() => load.memory().then((m) => ({ default: m.MemoryPanel })));
export const McpPanel = lazy(() => load.mcp().then((m) => ({ default: m.McpPanel })));
export const PluginsPanel = lazy(() => load.plugins().then((m) => ({ default: m.PluginsPanel })));
export const SettingsPanel = lazy(() => load.settings().then((m) => ({ default: m.SettingsPanel })));
export const TerminalBay = lazy(() => load.terminal().then((m) => ({ default: m.TerminalBay })));
export const Dock = lazy(() => load.dock().then((m) => ({ default: m.Dock })));
export const WorktreeDialog = lazy(() => load.worktree().then((m) => ({ default: m.WorktreeDialog })));

/** Load the rest of the app while nothing else is going on. */
export function preloadRest() {
  window.requestIdleCallback(
    () => {
      for (const l of Object.values(load)) void l().catch(() => {});
      void loadHighlighter();
    },
    { timeout: 4000 },
  );
}
