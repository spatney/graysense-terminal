import { Terminal } from '@xterm/xterm';
import { expect, it, vi } from 'vitest';
import { followRemoteTerminal } from './terminalViewport';

it('pans for typing but shows short results after Enter and when the mobile keyboard opens', async () => {
  const term = new Terminal({ allowProposedApi: true, cols: 100, rows: 30 });
  const viewport = document.createElement('div');
  const grid = viewport.appendChild(document.createElement('div'));
  grid.className = 'xterm-screen';
  let height = 400;
  Object.defineProperties(viewport, { clientWidth: { value: 280 }, clientHeight: { get: () => height } });
  Object.defineProperties(grid, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn; }
    observe() {}
    disconnect() {}
  });
  const stop = followRemoteTerminal(term, viewport);
  const write = (screen: string) => new Promise<void>((done) => term.write(`\x1bc${screen}`, done));
  const prompt = `PS C:\\${'project\\'.repeat(6)}> `;
  try {
    term.input('echo OK');
    await write(prompt + 'echo OK');
    expect(viewport.scrollLeft).toBeGreaterThan(0);
    term.input('\r');
    await write(`${'\r\n'.repeat(16)}OK\r\n${prompt}`);
    expect(viewport.scrollLeft).toBe(0);
    height = 160;
    resize();
    const resultY = 16 * 20 - viewport.scrollTop;
    expect(resultY).toBeGreaterThanOrEqual(0);
    expect(resultY + 20).toBeLessThanOrEqual(height);
  } finally {
    stop();
    term.dispose();
    vi.unstubAllGlobals();
  }
});
