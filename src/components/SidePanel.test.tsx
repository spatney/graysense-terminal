import { act as settle, cleanup, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useUi } from '../lib/store';
import type { AppDto, PanelId, Settings } from '../lib/types';
import { SidePanel } from './SidePanel';

vi.mock('../lib/api', () => ({ act: vi.fn() }));
vi.mock('./lazy', () => {
  const panel = (name: string) => () => <input aria-label={name} data-autofocus />;
  return { SessionsPanel: panel('Filter sessions'), MemoryPanel: panel('Search memories'), MissionsPanel: () => <div />, McpPanel: () => <div />, PluginsPanel: () => <div />, SettingsPanel: () => <div /> };
});

const show = (side: PanelId | 'hidden') => useUi.setState({ settings: { side_panel: side, side_panel_width: 320 } as Settings, app: { focused: 1 } as AppDto });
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
afterEach(cleanup);

describe('the side panel', () => {
  it('takes the keyboard in its search box when you open it, and gives it back when it closes', async () => {
    show('hidden');
    const box = messageBox();
    render(<SidePanel />);
    await settle(async () => show('sessions'));
    await frames();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Filter sessions' }));
    await settle(async () => show('memory'));
    await frames();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search memories' }));
    await settle(async () => show('hidden'));
    expect(document.activeElement).toBe(box);
  });

  it('leaves the keyboard alone when it is open as the window starts', async () => {
    show('sessions');
    const box = messageBox();
    render(<SidePanel />);
    await frames();
    expect(document.activeElement).toBe(box);
  });
});
