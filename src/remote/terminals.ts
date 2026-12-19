import type { Terminal } from '@xterm/xterm';
import { create } from 'zustand';

// A restarted shell in the same bay must never inherit a share.
export const useTerminals = create<Partial<Record<number, Terminal>>>(() => ({}));

export const shellControls = new Map<number, { name: string; restart: () => void }>();

export function registerTerminal(bay: number, terminal: Terminal, controls?: { name: string; restart: () => void }) {
  if (controls) shellControls.set(bay, controls);
  useTerminals.setState({ [bay]: terminal });
  return () => {
    const open = { ...useTerminals.getState() };
    if (open[bay] !== terminal) return;
    delete open[bay];
    useTerminals.setState(open, true);
  };
}
