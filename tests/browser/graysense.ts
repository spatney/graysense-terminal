import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, expect, inject } from 'vitest';
import type { UiUpdate } from '../../src/lib/types';
import { snapshot, type State } from './fixtures';

// Graysense's page as it ships, in Chrome: the built files, at the address and under the content
// security policy the desktop app gives them, with a stand-in for the core.

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon',
};
const ORIGIN = 'http://tauri.localhost';
const { csp } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).app.security as { csp: Record<string, string> };
const policy = Object.entries(csp).map(([directive, sources]) => `${directive} ${sources}`).join('; ');

/** What the page calls, answered in the page. */
function core({ full, answers, storage }: { full: UiUpdate; answers: Record<string, unknown>; storage: Record<string, string> }) {
  const callbacks = new Map<number, (message: unknown) => void>();
  const listeners: Record<string, number[]> = {};
  const typed: string[] = [];
  const asked: string[] = [];
  let screen = 0;
  let printed = 0;
  let last = 0;
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
  Object.assign(window, {
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback(run: (message: unknown) => void) {
        callbacks.set(++last, run);
        return last;
      },
      unregisterCallback: (id: number) => callbacks.delete(id),
      convertFileSrc: (path: string, scheme: string) => `http://${scheme}.localhost/${encodeURIComponent(path)}`,
      async invoke(command: string, args: { event: string; handler: number; onEvent: { id: number }; data: string; action: { type: string } }) {
        if (command === 'snapshot') return full;
        if (command === 'plugin:event|listen') (listeners[args.event] ??= []).push(args.handler);
        if (command === 'window_reveal') Object.assign(window, { revealed: true });
        if (command === 'terminal_spawn') screen = args.onEvent.id;
        if (command === 'terminal_write') typed.push(args.data);
        if (command === 'act') asked.push(args.action.type);
        if (command === 'run_command') callbacks.get(screen)?.({ index: printed++, message: { kind: 'entered' } });
        return answers[command] ?? null;
      },
    },
    tell: (event: string, payload: unknown) => listeners[event]?.forEach((id) => callbacks.get(id)?.({ event, id, payload })),
    print: (data: string) => callbacks.get(screen)!({ index: printed++, message: { kind: 'output', data } }),
    typed: () => typed.join(''),
    asked: () => asked.splice(0),
  });
}

/** Records what moves by itself. */
function watchShifts() {
  const shifts: Shift[] = [];
  const name = (node: Node | null) => (node instanceof Element ? `${node.nodeName.toLowerCase()}.${node.className}` : String(node?.textContent).slice(0, 30));
  const box = (r: DOMRectReadOnly) => [r.x, r.y, r.width, r.height].map(Math.round).join(' ');
  // A label lined up on the right that says something shorter hasn't moved.
  const reworded = (a: DOMRectReadOnly, b: DOMRectReadOnly) => Math.abs(a.right - b.right) < 1 && Math.abs(a.top - b.top) < 2;
  const note = (list: PerformanceEntryList) => {
    for (const e of list as unknown as { startTime: number; sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[] }[]) {
      const moved = e.sources.filter((s) => !reworded(s.previousRect, s.currentRect)).map((s) => `${name(s.node)}: ${box(s.previousRect)} -> ${box(s.currentRect)}`);
      if (moved.length) shifts.push({ at: Math.round(e.startTime), moved });
    }
  };
  const observer = new PerformanceObserver((list) => note(list.getEntries()));
  observer.observe({ type: 'layout-shift', buffered: true });
  Object.assign(window, {
    takeShifts() {
      note(observer.takeRecords());
      return shifts.splice(0);
    },
  });
}

export interface Shift {
  /** Ms since the page started. */
  at: number;
  /** What was where, and is now. */
  moved: string[];
}

interface InPage {
  revealed?: boolean;
  tell: (event: string, payload: unknown) => void;
  print: (data: string) => void;
  typed: () => string;
  asked: () => string[];
  takeShifts: () => Shift[];
}

export interface Options extends State {
  width?: number;
  height?: number;
  /** Display scaling (1.5: 150%). */
  scale?: number;
  path?: string;
  /** What other commands answer. */
  answers?: Record<string, unknown>;
  storage?: Record<string, string>;
}

let browser: Browser;
const opened: { page: Page; problems: string[] }[] = [];

beforeAll(async () => {
  // The first start on a new CI machine can take a while.
  browser = await chromium.launch({ channel: 'chrome', timeout: 60_000 });
});
afterAll(() => browser?.close());
afterEach(async () => {
  const problems = opened.flatMap((o) => o.problems);
  await Promise.all(opened.splice(0).map((o) => o.page.context().close()));
  // Errors, and anything the policy stopped.
  expect(problems).toEqual([]);
});

export async function open({ width = 1280, height = 800, scale = 1, path = '/', answers = {}, storage = {}, ...state }: Options = {}) {
  const site = inject('site');
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: 'dark' });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const file = join(site, url.pathname === '/' ? 'index.html' : url.pathname);
    if (url.origin !== ORIGIN || !existsSync(file)) return route.abort();
    await route.fulfill({ body: readFileSync(file), headers: { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'content-security-policy': policy } });
  });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  opened.push({ page, problems });
  await page.addInitScript(core, { full: snapshot(state), answers, storage });
  await page.addInitScript(watchShifts);
  await page.goto(ORIGIN + path);
  // The app asks for its window to be shown once it's ready.
  if (path === '/') await page.waitForFunction(() => (window as unknown as InPage).revealed);
  let seq = 1;

  const g = {
    page,
    /** An update from the core. */
    async send(update: Partial<UiUpdate>) {
      await page.evaluate((payload) => (window as unknown as InPage).tell('ui', payload), { seq: ++seq, full: false, ...update });
    },
    /** Output of the terminal that opened last. */
    async print(data: string) {
      await page.locator('.xterm-screen').waitFor();
      await page.evaluate((text) => (window as unknown as InPage).print(text), data);
    },
    /** What was typed in terminals. */
    typed: () => page.evaluate(() => (window as unknown as InPage).typed()),
    /** The kinds of actions the core was asked for since the last time this was asked. */
    asked: () => page.evaluate(() => (window as unknown as InPage).asked()),
    /** Until nothing on the page is loading, appearing or being written. */
    async still() {
      await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(r));
        await document.fonts.ready;
        let before = '';
        for (let same = 0; same < 6; ) {
          await frame();
          const moving = document.getAnimations().some((a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity);
          const now = `${document.body.innerText.length} ${document.body.querySelectorAll('*').length}`;
          same = moving || now !== before ? 0 : same + 1;
          before = now;
        }
      });
    },
    /** What moved by itself since the last time this was asked. */
    async shifts() {
      await g.still();
      return page.evaluate(() => (window as unknown as InPage).takeShifts());
    },
    async box(selector: string) {
      const b = await page.locator(selector).first().boundingBox();
      if (!b) throw new Error(`${selector} isn't shown`);
      return b;
    },
  };
  return g;
}

export type Graysense = Awaited<ReturnType<typeof open>>;
