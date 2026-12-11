import { describe, expect, it } from 'vitest';
import { chipName, linesOf, quoteFor, selectedLinesIn, splitLines, withLines } from './lines';

describe('lines of a file', () => {
  it('ride after its path, the way tools name a place in a file', () => {
    expect(splitLines('C:\\code\\app.ts:12-30')).toEqual({ path: 'C:\\code\\app.ts', lines: [12, 30] });
    expect(splitLines('C:\\code\\app.ts:7')).toEqual({ path: 'C:\\code\\app.ts', lines: [7, 7] });
    for (const p of ['C:\\code\\app.ts', 'C:\\code\\app.ts:30-12', 'C:\\code\\app.ts:0', 'C:5']) expect(splitLines(p)).toEqual({ path: p, lines: null });
    expect(withLines('C:\\a.rs', [3, 9])).toBe('C:\\a.rs:3-9');
    expect(chipName('C:\\code\\app.ts:12-30')).toBe('app.ts:12–30');
    expect(chipName('C:\\code\\app.ts')).toBe('app.ts');
  });

  it('are counted from where a selection starts and ends', () => {
    const text = 'one\ntwo\nthree\nfour\n';
    expect(linesOf(text, 5, 10)).toEqual([2, 3]);
    // Selecting whole lines ends just past the last one's break.
    expect(linesOf(text, 4, 14)).toEqual([2, 3]);
    expect(linesOf(text, 10, 5)).toEqual([2, 3]);
  });

  it('come from a selection in highlighted code', () => {
    const pre = document.createElement('pre');
    pre.innerHTML = '<code><span>const a = 1;</span>\n<span>const b = 2;</span>\nconst c = 3;</code>';
    document.body.append(pre);
    const spans = pre.querySelectorAll('span');
    const r = document.createRange();
    r.setStart(spans[1].firstChild!, 6);
    r.setEnd(pre.querySelector('code')!.lastChild!, 5);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
    expect(selectedLinesIn(pre, sel)).toEqual([2, 3]);
    expect(selectedLinesIn(document.createElement('pre'), sel)).toBeNull();
    pre.remove();
  });
});

describe('quoting in a reply', () => {
  it('quotes prose and fences code, longer than any fence inside it', () => {
    expect(quoteFor('\nUse the cache.\n\nThen retry.\n', false)).toBe('> Use the cache.\n>\n> Then retry.');
    expect(quoteFor('npm ERR! missing script\n', true)).toBe('```\nnpm ERR! missing script\n```');
    expect(quoteFor('```js\nx\n```', true)).toBe('````\n```js\nx\n```\n````');
  });
});
