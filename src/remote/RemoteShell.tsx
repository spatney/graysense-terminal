import '@xterm/xterm/css/xterm.css';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { TerminalKeys } from '../components/terminal/TerminalKeys';
import type { Client, Screen } from './relay';

export default function RemoteShell({ view, client }: { view: Extract<Screen, { kind: 'shell' }>; client: Client }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const term = new Terminal({
      allowProposedApi: true,
      scrollback: 50,
      fontSize: 13,
      cursorBlink: true,
      fontFamily: 'Consolas, monospace',
      theme: { background: '#07090b', foreground: '#e1e8ec', cursor: '#68d8ff' },
    });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.open(host.current!);
    terminal.current = term;
    let sending = false;
    let buffer = '';
    term.onData(async (data) => {
      if (buffer.length + data.length > 8192) return setError('Input too long. Paste up to 8,192 characters at a time.');
      buffer += data;
      if (sending) return;
      sending = true;
      setError('');
      try {
        while (buffer && terminal.current === term) {
          const text = buffer;
          buffer = '';
          await client.send({ type: 'keys', text });
        }
      } catch (e) {
        buffer = '';
        setError(String(e));
      } finally {
        sending = false;
      }
    });
    term.attachCustomKeyEventHandler((e) => !(e.ctrlKey && (e.key === 'v' || (e.key === 'c' && term.hasSelection()))));
    term.focus();
    return () => {
      terminal.current = null;
      term.dispose();
    };
  }, [client]);
  useEffect(() => {
    const term = terminal.current!;
    term.resize(view.cols, view.rows);
    // Reconstruct from the host's cells, not its raw PTY escape stream. The
    // host owns the geometry; keep the cursor visible on small screens.
    term.write(`\x1bc${view.screen}`, () => {
      const viewport = host.current?.parentElement;
      const grid = term.element?.querySelector('.xterm-screen');
      if (!grid || !viewport) return;
      const x = grid.clientWidth * term.buffer.active.cursorX / term.cols;
      const y = grid.clientHeight * term.buffer.active.cursorY / term.rows;
      if (x < viewport.scrollLeft || x + 24 > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = x - viewport.clientWidth / 2;
      if (y < viewport.scrollTop || y + 32 > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = y - viewport.clientHeight + 48;
    });
  }, [view.cols, view.rows, view.screen, client]);
  return (
    <>
      <div className="remote-viewport" data-keep-escape="">
        <div ref={host} className="remote-terminal" />
      </div>
      {error && <div role="alert">{error}</div>}
      <TerminalKeys send={(text) => {
        terminal.current?.input(text);
        terminal.current?.focus();
      }} />
    </>
  );
}
