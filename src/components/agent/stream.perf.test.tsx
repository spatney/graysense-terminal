import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { ItemDto } from '../../lib/types';
import { Markdown } from '../Markdown';
import { group } from './Transcript';

// Timings for the performance work, skipped in the usual run:
// `$env:GRAYSENSE_PERF=1; npx vitest run src/components/agent/stream.perf.test.tsx`
const perf = it.skipIf(!process.env.GRAYSENSE_PERF);

// A 20 KB answer as agents write them: headings, prose, lists, a table, and code with and without
// a language.
const section = (n: number) => `## Stage ${n}

The build runs in **three stages**, and each one caches its output so the next run is fast. When a stage's
inputs change, only that stage and the ones after it run again; \`npm run build\` does all of them.

- Install dependencies with \`npm ci\` (it reads \`package-lock.json\`)
- Compile the TypeScript (\`tsc --noEmit\` checks types without writing files)
- Bundle with Vite, which splits the code into chunks

| Stage | Cached in | Typical time |
| --- | --- | --- |
| Install | \`node_modules\` | 20 s |
| Compile | \`.tsbuildinfo\` | 4 s |

\`\`\`ts
export function stage${n}(input: string[]): Promise<string[]> {
  const cache = new Map<string, string>();
  return Promise.all(input.map(async (file) => cache.get(file) ?? (await compile(file))));
}
\`\`\`

\`\`\`
$ npm run build
> vite build
✓ 1234 modules transformed.
dist/assets/index.js  612.40 kB │ gzip: 190.21 kB
\`\`\`
`;
export const longAnswer = Array.from({ length: 24 }, (_, i) => section(i + 1)).join('\n');

function time(fn: () => void): number {
  const t = performance.now();
  fn();
  return performance.now() - t;
}

function transcript(turns: number): ItemDto[] {
  const items: ItemDto[] = [];
  for (let t = 0; t < turns; t++) {
    items.push({ type: 'user', text: `Question ${t}`, files: [], took: 4000, eventId: `e${t}` } as ItemDto);
    for (let s = 0; s < 6; s++) {
      items.push({
        type: 'tool', name: 'powershell', label: 'Run command', verb: 'Run command', target: 'npm test', family: 'shell', state: 'ok',
        progress: null, output: 'ok\n'.repeat(50), result: null, error: null, files: [], elapsed: 1.2, started: t * 1000 + s, mcpServer: null,
        hasApp: false, args: { command: 'npm test' }, diff: null,
      } as ItemDto);
    }
    items.push({ type: 'assistant', text: 'Done. '.repeat(80), done: true } as ItemDto);
  }
  return items;
}

describe('performance', () => {
  perf(`streaming a ${Math.round(longAnswer.length / 1024)} KB answer`, () => {
    // The core sends an update every 40 ms: about 180 characters each. GRAYSENSE_PERF=whole renders the whole answer each time (as before).
    const streaming = process.env.GRAYSENSE_PERF !== 'whole';
    const root = createRoot(document.createElement('div'));
    const updates: number[] = [];
    for (let n = 180; n < longAnswer.length + 180; n += 180) updates.push(time(() => flushSync(() => root.render(<Markdown text={longAnswer.slice(0, n)} streaming={streaming} />))));
    const done = time(() => flushSync(() => root.render(<Markdown text={longAnswer} />)));
    root.unmount();
    const total = updates.reduce((a, b) => a + b, 0);
    const slowest = Math.max(...updates);
    const last = updates.slice(-10).reduce((a, b) => a + b, 0) / 10;
    console.log(`PERF markdown (${streaming ? 'block by block' : 'whole'}): ${updates.length} updates, ${total.toFixed(0)} ms in all, the last ones ${last.toFixed(1)} ms each, the slowest ${slowest.toFixed(1)} ms; done in ${done.toFixed(1)} ms`);
    expect(updates.length).toBeGreaterThan(100);
  });

  perf('grouping a long conversation into turns', () => {
    const items = transcript(600);
    group(items, false, true);
    const runs = Array.from({ length: 20 }, () => time(() => group(items, false, true)));
    console.log(`PERF group: ${items.length} items in ${(runs.reduce((a, b) => a + b, 0) / runs.length).toFixed(2)} ms`);
    expect(runs.length).toBe(20);
  });
});
