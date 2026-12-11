import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { loadHighlighter } from '../lib/highlight';
import { Markdown } from './Markdown';

vi.mock('../lib/api', () => ({ openLink: vi.fn() }));

beforeAll(() => loadHighlighter());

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
});
