import { baseName } from './format';

/** Lines of a file, 1-based and inclusive. */
export type Lines = [start: number, end: number];

/**
 * A file attached with some of its lines is written the way people and tools name a place in a
 * file: `C:\code\app.ts:12-30` (`:12` for one line). A Windows file name can't hold `:`, so a range
 * after the last one is lines.
 */
const RANGE = /^(.{3,}):(\d+)(?:-(\d+))?$/;

/** A path and the lines it picks out, if any. */
export function splitLines(path: string): { path: string; lines: Lines | null } {
  const m = RANGE.exec(path);
  if (m) {
    const start = Number(m[2]);
    const end = m[3] ? Number(m[3]) : start;
    if (start >= 1 && end >= start) return { path: m[1], lines: [start, end] };
  }
  return { path, lines: null };
}

/** `path` with `lines` after it. */
export function withLines(path: string, [start, end]: Lines): string {
  return start === end ? `${path}:${start}` : `${path}:${start}-${end}`;
}

/** How lines read: "12–30", or "12" for one. */
export function linesText([start, end]: Lines): string {
  return start === end ? `${start}` : `${start}–${end}`;
}

/** An attachment's name on its chip: "app.ts", or "app.ts:12–30" with some of its lines. */
export function chipName(path: string): string {
  const { path: file, lines } = splitLines(path);
  return lines ? `${baseName(file)}:${linesText(lines)}` : baseName(path);
}

/** The lines characters `from`–`to` of `text` take in; ending just past a line break doesn't take in the next line. */
export function linesOf(text: string, from: number, to: number): Lines {
  const [a, b] = from <= to ? [from, to] : [to, from];
  const end = b > a && text[b - 1] === '\n' ? b - 1 : b;
  const line = (at: number) => text.slice(0, at).split('\n').length;
  return [line(a), line(end)];
}

/** The lines of `el`'s text a selection inside it covers (null when it isn't all inside). */
export function selectedLinesIn(el: Element, sel: Selection | null): Lines | null {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return null;
  const offset = (node: Node, at: number) => {
    const upTo = document.createRange();
    upTo.setStart(el, 0);
    upTo.setEnd(node, at);
    return upTo.toString().length;
  };
  return linesOf(el.textContent ?? '', offset(r.startContainer, r.startOffset), offset(r.endContainer, r.endOffset));
}

/** Text picked out to reply to: prose as a quote, code or output as a fenced block. */
export function quoteFor(text: string, code: boolean): string {
  const t = text.replace(/^\n+/, '').replace(/\s+$/, '');
  if (code) {
    // A fence longer than any inside it.
    const fence = '`'.repeat(Math.max(3, ...Array.from(t.matchAll(/`{3,}/g), (m) => m[0].length + 1)));
    return `${fence}\n${t}\n${fence}`;
  }
  return t
    .split('\n')
    .map((l) => (l.trim() ? `> ${l}` : '>'))
    .join('\n');
}
