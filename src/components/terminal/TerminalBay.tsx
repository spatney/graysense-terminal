import { attachTerminal, invoke, native } from '../../lib/platform';
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { type IDecoration, type IMarker, Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { act, closeBay, closePane, detachShell, focusBay, maximizeBay, newShell, openLink, writeTerminal } from '../../lib/api';
import { topBays } from '../../lib/bays';
import { fillDraft, focusComposer, openOverlay, setDrawer, toast, useUi } from '../../lib/store';
import { registerTerminal, shellControls } from '../../remote/terminals';
import { followRemoteTerminal } from '../../remote/terminalViewport';
import { terminalTheme } from '../../lib/theme';
import { findPaths, fixMessage, fromTerminal, resolvePath } from '../../lib/terminal';
import type { BayDto, TerminalEvent, TerminalInfo } from '../../lib/types';
import { besideItem, type PaneMode, paneItems } from '../panes';
import { usePalette } from '../ThemeProvider';
import { Icon, type MenuItem, copyText, showMenu } from '../ui';
import { CopyLocation } from './CopyLocation';
import { TerminalKeys } from './TerminalKeys';

const HIGH_WATER = 256 * 1024;
const LOW_WATER = 32 * 1024;
/** Terminals drawing with the GPU, the most recently seen last. The browser keeps only so many GPU
 * contexts (about 16) and drops the oldest past that, seen or not; past this many, hidden
 * terminals give theirs up first (and draw without the GPU until they're seen again). */
const WEBGL_MAX = 8;
const drawing: Session[] = [];
/** Commands remembered per terminal (their marks), the oldest dropped past this. */
const MARKS_MAX = 500;
/** Whether paths named in output are files, folders or not there (checked once). */
const kinds = new Map<string, 'file' | 'dir' | null>();

/** A command the shell marked (shell integration): its prompt, where its input starts, and how it ended. */
interface CommandMark {
  prompt: IMarker;
  input?: IMarker;
  /** The column its input starts at. */
  col?: number;
  end?: IMarker;
  /** Its exit code; null when the shell doesn't say, or it was stopped. */
  exit?: number | null;
  /** Ctrl+C was pressed while it ran. */
  stopped?: boolean;
  deco?: IDecoration;
}

/** A finished command: what was typed, what it printed and how it ended. */
export interface Finished {
  text: string;
  output: string;
  exit: number | null;
}
// Cascadia first; the Nerd Fonts after it supply the icons prompts like oh-my-posh and Starship draw
// (fallback is per glyph, so only the icons come from them).
const FONT =
  "'Cascadia Code', 'Cascadia Mono', 'CaskaydiaCove Nerd Font Mono', 'CaskaydiaMono Nerd Font Mono', 'Cascadia Code NF', 'Cascadia Mono NF', 'MesloLGM Nerd Font Mono', 'MesloLGS Nerd Font Mono', 'JetBrainsMono Nerd Font Mono', 'FiraCode Nerd Font Mono', 'Hack Nerd Font Mono', 'Symbols Nerd Font Mono', Consolas, 'Courier New', monospace";

/** One shell in a pseudoterminal, shown with xterm.js. */
class Session {
  term: Terminal;
  fit = new FitAddon();
  search = new SearchAddon({ highlightLimit: 1000 });
  private webgl: WebglAddon | null = null;
  private running = false;
  private pending = 0;
  private paused = false;
  private outbox = '';
  private sending = false;
  private resizeTimer = 0;
  private generation = 0;
  private unregister?: () => void;
  private hidden = false;
  disposed = false;
  /** In a session's drawer: Ctrl+J (show or hide it) goes to the app. */
  drawer = false;
  onStart: (info: TerminalInfo) => void = () => {};
  onExit: (code: number | null) => void = () => {};
  onTitle: (title: string) => void = () => {};
  /** The shell moved to another folder (shell integration). */
  onCwd: (dir: string) => void = () => {};
  /** A command finished (shell integration). */
  onCommand: (done: Finished) => void = () => {};
  /** Enter was pressed: on to something else. */
  onEnter: () => void = () => {};
  private marks: CommandMark[] = [];
  /** The folder the shell is in, as it last said. */
  cwd: string;

  constructor(
    readonly bay: number,
    host: HTMLElement,
    fontSize: number,
    blink: boolean,
    cwd: string,
  ) {
    this.cwd = cwd;
    const light = document.documentElement.dataset.theme === 'paper';
    this.term = new Terminal({
      allowProposedApi: true,
      fontFamily: native ? FONT : `'Graysense Terminal Symbols', ${FONT}`,
      fontSize,
      lineHeight: 1.2,
      cursorBlink: blink,
      cursorStyle: 'bar',
      cursorWidth: 2,
      scrollback: 10_000,
      minimumContrastRatio: light ? 4.5 : 1,
      theme: terminalTheme(),
      drawBoldTextInBrightColors: false,
      // Where commands were run, red for those that failed (shell integration).
      overviewRuler: { width: 8 },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    this.term.loadAddon(new WebLinksAddon((e, uri) => (e.ctrlKey ? openLink(uri) : undefined)));
    this.term.open(host);
    this.useWebgl();
    this.term.onData((d) => this.input(d));
    this.term.onTitleChange((t) => this.onTitle(t));
    this.term.onResize(({ cols, rows }) => this.resized(cols, rows));
    this.term.attachCustomKeyEventHandler((e) => this.key(e));
    // Shell integration: the folder (OSC 9;9, or 7 as a file URL) and each command's marks (OSC 133).
    this.term.parser.registerOscHandler(9, (data) => {
      if (!data.startsWith('9;')) return false;
      this.movedTo(data.slice(2).replace(/^"(.*)"$/, '$1'));
      return true;
    });
    this.term.parser.registerOscHandler(7, (data) => {
      const m = /^file:\/\/[^/]*\/(.*)$/.exec(data);
      if (m) this.movedTo(decodeURIComponent(m[1]).replace(/\//g, '\\'));
      return true;
    });
    this.term.parser.registerOscHandler(133, (data) => this.mark(data));
    this.term.registerLinkProvider({ provideLinks: (y, done) => void this.fileLinks(y).then(done, () => done(undefined)) });
  }

  private movedTo(dir: string) {
    if (!dir || dir === this.cwd) return;
    this.cwd = dir;
    this.onCwd(dir);
  }

  /** OSC 133: A a prompt starts, B its input, D the command ended (with its exit code when the shell says). */
  private mark(data: string): boolean {
    const [kind, code] = data.split(';');
    const last = this.marks[this.marks.length - 1];
    if (kind === 'A') {
      // A shell that doesn't say how commands end (Command Prompt): the next prompt ends one.
      if (last?.input && !last.end) this.ended(last, null);
      this.marks.push({ prompt: this.term.registerMarker(0) });
      if (this.marks.length > MARKS_MAX) this.marks.shift()?.deco?.dispose();
    } else if (kind === 'B' && last && !last.input) {
      last.input = this.term.registerMarker(0);
      last.col = this.term.buffer.active.cursorX;
    } else if (kind === 'D' && last?.input && !last.end) {
      this.ended(last, code ? Number(code) : null);
    }
    return true;
  }

  private ended(m: CommandMark, code: number | null) {
    // Stopping a command isn't it failing. PowerShell says so too, except of programs that read the keys themselves.
    const exit = m.stopped ? null : code;
    m.end = this.term.registerMarker(0);
    m.exit = exit;
    const text = this.typed(m);
    // An empty line, or Ctrl+C.
    if (!text) return;
    const failed = exit != null && exit !== 0;
    m.deco = this.term.registerDecoration({ marker: m.input!, overviewRulerOptions: { color: failed ? '#e5534b' : '#8b949e', position: 'full' } });
    this.onCommand({ text, output: this.printed(m), exit });
  }

  /** What was typed for a command: its first line, or of several run as a block (see `typed` in shells.rs), the first in it. */
  private typed(m: CommandMark): string {
    if (!m.input || m.input.line < 0) return '';
    const line = (y: number, from: number) => this.term.buffer.active.getLine(y)?.translateToString(true, from).trim() ?? '';
    const first = line(m.input.line, m.col ?? 0);
    return first === 'if ($true) {' ? `${line(m.input.line + 1, 0).replace(/^>+ /, '')} …` : first;
  }

  /** What a command printed (wrapped lines joined), at most `max` lines from its end. */
  private printed(m: CommandMark, max = 400): string {
    if (!m.input || !m.end || m.input.line < 0 || m.end.line < 0) return '';
    const buf = this.term.buffer.active;
    const lines: string[] = [];
    for (let y = Math.max(m.input.line + 1, m.end.line - max); y < m.end.line; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
      else lines.push(text);
    }
    return lines.join('\n').replace(/\s+$/, '');
  }

  /** The last command that finished, if the shell marks them. */
  lastCommand(): Finished | null {
    for (let i = this.marks.length - 1; i >= 0; i--) {
      const m = this.marks[i];
      const text = m.end ? this.typed(m) : '';
      if (text) return { text, output: this.printed(m), exit: m.exit ?? null };
    }
    return null;
  }

  /** Scroll to the previous or next command's prompt (Ctrl+↑/↓). */
  private jump(by: -1 | 1) {
    const top = this.term.buffer.active.viewportY;
    const lines = this.marks.map((m) => m.prompt.line).filter((l) => l >= 0);
    const to = by < 0 ? lines.filter((l) => l < top).pop() : lines.find((l) => l > top);
    if (to != null) this.term.scrollToLine(to);
    else if (by > 0) this.term.scrollToBottom();
  }

  /** Files named on buffer line `y` (1-based) that are there, as links (Ctrl+click opens them in VS Code). */
  private async fileLinks(y: number) {
    const text = this.term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
    const refs = findPaths(text).map((r) => ({ ...r, full: resolvePath(r.path, this.cwd, useUi.getState().app?.home) }));
    const unknown = [...new Set(refs.map((r) => r.full).filter((p) => !kinds.has(p)))];
    if (unknown.length) {
      const got = await invoke<('file' | 'dir' | null)[]>('path_kinds', { paths: unknown });
      unknown.forEach((p, i) => kinds.set(p, got[i] ?? null));
    }
    const links = refs
      .filter((r) => kinds.get(r.full) === 'file')
      .map((r) => ({
        text: r.text,
        range: { start: { x: r.index + 1, y }, end: { x: r.index + r.text.length, y } },
        activate: (e: MouseEvent) => {
          if (e.ctrlKey) void act({ type: 'openInVsCode', path: r.full, ...(r.line ? { line: r.line } : {}) });
        },
      }));
    return links.length ? links : undefined;
  }

  async start() {
    this.unregister?.();
    const gen = ++this.generation;
    this.running = false;
    if (!native) {
      // A second renderer, not a second PTY. Size and lifetime belong to the host.
      let attached = '';
      this.unregister = attachTerminal(this.bay, (frame) => {
        if (this.disposed || gen !== this.generation) return;
        if (frame.generation !== attached) {
          this.outbox = '';
          attached = frame.generation;
          this.onStart({ id: attached, shellId: 'remote', shellName: frame.name, cwd: this.cwd, pid: null, windowsBuild: null });
        }
        this.running = !frame.exited;
        this.term.resize(frame.cols, frame.rows);
        this.term.write(`\x1bc${frame.screen}`);
        if (frame.exited) this.onExit(null);
      });
      return;
    }
    this.fitNow();
    // In development React puts each terminal up twice. The one it takes down at once mustn't
    // start a shell: that would use up the command the terminal opens with.
    await Promise.resolve();
    if (gen !== this.generation || this.disposed) return;
    const channel = new native.Channel<TerminalEvent>();
    channel.onmessage = (ev) => {
      if (gen !== this.generation || this.disposed) return;
      if (ev.kind === 'output') this.output(ev.data);
      else if (ev.kind === 'entered') this.onEnter();
      else {
        this.unregister?.();
        this.generation++;
        this.running = false;
        this.onExit(ev.code);
      }
    };
    try {
      const info = await native.invoke<TerminalInfo>('terminal_spawn', { bay: this.bay, cols: this.term.cols, rows: this.term.rows, onEvent: channel });
      if (gen !== this.generation || this.disposed) return;
      if (info.windowsBuild) this.term.options.windowsPty = { backend: 'conpty', buildNumber: info.windowsBuild };
      this.onStart(info);
      this.running = true;
      if (info.shellId !== 'copilot-login') this.unregister = registerTerminal(this.bay, this.term, { name: info.shellName, restart: () => this.restart() });
      void this.send();
    } catch (e) {
      this.term.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
      this.onExit(null);
    }
  }

  restart() {
    if (!native) {
      void invoke('terminal_restart', { bay: this.bay }).catch((e) => toast('error', String(e)));
      return;
    }
    this.term.reset();
    void this.start();
  }

  private output(data: string) {
    const size = data.length;
    this.pending += size;
    this.term.write(data, () => {
      this.pending -= size;
      if (this.paused && this.pending <= LOW_WATER) {
        this.paused = false;
        void invoke('terminal_pause', { bay: this.bay, paused: false }).catch(() => {});
      }
    });
    if (!this.paused && this.pending > HIGH_WATER) {
      this.paused = true;
      void invoke('terminal_pause', { bay: this.bay, paused: true }).catch(() => {});
    }
  }

  input(data: string) {
    if (this.disposed) return;
    const last = this.marks.at(-1);
    if (last && !last.end && data.includes('\x03')) last.stopped = true;
    if (data.includes('\r')) this.onEnter();
    this.outbox += data;
    void this.send();
  }

  /** One write at a time, so keystrokes arrive in order; typed-ahead text waits for the shell. */
  private async send() {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.outbox && this.running) {
        const data = this.outbox;
        this.outbox = '';
        await writeTerminal(this.bay, data).catch((e) => {
          if (!native) {
            this.outbox = '';
            toast('error', String(e));
          }
        });
      }
    } finally {
      this.sending = false;
    }
  }

  private resized(cols: number, rows: number) {
    if (!native) return;
    window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      if (this.running) void invoke('terminal_resize', { bay: this.bay, cols, rows }).catch(() => {});
    }, 60);
  }

  watchSize(host: HTMLElement) {
    if (!native) return followRemoteTerminal(this.term, host);
    const ro = new ResizeObserver(() => this.fitNow());
    ro.observe(host);
    return () => ro.disconnect();
  }

  fitNow() {
    if (!native) return;
    try {
      const el = this.term.element;
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) this.fit.fit();
    } catch {
      /* not laid out yet */
    }
  }

  copy() {
    const text = this.term.getSelection();
    if (text) void navigator.clipboard.writeText(text).catch(() => {});
    this.term.clearSelection();
  }

  paste() {
    void navigator.clipboard
      .readText()
      .then((t) => t && this.term.paste(t))
      .catch(() => {});
  }

  private key(e: KeyboardEvent): boolean {
    if (e.type !== 'keydown') return true;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.metaKey) {
      if (!e.altKey && k === 'c' && (e.shiftKey || this.term.hasSelection())) {
        e.preventDefault();
        this.copy();
        return false;
      }
      // The browser pastes and xterm.js types it from the paste event.
      if (!e.altKey && k === 'v') return false;
      if (!e.altKey && !e.shiftKey && k === 'f') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('gs-term-find', { detail: this.bay }));
        return false;
      }
      // App shortcuts reach the app.
      if (!e.altKey && e.shiftKey && /^[a-z]$/.test(k)) return false;
      if (!e.altKey && ['tab', '=', '+', '-', '0', ',', '/'].includes(k)) return false;
      if (e.altKey && /^[1-9]$/.test(e.key)) return false;
      if (this.drawer && !e.altKey && !e.shiftKey && k === 'j') return false;
      // Between commands, when the shell marks them.
      if (!e.altKey && !e.shiftKey && (k === 'arrowup' || k === 'arrowdown') && this.marks.length) {
        e.preventDefault();
        this.jump(k === 'arrowup' ? -1 : 1);
        return false;
      }
    }
    return true;
  }

  /** Draw with the GPU when a context is to be had: past the limit, the hidden terminal seen least recently gives its up. */
  private useWebgl() {
    // A desktop-sized grid on a high-DPI device can exceed the WebGL drawing buffer.
    // Render mirrored cells with xterm's DOM renderer, as in the single-session client.
    if (!native || this.webgl || this.disposed) return;
    try {
      const gl = new WebglAddon();
      gl.onContextLoss(() => this.dropWebgl());
      this.term.loadAddon(gl);
      this.webgl = gl;
    } catch {
      return;
    }
    drawing.push(this);
    while (drawing.length > WEBGL_MAX) {
      const spare = drawing.find((s) => s.hidden && s !== this);
      if (!spare) break;
      spare.dropWebgl();
    }
  }

  /** Draw without the GPU (xterm's DOM renderer). */
  private dropWebgl() {
    this.webgl?.dispose();
    this.webgl = null;
    const at = drawing.indexOf(this);
    if (at >= 0) drawing.splice(at, 1);
  }

  /** The bay was shown or hidden. */
  shown(visible: boolean) {
    this.hidden = !visible;
    if (!visible) return;
    const at = drawing.indexOf(this);
    if (at >= 0) drawing.push(...drawing.splice(at, 1));
    this.useWebgl();
  }

  dispose() {
    if (native) shellControls.delete(this.bay);
    this.unregister?.();
    this.disposed = true;
    this.generation++;
    window.clearTimeout(this.resizeTimer);
    this.dropWebgl();
    this.term.dispose();
  }
}

