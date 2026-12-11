/** What terminals and agents pass each other: file references in output, and what goes in a message. */

/** A file named in terminal output, with the line (and column) it points at. */
export interface PathRef {
  /** As written. */
  text: string;
  /** Where it starts in the line (0-based). */
  index: number;
  path: string;
  line?: number;
  col?: number;
}

// `src\app.ts:12:5`, `C:\code\main.rs:10`, `./lib/x.py:3`, `Program.cs(12,5)`, `README.md`.
const PATH = /(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|~[\\/])?(?:[\w@$.+-]+[\\/])*[\w@$+-][\w@$.+-]*\.[A-Za-z][A-Za-z0-9]{0,9}(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))?/g;

/** The file references in a line of output. */
export function findPaths(line: string): PathRef[] {
  const out: PathRef[] = [];
  for (const m of line.matchAll(PATH)) {
    const text = m[0];
    const index = m.index ?? 0;
    // Part of a URL, or a word that only looks like a file (a version, a domain).
    if (/\w:\/\/\S*$/.test(line.slice(0, index)) || /^\d+(\.\d+)+$/.test(text)) continue;
    const path = text.replace(/(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))$/, '');
    const n = (s?: string) => (s ? Number(s) : undefined);
    out.push({ text, index, path, line: n(m[1] ?? m[3]), col: n(m[2] ?? m[4]) });
  }
  return out;
}

/** `path` as a full Windows path, relative ones from `cwd` (and `~` from `home`). */
export function resolvePath(path: string, cwd: string, home?: string | null): string {
  let p = path.replace(/\//g, '\\');
  if (/^~\\/.test(p) && home) p = home.replace(/[\\/]+$/, '') + p.slice(1);
  else if (!/^[A-Za-z]:\\|^\\\\/.test(p)) p = `${cwd.replace(/[\\/]+$/, '')}\\${p}`;
  const parts: string[] = [];
  for (const part of p.split('\\')) {
    if (part === '.' || (part === '' && parts.length)) continue;
    if (part === '..') parts.length > 1 && parts.pop();
    else parts.push(part);
  }
  return parts.join('\\');
}

/** Output in a fenced block that its own backticks can't close. */
export function fenced(text: string, lang = 'console'): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang}\n${text.replace(/\s+$/, '')}\n${fence}`;
}

/** The last `lines` lines of `text`. */
export function tail(text: string, lines: number): string {
  const all = text.split('\n');
  return all.length > lines ? all.slice(-lines).join('\n') : text;
}

/** A message asking an agent to fix a command that failed. */
export function fixMessage(command: string, output: string, exit: number, cwd: string): string {
  const shown = output.trim() ? `Here's the end of what it printed:\n\n${fenced(tail(output, 80))}\n\n` : '';
  return `\`${command}\` failed in ${cwd} (exit code ${exit}). ${shown}Find out why and fix it.`;
}

/** A message with text from a terminal (a selection, or a command and what it printed). */
export function fromTerminal(text: string, cwd: string): string {
  return `From the terminal in ${cwd}:\n\n${fenced(tail(text, 200))}\n\n`;
}
