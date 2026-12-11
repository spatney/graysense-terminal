import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachTo } from '../../lib/api';
import { InBay } from './bay';
import { DiffView, selectedDiffLines } from './DiffView';

vi.mock('../../lib/api', () => ({ act: vi.fn(), attachTo: vi.fn() }));

const DIFF = ['diff --git a/src/app.ts b/src/app.ts', '--- a/src/app.ts', '+++ b/src/app.ts', '@@ -1,4 +1,5 @@', ' line one', '-old two', '+new two', '+added three', ' line four', ' line five', ''].join('\n');

/** The last bit of text in a row's code. */
const textOf = (row: number) => {
  const cell = document.querySelectorAll('tr.diff-row .diff-code')[row];
  const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  while (walk.nextNode()) last = walk.currentNode;
  return last!;
};

const select = (from: Node, a: number, to: Node, b: number) => {
  const r = document.createRange();
  r.setStart(from, a);
  r.setEnd(to, b);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  return sel;
};

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
});

describe('attaching lines from a diff', () => {
  it('reads the changed file’s lines from a selection, leaving out removed lines and a row the drag only reached', () => {
    render(<DiffView diff={DIFF} cwd={'C:\\code'} />);
    const root = document.querySelector('.diff-view')!;
    // From the removed line to the middle of "line four": new lines 2–4.
    expect(selectedDiffLines(root, select(textOf(1), 1, textOf(4), 3))).toEqual({ file: 0, lines: [2, 4] });
    // Ending at the very start of "line five" leaves it out.
    const sign = document.querySelectorAll('tr.diff-row .diff-sign')[5].firstChild!;
    expect(selectedDiffLines(root, select(textOf(2), 0, sign, 0))).toEqual({ file: 0, lines: [2, 4] });
    // Only removed lines: nothing to attach.
    expect(selectedDiffLines(root, select(textOf(1), 0, textOf(1), 3))).toBeNull();
  });

  it('offers to attach them to the session’s message', () => {
    render(
      <InBay.Provider value={7}>
        <DiffView diff={DIFF} cwd={'C:\\code'} />
      </InBay.Provider>,
    );
    select(textOf(2), 0, textOf(3), 4);
    fireEvent.mouseUp(document.querySelector('.diff-view')!);
    fireEvent.click(screen.getByRole('button', { name: 'Attach lines 2–3' }));
    expect(attachTo).toHaveBeenCalledWith(7, 'C:\\code\\src\\app.ts', [2, 3]);
  });
});