export function TerminalBay({ bay, visible, focused, pane = 'single' }: { bay: BayDto; visible: boolean; focused: boolean; pane?: PaneMode }) {
  const host = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  const [exit, setExit] = useState<{ code: number | null } | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const fontSize = useUi((s) => s.settings?.terminal_font_size ?? 13.5);
  const blink = useUi((s) => s.settings?.cursor_blink ?? true);
  const theme = usePalette();
  const focusAsk = useUi((s) => (s.termFocus?.bay === bay.id ? s.termFocus.n : 0));
  const [shellName, setShellName] = useState<string | null>(null);
  // The last command failed: offer to fix it.
  const [failed, setFailed] = useState<Finished | null>(null);
  const owner = bay.owner;

  useEffect(() => {
    if (!host.current) return;
    const st = useUi.getState().settings;
    const s = new Session(bay.id, host.current, st?.terminal_font_size ?? 13.5, st?.cursor_blink ?? true, bay.cwd);
    s.drawer = useUi.getState().bays.find((b) => b.id === bay.id)?.owner != null;
    session.current = s;
    let titleTimer = 0;
    let cwdTimer = 0;
    s.onCwd = (dir) => {
      window.clearTimeout(cwdTimer);
      cwdTimer = window.setTimeout(() => void act({ type: 'shellCwd', bay: bay.id, dir }), 300);
    };
    s.onCommand = (done) => {
      setFailed(done.exit ? done : null);
      window.dispatchEvent(new CustomEvent('gs-terminal-command', { detail: s.cwd }));
    };
    s.onEnter = () => setFailed(null);
    let signingIn = false;
    s.onStart = ({ shellId, shellName }) => {
      signingIn = shellId === 'copilot-login';
      setExit(null);
      setShellName(shellName);
    };
    s.onExit = (code) => {
      setExit({ code });
      if (signingIn && code === 0 && useUi.getState().app?.setup?.kind === 'signedOut') void act({ type: 'clientRetry' });
    };
    s.onTitle = (t) => {
      window.clearTimeout(titleTimer);
      titleTimer = window.setTimeout(() => void act({ type: 'shellTitle', bay: bay.id, title: t }), 300);
    };
    const unwatch = s.watchSize(host.current);
    void s.start();
    return () => {
      unwatch();
      window.clearTimeout(titleTimer);
      window.clearTimeout(cwdTimer);
      s.dispose();
      session.current = null;
    };
  }, [bay.id, bay.shell]);

  useEffect(() => {
    const s = session.current;
    if (!s) return;
    s.term.options.fontSize = fontSize;
    s.term.options.cursorBlink = blink;
    s.fitNow();
  }, [fontSize, blink]);

  useEffect(() => {
    const s = session.current;
    if (!s) return;
    s.term.options.theme = terminalTheme();
    s.term.options.minimumContrastRatio = theme === 'paper' ? 4.5 : 1;
  }, [theme]);

  useEffect(() => {
    const s = session.current;
    s?.shown(visible);
    if (!visible) return;
    requestAnimationFrame(() => {
      s?.fitNow();
      if (focused) s?.term.focus();
    });
  }, [visible, focused]);

  useEffect(() => {
    if (session.current) session.current.drawer = owner != null;
  }, [owner]);

  // When Git finishes making a copy the drawer arrives after the request, without a focus id.
  useEffect(() => {
    const ui = useUi.getState();
    if (owner != null && ui.drawer[owner] && ui.app?.focused === owner) session.current?.term.focus();
  }, [owner]);

  // Asked to take the keyboard (Ctrl+J, a terminal opened or popped out): once it's on screen.
  useEffect(() => {
    if (!focusAsk || !visible) return;
    const f = requestAnimationFrame(() => {
      session.current?.fitNow();
      session.current?.term.focus();
      useUi.setState((s) => (s.termFocus?.n === focusAsk ? { termFocus: null } : {}));
    });
    return () => cancelAnimationFrame(f);
  }, [focusAsk, visible]);

  useEffect(() => {
    const onFind = (e: Event) => {
      if ((e as CustomEvent).detail === bay.id) setFind('');
    };
    window.addEventListener('gs-term-find', onFind);
    return () => window.removeEventListener('gs-term-find', onFind);
  }, [bay.id]);

  const restart = () => {
    setExit(null);
    session.current?.restart();
    session.current?.term.focus();
  };

  /** Put `text` in an agent's message box: one that's open, or (`null`) a new one in this terminal's folder. */
  const giveTo = async (agent: number | null, text: string) => {
    const target = agent ?? (await act<number>({ type: 'newAgent', dir: session.current?.cwd ?? bay.cwd }));
    if (target == null) return;
    if (agent != null) void focusBay(agent);
    fillDraft(target, text);
  };
  /**
   * Send `text()` to an agent: in a session's drawer, to that session; otherwise a submenu of the
   * agents, and a new one here.
   */
  const sendTo = (label: string, text: () => string): MenuItem =>
    owner != null
      ? { label: `${label} this session`, icon: 'comment-discussion', onSelect: () => void giveTo(owner, text()) }
      : {
          label: `${label}…`,
          icon: 'comment-discussion',
          submenu: [
            ...topBays(useUi.getState().bays)
              .filter((b) => b.kind === 'agent')
              .map((b): MenuItem => ({ label: b.title, icon: 'comment-discussion', onSelect: () => void giveTo(b.id, text()) })),
            { sep: true },
            { label: 'New agent here', icon: 'add', onSelect: () => void giveTo(null, text()) },
          ],
        };
  const fix = (anchor: Element, done: Finished) => {
    const cwd = session.current?.cwd ?? bay.cwd;
    const message = () => fixMessage(done.text, done.output, done.exit ?? 1, cwd);
    if (owner != null) return void giveTo(owner, message());
    const item = sendTo('Fix with', message);
    if ('submenu' in item) showMenu(anchor, item.submenu, { alignRight: true });
  };

  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    const s = session.current;
    if (!s) return;
    const selection = s.term.getSelection();
    const last = s.lastCommand();
    const items: MenuItem[] = [
      { label: 'Copy', icon: 'copy', hint: 'Ctrl+C', disabled: !s.term.hasSelection(), onSelect: () => s.copy() },
      ...(selection.trim() ? [sendTo('Send selection to', () => fromTerminal(selection, s.cwd))] : []),
      ...(last
        ? [
            sendTo('Send the last command to', () => fromTerminal(`> ${last.text}\n${last.output}`, s.cwd)),
            { label: 'Copy the last output', icon: 'output', onSelect: () => void copyText(last.output, 'Output copied') },
          ]
        : []),
      { label: 'Paste', icon: 'clippy', hint: 'Ctrl+V', onSelect: () => s.paste() },
      { label: 'Select all', icon: 'list-selection', onSelect: () => s.term.selectAll() },
      { label: 'Find', icon: 'search', hint: 'Ctrl+F', onSelect: () => setFind('') },
      { label: 'Clear', icon: 'clear-all', onSelect: () => native ? s.term.clear() : void invoke('terminal_clear', { bay: bay.id }).catch((e) => toast('error', String(e))) },
      { sep: true },
      { label: 'Remote access…', icon: 'remote', onSelect: () => openOverlay({ kind: 'remote', bay: bay.id }) },
      { label: 'Restart shell', icon: 'debug-restart', onSelect: restart },
      ...(owner == null ? [{ label: 'Ask an agent here', icon: 'copilot', onSelect: () => void act({ type: 'newAgent', dir: s.cwd }) }] : []),
    ];
    showMenu(e, items);
  };

  /** A terminal of its own: its name opens what you can do with it. */
  const titleMenu = (anchor: Element, alignRight: boolean) =>
    showMenu(
      anchor,
      [
        { label: 'New terminal here', icon: 'add', onSelect: () => void newShell(session.current?.cwd ?? bay.cwd) },
        { label: 'Remote access…', icon: 'remote', onSelect: () => openOverlay({ kind: 'remote', bay: bay.id }) },
        { label: 'Restart shell', icon: 'debug-restart', onSelect: restart },
        { label: 'Reveal folder', icon: 'folder-opened', onSelect: () => void act({ type: 'revealPath', path: bay.cwd }) },
        ...besideItem(bay),
        { sep: true },
        ...paneItems(bay, pane),
        { label: 'Close', icon: 'close', hint: 'Ctrl+Shift+W', onSelect: () => void closeBay(bay.id) },
      ],
      { alignRight },
    );

  const runFind = (text: string, back = false) => {
    const s = session.current;
    if (!s || !text) return;
    if (back) s.search.findPrevious(text);
    else s.search.findNext(text);
  };
  const closeFind = () => {
    setFind(null);
    session.current?.search.clearDecorations();
    session.current?.term.focus();
  };

  // In the header, out of the way of what the command printed.
  const why = failed && `${failed.text} failed (exit ${failed.exit})`;
  const fixButton = failed && !exit && (
    <button type="button" className="icon-btn sm term-fix" data-tip={why} aria-label={`Fix with Copilot: ${why}`} onClick={(e) => fix(e.currentTarget, failed)}>
      <Icon name="sparkle" />
      <span className="sess-tool-label">Fix with Copilot</span>
    </button>
  );

  return (
    <>
      {owner != null ? (
        <div className="drawer-head">
          <span className="drawer-tab">
            <Icon name="terminal" /> Terminal{shellName ? ` · ${shellName}` : ''}
          </span>
          <CopyLocation bay={bay} />
          <button type="button" className="bay-crumb" data-tip={`${bay.cwd} · reveal`} onClick={() => void act({ type: 'revealPath', path: bay.cwd })}>
            <span className="ellipsis">{bay.folder}</span>
          </button>
          <span className="grow" />
          {fixButton}
          <button type="button" className="icon-btn sm" data-tip="Find" data-keys="Ctrl+F" aria-label="Find" onClick={() => setFind('')}>
            <Icon name="search" />
          </button>
          <button type="button" className="icon-btn sm" data-tip="Open as a terminal of its own" aria-label="Open as a terminal of its own" onClick={() => void detachShell(bay.id)}>
            <Icon name="link-external" />
          </button>
          <button
            type="button"
            className="icon-btn sm"
            data-tip="Hide"
            data-keys="Ctrl+J"
            aria-label="Hide the terminal"
            onClick={() => {
              setDrawer(owner, false);
              focusComposer(owner);
            }}
          >
            <Icon name="chevron-down" />
          </button>
          <button type="button" className="icon-btn sm" data-tip="Close the terminal" aria-label="Close the terminal" onClick={() => void act({ type: 'closeBay', bay: bay.id })}>
            <Icon name="close" />
          </button>
        </div>
      ) : (
        <header className="sess-head">
          <button type="button" className="sess-title" aria-label={`${bay.title}: terminal menu`} aria-haspopup="menu" onClick={(e) => titleMenu(e.currentTarget, false)}>
            <Icon name="terminal" className="sess-kind" />
            <span className="ellipsis">{bay.title}</span>
            <Icon name="chevron-down" />
          </button>
          <button type="button" className="bay-crumb" data-tip={`${bay.cwd} · reveal`} onClick={() => void act({ type: 'revealPath', path: bay.cwd })}>
            <Icon name="folder" /> <span className="ellipsis">{bay.folder}</span>
          </button>
          {shellName && shellName.toLowerCase() !== bay.title.toLowerCase() && <span className="badge">{shellName}</span>}
          <CopyLocation bay={bay} />
          <div className="sess-actions">
            {fixButton}
            <button type="button" className="icon-btn sm" data-tip="Find" data-keys="Ctrl+F" aria-label="Find" onClick={() => setFind('')}>
              <Icon name="search" />
            </button>
            <button type="button" className="icon-btn sm" data-tip="Restart shell" aria-label="Restart shell" onClick={restart}>
              <Icon name="debug-restart" />
            </button>
            <button type="button" className="icon-btn sm" data-tip="More" aria-label="More" aria-haspopup="menu" onClick={(e) => titleMenu(e.currentTarget, true)}>
              <Icon name="ellipsis" />
            </button>
            {pane === 'split' && (
              <button type="button" className="icon-btn sm" data-tip="Close this pane (the terminal stays open)" aria-label="Close this pane" onClick={() => void closePane(bay.id)}>
                <Icon name="close" />
              </button>
            )}
            {pane === 'zoomed' && (
              <button type="button" className="icon-btn sm" data-tip="Show side by side" data-keys="Ctrl+Shift+Enter" aria-label="Show side by side" onClick={() => void maximizeBay(bay.id)}>
                <Icon name="screen-normal" />
              </button>
            )}
          </div>
        </header>
      )}
      <div className="term" onContextMenu={menu} onMouseDown={() => session.current?.term.focus()}>
        <div className="term-host" ref={host} />
        {find != null && (
          <div className="term-find" onMouseDown={(e) => e.stopPropagation()}>
            <input
              className="input"
              autoFocus
              placeholder="Find"
              value={find}
              onChange={(e) => {
                setFind(e.target.value);
                runFind(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') runFind(find, e.shiftKey);
                if (e.key === 'Escape') closeFind();
              }}
            />
            <button type="button" className="icon-btn sm" aria-label="Previous" data-tip="Previous" onClick={() => runFind(find, true)}>
              <Icon name="arrow-up" />
            </button>
            <button type="button" className="icon-btn sm" aria-label="Next" data-tip="Next" onClick={() => runFind(find)}>
              <Icon name="arrow-down" />
            </button>
            <button type="button" className="icon-btn sm" aria-label="Close" onClick={closeFind}>
              <Icon name="close" />
            </button>
          </div>
        )}
        {exit && (
          <div className="term-exited">
            <span className="muted">{exit.code == null ? 'The shell ended.' : `The shell exited with code ${exit.code}.`}</span>
            <button type="button" className="btn sm primary" onClick={restart}>
              <Icon name="debug-restart" /> Restart
            </button>
            <button type="button" className="btn sm ghost" onClick={() => void act({ type: 'closeBay', bay: bay.id })}>
              Close
            </button>
          </div>
        )}
      </div>
      {!native && <TerminalKeys send={(data) => {
        session.current?.term.input(data);
        session.current?.term.focus();
      }} />}
    </>
  );
}
