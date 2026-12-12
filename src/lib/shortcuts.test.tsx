import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePage } from './api';
import { useShortcuts } from './shortcuts';
import { useUi } from './store';
import type { AppDto, PanelId, Settings } from './types';

vi.mock('../components/Overlays', () => ({ captureIdea: vi.fn(), toggleSidebar: vi.fn(), zoomBy: vi.fn() }));
vi.mock('./waiting', () => ({ goToWaiting: vi.fn() }));
vi.mock('./api', () => {
  const fn = () => vi.fn();
  return { captureNote: fn(), changeSettings: fn(), closeBay: fn(), closePage: fn(), goTo: fn(), maximizeBay: fn(), newSession: fn(), newShell: fn(), setLayout: fn(), setSide: fn(), toggleDrawer: fn(), togglePage: fn() };
});

function Keys() {
  useShortcuts();
  return <input aria-label="Search memories" />;
}

const esc = (on: Element) => on.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
const show = (page: PanelId | 'hidden') => useUi.setState({ settings: { side_panel: page } as Settings, app: { focused: null, split: [] } as unknown as AppDto, bays: [], overlay: null });

beforeEach(() => vi.mocked(closePage).mockClear());
afterEach(cleanup);

describe('Esc on a page', () => {
  it('goes back to the session when the keyboard has fallen out of the page', () => {
    show('memory');
    render(<Keys />);
    esc(document.body);
    expect(closePage).toHaveBeenCalledTimes(1);
  });

  it('is left to what has the keyboard, and does nothing with no page open', () => {
    show('memory');
    render(<Keys />);
    esc(screen.getByRole('textbox', { name: 'Search memories' }));
    show('hidden');
    esc(document.body);
    expect(closePage).not.toHaveBeenCalled();
  });
});
