import type { Terminal } from '@xterm/xterm';

/** Pan the device's viewport without resizing the host's terminal. */
export function followRemoteTerminal(term: Terminal, viewport: HTMLElement) {
  const grid = viewport.querySelector('.xterm-screen');
  let typing = false;
  const input = term.onData((data) => {
    // A long prompt can put the cursor several screens to the right of a short result.
    typing = !/[\r\n\x03]/.test(data);
    if (!typing && term.buffer.active.type === 'normal') viewport.scrollLeft = 0;
  });
  const follow = () => {
    if (!grid || !viewport.clientWidth || !viewport.clientHeight) return;
    const { cursorX, cursorY, type } = term.buffer.active;
    if (typing || type === 'alternate') {
      const x = grid.clientWidth * cursorX / term.cols;
      if (x < viewport.scrollLeft || x + 20 > viewport.scrollLeft + viewport.clientWidth) {
        viewport.scrollLeft = Math.max(0, x - viewport.clientWidth / 2);
      }
    }
    const row = grid.clientHeight / term.rows;
    const y = row * cursorY;
    if (y < viewport.scrollTop || y + row > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = Math.max(0, y + 2 * row - viewport.clientHeight);
    }
  };
  const output = term.onWriteParsed(follow);
  // Opening the on-screen keyboard can hide the last result without another host write.
  const resize = new ResizeObserver(follow);
  resize.observe(viewport);
  return () => {
    resize.disconnect();
    input.dispose();
    output.dispose();
  };
}
