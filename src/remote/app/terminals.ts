import { SerializeAddon } from '@xterm/addon-serialize';
import type { Terminal } from '@xterm/xterm';
import { writeTerminal } from '../../lib/api';
import { randomId } from '../pairing';
import { shellControls, useTerminals } from '../terminals';
import type { AppCall, TerminalFrame } from './protocol';

/** One serializer per host PTY, shared by all connected browsers. */
function track(id: number, term: Terminal, changed: () => void) {
  const generation = randomId();
  const addon = new SerializeAddon();
  term.loadAddon(addon);
  let cached: TerminalFrame | undefined;
  const dirty = () => {
    cached = undefined;
    changed();
  };
  const listeners = [term.onWriteParsed(dirty), term.onResize(dirty), term.onScroll(dirty)];
  return {
    term,
    generation,
    frame() {
      return cached ??= {
        generation, name: shellControls.get(id)?.name ?? 'Terminal', cols: term.cols, rows: term.rows,
        screen: addon.serialize({ scrollback: 100 }),
      };
    },
    clear() {
      term.clear();
      dirty();
    },
    dispose() {
      listeners.forEach((l) => l.dispose());
      addon.dispose();
    },
  };
}

export function hostTerminals() {
  const live = new Map<number, ReturnType<typeof track>>();
  const exited = new Map<number, TerminalFrame>();
  return {
    watch(changed: () => void) {
      const refresh = () => {
        const current = useTerminals.getState();
        for (const [id, handle] of live) {
          if (current[id] === handle.term) continue;
          if (!current[id] && shellControls.has(id)) exited.set(id, { ...handle.frame(), exited: true });
          handle.dispose();
          live.delete(id);
        }
        for (const [key, term] of Object.entries(current)) {
          const id = Number(key);
          if (!term || live.has(id)) continue;
          exited.delete(id);
          live.set(id, track(id, term, changed));
        }
        for (const id of exited.keys()) if (!shellControls.has(id)) exited.delete(id);
        changed();
      };
      refresh();
      const off = useTerminals.subscribe(refresh);
      return () => {
        off();
        live.forEach((t) => t.dispose());
        live.clear();
        exited.clear();
      };
    },
    frame(id: number) {
      return live.get(id)?.frame() ?? exited.get(id);
    },
    async input({ bay, generation, op, data }: Extract<AppCall, { kind: 'terminal' }>) {
      if (!generation || generation !== this.frame(bay)?.generation) throw new Error('The terminal changed. Try again.');
      const handle = live.get(bay);
      const control = shellControls.get(bay);
      if (op === 'restart' && control) return control.restart();
      if (!handle || useTerminals.getState()[bay] !== handle.term) throw new Error('That terminal has ended.');
      if (op === 'clear') return handle.clear();
      if (op !== 'write' || typeof data !== 'string' || !data.length || data.length > 65536) throw new Error('Invalid terminal input.');
      return writeTerminal(bay, data);
    },
  };
}
