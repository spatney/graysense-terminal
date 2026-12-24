import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadHighlighter } from '../lib/highlight';
import { Markdown, MarkdownActions } from './Markdown';

vi.mock('../lib/api', () => ({ openLink: vi.fn() }));

beforeAll(() => loadHighlighter());
afterEach(cleanup);

const answer = `# Plan

First we **build** it.

- one

- two

\`\`\`ts
const a = 1;

const b = 2;
\`\`\`

| a | b |
| - | - |
| 1 | 2 |

That is all.`;

describe('an answer streaming in', () => {
  // Blocks rendered apart leave out the line breaks between them, which the page doesn't show.
  const html = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/>\s+</g, '><');

  it('renders block by block as it does whole', () => {
    expect(html(<Markdown text={answer} streaming />)).toBe(html(<Markdown text={answer} />));
  });

  it('leaves code plain in the block being written, and colors it once it is done', () => {
    expect(renderToStaticMarkup(<Markdown text={'Here:\n\n```ts\nconst a = 1;\n'} streaming />)).not.toContain('hljs-');
    expect(renderToStaticMarkup(<Markdown text={'Here:\n\n```ts\nconst a = 1;\n```\n\nAnd more.\n'} streaming />)).toContain('hljs-');
  });

  it('keeps selections and horizontal code position when the last block finishes', () => {
    const text = 'Example:\n\n```ts\nconst a = 1;\n```';
    const { container, rerender } = render(<Markdown text={text} streaming />);
    const pre = container.querySelector('pre')!;
    pre.scrollLeft = 42;
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(pre.querySelector('code')!);
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event('selectionchange'));
    rerender(<Markdown text={text} />);
    expect(container.querySelector('pre')).toBe(pre);
    expect(pre.scrollLeft).toBe(42);
    expect(selection.toString()).toBe('const a = 1;');
    selection.removeAllRanges();
    fireEvent(document, new Event('selectionchange'));
    expect(pre.querySelector('.hljs-keyword')?.textContent).toBe('const');
  });

  it('still resolves cross-block references on completion', () => {
    const text = 'See [docs][ref].\n\n[ref]: https://example.org\n';
    const { rerender } = render(<Markdown text={text} streaming />);
    rerender(<Markdown text={text} />);
    expect(screen.getByRole('link', { name: 'docs' }).getAttribute('href')).toBe('https://example.org');
  });
});

it('opens a link in the browser on a click of either kind, never in the window', () => {
  const openLink = vi.fn();
  render(
    <MarkdownActions.Provider value={{ openLink, copyText: vi.fn() }}>
      <Markdown text={'See [the docs](https://example.com/docs) or [this](javascript:alert(1)).'} />
    </MarkdownActions.Provider>,
  );
  const [link, ...others] = screen.getAllByRole('link');
  expect(others).toEqual([]);
  const middle = (button: number) => fireEvent(link, new MouseEvent('auxclick', { button, bubbles: true, cancelable: true }));
  expect([fireEvent.click(link), middle(1), middle(2)]).toEqual([false, false, true]);
  expect(openLink.mock.calls).toEqual([['https://example.com/docs'], ['https://example.com/docs']]);
});
