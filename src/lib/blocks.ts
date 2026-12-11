/** A line that opens or closes a code fence: its fence characters. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** A list item's marker. */
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/**
 * Markdown cut into its top-level blocks, at blank lines outside code fences, for rendering an
 * answer as it streams in: finished blocks keep their text, so only the last one renders again.
 *
 * A blank line only splits once the line after it is complete and starts a block of its own (it
 * isn't indented, which would continue a list item or be code, and isn't another list item, which
 * keeps a loose list in one piece). So a block never changes once later text arrives.
 */
export function splitBlocks(md: string): string[] {
  const lines = md.split('\n');
  const out: string[] = [];
  let start = 0;
  let content = false;
  let blank = false;
  let fence: { char: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const m = FENCE.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && !line.slice(m[0].length).trim()) fence = null;
      continue;
    }
    if (!line.trim()) {
      blank = true;
      continue;
    }
    // The last line has no newline yet: what it starts with can still change.
    const complete = i < lines.length - 1;
    if (blank && content && complete && !/^[ \t]/.test(line) && !LIST_ITEM.test(line)) {
      out.push(lines.slice(start, i).join('\n'));
      start = i;
    }
    blank = false;
    content = true;
    const m = FENCE.exec(line);
    if (m) fence = { char: m[1][0], len: m[1].length };
  }
  out.push(lines.slice(start).join('\n'));
  return out;
}
