import { describe, expect, it } from 'vitest';
import { splitBlocks } from './blocks';

const sample = `# Plan

First we **build** it, then test it.

- install
- compile

- bundle, which splits
  the code into chunks

  and caches them

1. one
2. two

\`\`\`ts
const a = 1;

const b = 2;
\`\`\`

| Stage | Time |
| --- | --- |
| Build | 4 s |

    indented code

> a quote

That is all.
`;

describe('splitting markdown into blocks', () => {
  it('cuts at blank lines between blocks', () => {
    expect(splitBlocks('# Title\n\nFirst.\n\nSecond.\n')).toEqual(['# Title\n', 'First.\n', 'Second.\n']);
  });

  it('keeps code fences, loose lists and what continues a list item in one piece', () => {
    expect(splitBlocks('```py\na = 1\n\nb = 2\n```\n\nAfter.\n')).toEqual(['```py\na = 1\n\nb = 2\n```\n', 'After.\n']);
    expect(splitBlocks('- one\n\n- two\n\n  more about two\n\nDone.\n')).toEqual(['- one\n\n- two\n\n  more about two\n', 'Done.\n']);
    expect(splitBlocks('1. a\n\n2. b\n\nEnd.\n')).toEqual(['1. a\n\n2. b\n', 'End.\n']);
  });

  it('waits for the line after a blank one to be complete', () => {
    expect(splitBlocks('Para.\n\nNex')).toEqual(['Para.\n\nNex']);
    expect(splitBlocks('Para.\n\nNext\n')).toEqual(['Para.\n', 'Next\n']);
  });

  it('never changes a finished block as more text arrives, and loses nothing', () => {
    const final = splitBlocks(sample);
    // The paragraph goes with the lists after it, the indented code with the table.
    expect(final.length).toBe(6);
    for (let n = 0; n <= sample.length; n++) {
      const blocks = splitBlocks(sample.slice(0, n));
      expect(blocks.join('\n')).toBe(sample.slice(0, n));
      expect(blocks.slice(0, -1)).toEqual(final.slice(0, blocks.length - 1));
    }
  });
});
