import { describe, expect, it } from 'vitest';
import type { ItemDto } from '../../src/lib/types';
import { going, NOW, said, step, user, writing } from './fixtures';
import { type Graysense, open } from './graysense';

// Timings for hours-long turns in the real page, skipped in the usual run:
// `$env:GRAYSENSE_PERF=1; npx vitest run --config vitest.browser.config.ts tests/browser/long.perf.test.ts`
const perf = it.skipIf(!process.env.GRAYSENSE_PERF);

/** Steps in the longest turn seen in real use. */
const STEPS = 1400;

const turn = (steps: number) => [user('Rewrite the shop'), ...Array.from({ length: steps }, (_, i) => step(i))];

const running = { status: writing, busySince: NOW };
const start = (steps: number) => open({ bays: [going(1, running)], transcripts: { 1: turn(steps) } });

/** The rest of the turn arriving, a few steps at a time. */
async function work(g: Graysense, from: number, to: number) {
  for (let i = from; i < to; i += 100) {
    const n = Math.min(to, i + 100);
    await g.send({ transcripts: [{ bay: 1, len: 1 + n, from: 0, items: Array.from({ length: n - i }, (_, k) => [1 + i + k, step(i + k)] as [number, ItemDto]) }] });
  }
  await g.still();
}

interface Cost {
  /** Ms of the page's main thread each update took: folding it in and rendering, then what the browser did about it. */
  render: number;
  slowest: number;
  main: number;
  /** Elements on the page. */
  nodes: number;
}

/** An answer streaming in for a while, an update every 40 ms as the core sends them. */
async function stream(g: Graysense, at: number, updates = 100): Promise<Cost> {
  const cdp = await g.page.context().newCDPSession(g.page);
  await cdp.send('Performance.enable');
  const task = async () => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000;
  await g.send({ transcripts: [{ bay: 1, len: at + 1, from: 0, items: [[at, said('Now ', false)]] }] });
  const before = await task();
  const { took, nodes } = await g.page.evaluate(async ({ at, updates }) => {
    const { tell } = window as unknown as { tell: (event: string, payload: unknown) => void };
    const took: number[] = [];
    let next = performance.now();
    for (let n = 0; n < updates; n++) {
      const t = performance.now();
      tell('ui', { seq: 100_000 + n, full: false, transcripts: [{ bay: 1, len: at + 1, from: 0, items: [], appends: [{ i: at, field: 'text', text: 'the parser reads each line once and keeps the offsets. ' }] }] });
      await null;
      took.push(performance.now() - t);
      next += 40;
      await new Promise((r) => setTimeout(r, Math.max(0, next - performance.now())));
    }
    return { took, nodes: document.querySelectorAll('*').length };
  }, { at, updates });
  const main = await task() - before;
  await cdp.detach();
  return { render: took.reduce((a, b) => a + b, 0) / updates, slowest: Math.max(...took), main: main / updates, nodes };
}

const report = (what: string, c: Cost) => console.log(`PERF ${what}: each update renders in ${c.render.toFixed(1)} ms (the slowest ${c.slowest.toFixed(0)} ms) and takes ${c.main.toFixed(1)} ms of the main thread, of the 40 ms until the next; ${c.nodes} elements`);

describe('a turn that has gone on for hours', () => {
  perf('while you follow it', async () => {
    const g = await start(STEPS);
    const cost = await stream(g, 1 + STEPS);
    report(`${STEPS} steps, followed`, cost);
    expect(cost.nodes).toBeGreaterThan(0);
  }, 120_000);

  perf('after you scrolled up in it once, and came back', async () => {
    const g = await start(20);
    await g.still();
    const log = await g.box('.worklog');
    await g.page.mouse.move(log.x + log.width / 2, log.y + 20);
    await g.page.mouse.wheel(0, -300);
    const jump = g.page.getByRole('button', { name: /Jump to latest|New activity/ });
    if (await jump.isVisible()) await jump.click();
    else await g.page.locator('.worklog-body').click({ position: { x: 5, y: 5 } });
    await work(g, 20, STEPS);
    const cost = await stream(g, 1 + STEPS);
    report(`${STEPS} steps, scrolled up once near the start`, cost);
    expect(cost.nodes).toBeGreaterThan(0);
  }, 120_000);

  perf('with every step shown', async () => {
    const g = await start(STEPS);
    await g.page.getByRole('button', { name: /^Show (all|[\d,]+ earlier)/ }).last().click();
    await g.page.getByText('Checking stage 0.').first().waitFor({ state: 'attached' });
    await g.still();
    const cost = await stream(g, 1 + STEPS);
    report(`${STEPS} steps, all shown`, cost);
    expect(cost.nodes).toBeGreaterThan(0);
  }, 120_000);

  perf('with find open', async () => {
    const g = await start(STEPS);
    await g.page.getByRole('button', { name: 'Find in conversation' }).click();
    await g.page.getByRole('textbox', { name: 'Find in conversation' }).fill('parser');
    await g.still();
    const cost = await stream(g, 1 + STEPS);
    report(`${STEPS} steps, finding a word`, cost);
    expect(cost.nodes).toBeGreaterThan(0);
  }, 180_000);
});
