import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act as settle } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../../lib/api';
import { installKeyClock } from '../../lib/focus';
import { revealPrompt, useUi } from '../../lib/store';
import type { AskItem, PermissionDto } from '../../lib/types';
import { PromptCard } from './Prompts';

vi.mock('../../lib/api', () => ({ act: vi.fn(), openLink: vi.fn() }));

const permission: PermissionDto = {
  type: 'permission', kind: 'shell', what: 'Run a command', summary: 'Run rm -rf build', headline: null, intention: null,
  command: 'rm -rf build', warning: null, fileName: null, diff: null, diffTruncated: false, paths: [], url: null, server: null,
  tool: null, toolDescription: null, args: null, canSession: true, pending: true, outcome: null,
};

/** A bay's message box, with the keyboard in it. */
function messageBox(bay: number, draft = '') {
  render(
    <div data-bay-drop={bay}>
      <textarea data-composer={bay} aria-label="Message" defaultValue={draft} />
    </div>,
  );
  const box = screen.getByRole('textbox', { name: 'Message' });
  box.focus();
  return box;
}

/** A permission prompt arriving in `bay`. */
function prompt(bay: number) {
  render(
    <div data-bay-drop={bay}>
      <PromptCard bay={bay} index={3} item={permission} />
    </div>,
  );
  return screen.getByRole('button', { name: 'Allow' });
}

beforeAll(() => {
  vi.useFakeTimers();
  installKeyClock();
});
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  vi.clearAllMocks();
  // Well past any key pressed in an earlier test.
  vi.setSystemTime(Date.now() + 60_000);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  useUi.setState({ overlay: null, app: { focused: 2 } as any });
});
afterEach(cleanup);

describe('a prompt that appears', () => {
  it('takes the keyboard in the bay you are in when nothing else has it', () => {
    const allow = prompt(2);
    expect(document.activeElement).toBe(allow);
  });

  it('leaves another bay’s message box alone', () => {
    useUi.setState({ app: { focused: 1 } as any });
    const box = messageBox(1, 'and then');
    prompt(2);
    expect(document.activeElement).toBe(box);
  });

  it('leaves the keyboard in another bay even when its own bay is the focused one', () => {
    const box = messageBox(1);
    prompt(2);
    expect(document.activeElement).toBe(box);
  });

  it('takes it from its bay’s empty message box, but not from one with something in it', () => {
    const empty = messageBox(2);
    expect(document.activeElement).toBe(empty);
    const allow = prompt(2);
    expect(document.activeElement).toBe(allow);
    cleanup();
    const writing = messageBox(2, 'half a thought');
    prompt(2);
    expect(document.activeElement).toBe(writing);
  });

  it('waits while you are typing, even in its own bay', () => {
    const box = messageBox(2);
    fireEvent.keyDown(box, { key: 'a' });
    prompt(2);
    expect(document.activeElement).toBe(box);
  });

  it('never takes it while the window is in the background or a dialog is open', () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    const background = prompt(2);
    expect(document.activeElement).not.toBe(background);
    cleanup();
    vi.mocked(document.hasFocus).mockReturnValue(true);
    useUi.setState({ overlay: { kind: 'shortcuts' } });
    const behindDialog = prompt(2);
    expect(document.activeElement).not.toBe(behindDialog);
  });

  it('takes it when you jump to it, wherever the keyboard was', async () => {
    const box = messageBox(1, 'half a thought');
    const allow = prompt(2);
    expect(document.activeElement).toBe(box);
    await settle(async () => revealPrompt(2, 3));
    // A frame later, once its bay is shown.
    await settle(async () => vi.advanceTimersByTime(50));
    expect(document.activeElement).toBe(allow);
    expect(useUi.getState().promptTick).toBeNull();
  });
  it('ignores a click or Enter that lands just as it appears', () => {
    const allow = prompt(2);
    fireEvent.click(allow);
    expect(act).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    fireEvent.click(allow);
    expect(act).toHaveBeenCalledWith({ type: 'reply', bay: 2, index: 3, reply: { kind: 'permission', decision: 'once', feedback: null } });
  });
});

describe('answering from the keyboard', () => {
  const sent = () => vi.mocked(act).mock.calls.map((c) => (c[0] as { reply: unknown }).reply);

  it('allows with Y, says why with N, and goes back to the message box with Esc', async () => {
    const allow = prompt(2);
    vi.advanceTimersByTime(500);
    // Enter on a button is the button's own; the card doesn't answer it again.
    fireEvent.keyDown(allow, { key: 'Enter' });
    expect(act).not.toHaveBeenCalled();
    fireEvent.keyDown(allow, { key: 'y' });
    expect(sent()).toEqual([{ kind: 'permission', decision: 'once', feedback: null }]);
    cleanup();
    vi.mocked(act).mockClear();

    const again = prompt(2);
    vi.advanceTimersByTime(500);
    fireEvent.keyDown(again, { key: 'n' });
    const why = screen.getByPlaceholderText('Or tell Copilot what to do instead…');
    expect(document.activeElement).toBe(why);
    // Letters typed there are the reason, not answers.
    fireEvent.keyDown(why, { key: 'y' });
    fireEvent.keyDown(why, { key: 'a' });
    expect(act).not.toHaveBeenCalled();
    fireEvent.keyDown(why, { key: 'Enter' });
    expect(sent()).toEqual([{ kind: 'permission', decision: 'reject', feedback: '' }]);

    const tick = useUi.getState().focusTick[2] ?? 0;
    fireEvent.keyDown(why, { key: 'Escape' });
    expect(useUi.getState().focusTick[2]).toBe(tick + 1);
  });

  it('picks an answer by its number, unless you are typing your own', () => {
    const ask: AskItem = { type: 'ask', question: 'Which database?', choices: ['Postgres', 'SQLite'], freeform: true, pending: true, outcome: null };
    render(<PromptCard bay={2} index={5} item={ask} />);
    vi.advanceTimersByTime(500);
    fireEvent.keyDown(screen.getByPlaceholderText('Or type your own answer…'), { key: '2' });
    expect(act).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Postgres' }), { key: '2' });
    expect(sent()).toEqual([{ kind: 'ask', answer: 'SQLite', freeform: false }]);
  });
});