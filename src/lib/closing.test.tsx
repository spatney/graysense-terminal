import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClosingDialog, Overlays } from '../components/Overlays';
import { installClosing } from './closing';
import { openOverlay, useUi } from './store';
import type { AtStake } from './types';

const { invoke, heard } = vi.hoisted(() => ({ invoke: vi.fn(async () => null), heard: {} as Record<string, (e: { payload: unknown }) => void> }));
vi.mock('./platform', () => ({
  native: { invoke, listen: async (name: string, run: (e: { payload: unknown }) => void) => { heard[name] = run; return () => {}; } },
  invoke, web: false,
}));

const close = (stops: AtStake) => heard['close-asked']({ payload: stops });
const asked = () => screen.queryByRole('dialog', { name: 'Close Graysense?' });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  installClosing();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  invoke.mockClear();
  useUi.setState({ overlay: null, closing: null });
});

it('says what closing stops, and closes only once told to', async () => {
  const { rerender } = render(<ClosingDialog />);
  const say = (stops: AtStake) => {
    close(stops);
    rerender(<ClosingDialog />);
    return asked()!.querySelector('p')!.textContent;
  };
  expect(say({ agents: 1, commands: 0 })).toBe("An agent hasn't finished. It picks up where it left off when Graysense is back.");
  expect(say({ agents: 0, commands: 2 })).toBe('2 terminals are still running commands, which stop for good.');
  expect(say({ agents: 3, commands: 1 })).toMatch(/^3 agents haven't finished\. .+ A terminal is still running a command, which stops for good\.$/);
  // The window waits as long as the page says it's asking.
  expect(invoke.mock.calls).toEqual([['close_heard'], ['close_heard'], ['close_heard']]);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(asked()).toBeNull();
  expect(invoke).not.toHaveBeenCalledWith('close_now');
  say({ agents: 1, commands: 0 });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(invoke).toHaveBeenLastCalledWith('close_now');
});

it('asks over an open dialog, which is still there after', () => {
  openOverlay({ kind: 'note', text: 'Half a note' });
  const window_ = <><Overlays /><ClosingDialog /></>;
  const { rerender } = render(window_);
  const note = document.querySelector('textarea')!;
  fireEvent.change(note, { target: { value: 'Half a note, and more' } });
  close({ agents: 1, commands: 0 });
  rerender(window_);
  expect(asked()?.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(asked()).toBeNull();
  expect(document.querySelector('textarea')).toBe(note);
  expect(note.value).toBe('Half a note, and more');
  fireEvent.keyDown(note, { key: 'Escape' });
  expect(useUi.getState().overlay).toBeNull();
});

it('leaves it to a file with unsaved edits to ask about those first', () => {
  const unsaved = (e: Event) => e.preventDefault();
  window.addEventListener('beforeunload', unsaved);
  close({ agents: 2, commands: 0 });
  expect(useUi.getState().closing).toBeNull();
  window.removeEventListener('beforeunload', unsaved);
  close({ agents: 2, commands: 0 });
  expect(useUi.getState().closing).toEqual({ agents: 2, commands: 0 });
});
