import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { focusBay } from '../lib/api';
import { useUi } from '../lib/store';
import type { AppDto, BayDto } from '../lib/types';
import { Overlays } from './Overlays';
import { Strip } from './Strip';

vi.mock('../lib/api', async (original) => ({ ...(await original<typeof import('../lib/api')>()), act: vi.fn(), focusBay: vi.fn() }));

const tab = (id: number, title: string, folder: string) => ({ id, kind: 'shell', title, cwd: `C:\\${folder}`, folder, agent: null, shell: null }) as BayDto;

/** The tabs need `width` pixels; the strip has room for 300. */
function tabsWidth(width: number) {
  const size = (prop: string, of: (el: HTMLElement) => number) => Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get() { return of(this); } });
  size('scrollWidth', (el) => (el.classList.contains('tabs') ? width : 0));
  size('clientWidth', (el) => (el.classList.contains('tabs') ? 300 : 0));
}

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterAll(() => {
  delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});
afterEach(() => {
  cleanup();
  useUi.setState({ overlay: null });
});

describe('many tabs', () => {
  it('can all be listed once they do not fit, and you go to the one you pick', () => {
    useUi.setState({ app: { focused: 1 } as AppDto, bays: [tab(1, 'build', 'web'), tab(2, 'tests', 'api'), tab(3, 'deploy', 'infra')], transcripts: {} });
    tabsWidth(200);
    render(<Strip />);
    expect(screen.queryByRole('button', { name: 'All tabs' })).toBeNull();
    cleanup();

    tabsWidth(900);
    render(
      <>
        <Strip />
        <Overlays />
      </>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'All tabs' }));
    const find = screen.getByRole('textbox', { name: 'Search or run a command' });
    expect(screen.getAllByRole('button').filter((b) => b.classList.contains('finder-item')).map((b) => b.textContent)).toEqual(['buildweb', 'testsapi', 'deployinfra']);
    // A tab's folder finds it too.
    fireEvent.change(find, { target: { value: 'infra' } });
    fireEvent.keyDown(find, { key: 'Enter' });
    expect(focusBay).toHaveBeenCalledWith(3);
  });
});
