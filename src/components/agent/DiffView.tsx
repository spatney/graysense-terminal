import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { act, attachTo } from '../../lib/api';
import { type Lines as LineRange, linesText } from '../../lib/lines';
import { highlightLines, langOf, useHighlighter } from '../../lib/highlight';
import { Icon, copyText } from '../ui';
import { InBay } from './bay';
import { DIFF_PREVIEW as PREVIEW, parseUnifiedDiff, shownPath, type DiffFile, type DiffHunk } from './diff';

const STATUS: Record<DiffFile['status'], string | null> = { added: 'New file', deleted: 'Deleted', renamed: 'Renamed', modified: null };

/** Lines added and removed: "+12 −3". */
export function Stats({ added, removed }: { added?: number | null; removed?: number | null }) {
  if (!added && !removed) return null;
  return (
    <span className="diff-stats">
      {!!added && <span className="stat-add">+{added}</span>}
      {!!removed && <span className="stat-del">−{removed}</span>}
    </span>
  );
}

/** Each of a hunk's lines as highlighted HTML (null for plain text), read on its own side: the old file for a removed line, the new one otherwise. */
function useHunkHtml(hunk: DiffHunk, lang: string | undefined): (string | null)[] {
  const ready = useHighlighter();
  return useMemo(() => {
    if (!ready) return hunk.lines.map(() => null);
    const after = highlightLines(hunk.lines.filter((l) => l.kind === 'ctx' || l.kind === 'add').map((l) => l.text), lang);
    const before = highlightLines(hunk.lines.filter((l) => l.kind === 'del').map((l) => l.text), lang);
    let a = 0;
    let b = 0;
    return hunk.lines.map((l) => (l.kind === 'meta' ? null : l.kind === 'del' ? (before?.[b++] ?? null) : (after?.[a++] ?? null)));
  }, [hunk, lang, ready]);
}

function Hunk({ hunk, lang, limit }: { hunk: DiffHunk; lang: string | undefined; limit: number }) {
  const html = useHunkHtml(hunk, lang);
  return (
    <>
      <tr className="diff-hunk">
        <td className="diff-no" />
        <td className="diff-no" />
        <td className="diff-code">
          ⋯ Line {hunk.newStart || hunk.oldStart}
          {hunk.section && <span className="diff-hunk-section"> · {hunk.section}</span>}
        </td>
      </tr>
      {hunk.lines.slice(0, limit).map((l, i) =>
        l.kind === 'meta' ? (
          <tr key={i} className="diff-row meta">
            <td className="diff-no" />
            <td className="diff-no" />
            <td className="diff-code">{l.text}</td>
          </tr>
        ) : (
          <tr key={i} className={`diff-row ${l.kind}`} data-new={l.newNo ?? undefined}>
            <td className="diff-no">{l.oldNo}</td>
            <td className="diff-no">{l.newNo}</td>
            <td className="diff-code">
              <span className="diff-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
              {html[i] != null ? <span dangerouslySetInnerHTML={{ __html: html[i]! }} /> : l.text}
            </td>
          </tr>
        ),
      )}
    </>
  );
}

