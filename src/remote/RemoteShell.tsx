import '@xterm/xterm/css/xterm.css';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { TerminalKeys } from '../components/terminal/TerminalKeys';
import { usePalette } from '../components/ThemeProvider';
import { terminalTheme } from '../lib/theme';
import type { Client, Screen } from './relay';
import { followRemoteTerminal } from './terminalViewport';

export default function RemoteShell({ view, client }: { view: Extract<Screen, { kind: 'shell' }>; client: Client }) {
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const theme = usePalette();
  const [error, setError] = useState('');
  useEffect(() => {
    const term = new Terminal({
      allowProposedApi: true,
      scrollback: 50,
      fontSize: 13,
      cursorBlink: true,
      fontFamily: "'Graysense Terminal Symbols', 'Symbols Nerd Font Mono', Consolas, monospace",
      theme: terminalTheme(),
    });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.open(host.current!);
    terminal.current = term;
    const unwatch = followRemoteTerminal(term, host.current!.parentElement!);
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
      unwatch();
      terminal.current = null;
      term.dispose();
    };
  }, [client]);
  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    term.options.theme = terminalTheme();
    term.options.minimumContrastRatio = theme === 'paper' ? 4.5 : 1;
  }, [client, theme]);
  useEffect(() => {
    const term = terminal.current!;
    term.resize(view.cols, view.rows);
    // Reconstruct from the host's cells, not its raw PTY escape stream.
    term.write(`\x1bc${view.screen}`);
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
