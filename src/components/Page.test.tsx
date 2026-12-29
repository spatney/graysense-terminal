import { act as settle, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setSide } from '../lib/api';
import { useUi } from '../lib/store';
import type { AppDto, PanelId, Settings } from '../lib/types';
import { Page } from './Page';

vi.mock('../lib/api', () => ({ setSide: vi.fn() }));
vi.mock('./lazy', () => {
  const panel = (name: string) => () => (
    <div className="panel">
      <input aria-label={name} data-autofocus />
      <button type="button">{`${name} button`}</button>
    </div>
  );
  return { MemoryPanel: panel('Search memories'), SettingsPanel: panel('Search settings'), MissionsPanel: () => <div />, CustomizePage: panel('Customize') };
});

const show = (page: PanelId | 'hidden') => useUi.setState({ settings: { side_panel: page } as Settings, app: { focused: 1 } as AppDto, overlay: null });
/** The message box, with the keyboard in it. */
function messageBox() {
  render(<textarea aria-label="Message" />);
  const box = screen.getByRole('textbox', { name: 'Message' });
  box.focus();
  return box;
}
const frames = () => settle(async () => vi.advanceTimersByTime(100));

beforeAll(() => vi.useFakeTimers());
afterAll(() => vi.useRealTimers());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('a page', () => {
  it('takes the keyboard in its search box when you open it, and gives it back when it closes', async () => {
    show('hidden');
    const box = messageBox();
    render(<Page />);
    await settle(async () => show('memory'));
    await frames();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search memories' }));
    await settle(async () => show('settings'));
    await frames();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search settings' }));
    await settle(async () => show('hidden'));
    expect(document.activeElement).toBe(box);
  });

  it('leaves the keyboard with what the page was opened at', async () => {
    show('hidden');
    messageBox();
    render(<Page />);
    await settle(async () => show('memory'));
    const picked = screen.getByRole('button', { name: 'Search memories button' });
    picked.focus();
    await frames();
    expect(document.activeElement).toBe(picked);
  });

  it('leaves the keyboard alone when it is open as the window starts', async () => {
    show('memory');
    const box = messageBox();
    render(<Page />);
    await frames();
    expect(document.activeElement).toBe(box);
  });

  it('goes back to the session on Esc, unless the keyboard is in a text box', () => {
    show('settings');
    render(<Page />);
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search settings' }), { key: 'Escape' });
    expect(setSide).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Search settings button' }), { key: 'Escape' });
    expect(setSide).toHaveBeenCalledWith('hidden');
  });

  it('shows nothing for the sessions, which are the sidebar’s list', () => {
    show('sessions');
    const { container } = render(<Page />);
    expect(container.innerHTML).toBe('');
  });

  it('is one page for all of Customize’s tabs, kept as you move between them', async () => {
    show('mcp');
    render(<Page />);
    await frames();
    const box = screen.getByRole('textbox', { name: 'Customize' });
    expect(screen.getByRole('region', { name: 'Customize' })).toBeTruthy();
    for (const tab of ['plugins', 'prompts', 'skills'] as const) {
      await settle(async () => show(tab));
      expect(screen.getByRole('textbox', { name: 'Customize' })).toBe(box);
    }
  });
});