/** A diff that can't be read into files, line by line with its signs coloured. */
function Lines({ text }: { text: string }) {
  return (
    <div className="well">
      <div className="line-diff selectable">
        {text.split('\n').map((l, i) => (
          <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>
            {l || ' '}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The lines of the changed file a selection in a diff covers (removed lines have none there). */
export function selectedDiffLines(root: Element, sel: Selection | null): { file: number; lines: LineRange } | null {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  const rowOf = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('tr.diff-row') ?? null;
  const first = rowOf(r.startContainer);
  const last = rowOf(r.endContainer);
  const table = first?.closest<HTMLElement>('table.diff-table');
  if (!first || !last || !table || !root.contains(table) || last.closest('table') !== table) return null;
  const rows = Array.from(table.querySelectorAll<HTMLElement>('tr.diff-row'));
  const i = rows.indexOf(first);
  let j = rows.indexOf(last);
  // A drag that stops before a row's text (on its numbers, or just after its sign) leaves the row out.
  const code = last.querySelector('.diff-code');
  if (j > i && code) {
    const lead = document.createRange();
    lead.setStart(code, 0);
    if (code.contains(r.endContainer)) lead.setEnd(r.endContainer, r.endOffset);
    if (!code.contains(r.endContainer) || !lead.toString().slice(1)) j -= 1;
  }
  const nos = rows
    .slice(i, j + 1)
    .map((row) => Number(row.dataset.new))
    .filter((n) => n > 0);
  return nos.length ? { file: Number(table.dataset.file), lines: [Math.min(...nos), Math.max(...nos)] } : null;
}

interface DiffViewProps {
  diff: string;
  /** The session's folder: files in it show by their path in it. */
  cwd: string | null;
  /** The diff was cut short. */
  truncated?: boolean;
  /** How complete the diff is, for its foot (in place of the note that it was cut short). */
  note?: string;
  /** Offer to open each file; not while the change is only asked for. */
  openable?: boolean;
}

/** A unified diff, file by file, with line numbers, syntax colours and +/− signs. */
export const DiffView = memo(function DiffView({ diff, cwd, truncated, note, openable = true }: DiffViewProps) {
  const files = useMemo(() => parseUnifiedDiff(diff), [diff]);
  const [all, setAll] = useState(false);
  const [wrap, setWrap] = useState(false);
  // Lines picked out by selecting them, to attach to the session's message.
  const bay = useContext(InBay);
  const root = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<{ file: number; lines: LineRange } | null>(null);
  const pick = () => {
    if (bay != null && openable && root.current) setPicked(selectedDiffLines(root.current, window.getSelection()));
  };
  useEffect(() => {
    if (!picked) return;
    const check = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed || !root.current?.contains(s.anchorNode)) setPicked(null);
    };
    document.addEventListener('selectionchange', check);
    return () => document.removeEventListener('selectionchange', check);
  }, [picked]);
  if (!files.length) return <Lines text={diff} />;
  const total = files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0);
  let budget = all ? Number.POSITIVE_INFINITY : PREVIEW;
  const remark = note ?? (truncated ? (openable ? 'Diff shortened — open the file to see everything.' : "Diff shortened — the rest isn't shown.") : null);
  return (
    <div ref={root} className={`diff-view ${wrap ? 'wrap' : ''}`} onMouseUp={pick} onKeyUp={pick}>
      {files.map((f, fi) => {
        const p = shownPath(f.path, cwd);
        const status = STATUS[f.status];
        const lang = langOf(f.path);
        return (
          <div key={fi} className="diff-file">
            <div className="diff-file-head">
              {status && <span className={`diff-status ${f.status}`}>{status}</span>}
              {f.binary && <span className="diff-status">Binary</span>}
              <span className="diff-path" data-tip={p.full}>
                {p.dir && <span className="diff-dir">{p.dir}</span>}
                <span className="diff-base">{p.base}</span>
              </span>
              <Stats added={f.added} removed={f.removed} />
              <span className="grow" />
              {picked?.file === fi && bay != null && f.status !== 'deleted' && (
                <button
                  type="button"
                  className="btn sm"
                  // Keep the selection while clicking.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    void attachTo(bay, p.full, picked.lines);
                    window.getSelection()?.removeAllRanges();
                    setPicked(null);
                  }}
                >
                  <Icon name="attach" /> Attach lines {linesText(picked.lines)}
                </button>
              )}
              {openable && f.status !== 'deleted' && (
                <button type="button" className="icon-btn sm" data-tip={`Open ${p.base}`} aria-label={`Open ${p.base}`} onClick={() => void act({ type: 'openPath', path: p.full })}>
                  <Icon name="go-to-file" />
                </button>
              )}
            </div>
            {budget > 0 && f.hunks.length > 0 && (
              <div className="diff-scroll">
                <table className="diff-table" data-file={fi}>
                  <tbody>
                    {f.hunks.map((h, hi) => {
                      if (budget <= 0) return null;
                      const limit = Math.min(h.lines.length, budget);
                      budget -= limit;
                      return <Hunk key={hi} hunk={h} lang={lang} limit={limit} />;
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      })}
      <div className="diff-foot">
        {!all && total > PREVIEW && (
          <button type="button" className="link-btn" onClick={() => setAll(true)}>
            Show all {total} lines
          </button>
        )}
        {remark && <span className="diff-note">{remark}</span>}
        <span className="grow" />
        <button type="button" className={`icon-btn sm ${wrap ? 'active' : ''}`} aria-label="Wrap lines" data-tip={wrap ? "Don't wrap lines" : 'Wrap lines'} aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
          <Icon name="word-wrap" />
        </button>
        <button type="button" className="icon-btn sm" aria-label="Copy diff" data-tip="Copy diff" onClick={() => void copyText(diff, 'Diff copied')}>
          <Icon name="copy" />
        </button>
      </div>
    </div>
  );
});
