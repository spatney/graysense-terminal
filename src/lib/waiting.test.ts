import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUi } from './store';
import type { AppDto, BayDto, ItemDto, Settings } from './types';
import { nextWaiting, waitingPrompts } from './waiting';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

const agent = (id: number) => ({ id, kind: 'agent', agent: {} }) as BayDto;
const asking = { type: 'ask', question: 'Which one?', choices: [], freeform: true, pending: true, outcome: null } as ItemDto;
const approval = (pending: boolean) => ({ type: 'permission', pending }) as ItemDto;
const user = { type: 'user', text: 'hi', files: [] } as unknown as ItemDto;

function workspace(focused: number) {
  const transcripts: Record<number, ItemDto[]> = { 1: [user, approval(true)], 3: [asking, approval(false)], 4: [] };
  // Before the window the page holds: holes.
  transcripts[4][2] = approval(true);
  useUi.setState({ app: { focused } as AppDto, bays: [agent(1), { id: 2, kind: 'shell' } as BayDto, agent(3), agent(4)], transcripts, promptTick: null });
}

/** Put the keyboard in the prompt at `bay:index`. */
function inPrompt(at: string) {
  document.body.innerHTML = `<div data-prompt="${at}"><button>Allow</button></div>`;
  document.querySelector('button')!.focus();
}

afterEach(() => {
  document.body.innerHTML = '';
  useUi.setState({ settings: null });
  vi.mocked(invoke).mockClear();
});

describe('what needs you', () => {
  it('lists waiting prompts in tab order, then in the order they came', () => {
    workspace(1);
    const s = useUi.getState();
    expect(waitingPrompts(s.bays, s.transcripts)).toEqual([
      { bay: 1, index: 1 },
      { bay: 3, index: 0 },
      { bay: 4, index: 2 },
    ]);
  });

  it('starts from the tab you are in, then goes round from the prompt you are in', () => {
    workspace(3);
    expect(nextWaiting()).toBe(true);
    expect(useUi.getState().promptTick).toMatchObject({ bay: 3, index: 0 });
    expect(invoke).not.toHaveBeenCalled();

    inPrompt('3:0');
    nextWaiting();
    expect(useUi.getState().promptTick).toMatchObject({ bay: 4, index: 2 });
    expect(useUi.getState().app?.focused).toBe(4);

    inPrompt('4:2');
    nextWaiting();
    expect(useUi.getState().promptTick).toMatchObject({ bay: 1, index: 1 });
    expect(useUi.getState().app?.focused).toBe(1);
  });

  it('says so when nothing is waiting', () => {
    useUi.setState({ bays: [agent(1)], transcripts: { 1: [user, approval(false)] }, promptTick: null });
    expect(nextWaiting()).toBe(false);
    expect(useUi.getState().promptTick).toBeNull();
  });

  it('leaves a page even when the waiting prompt is in the already focused session', () => {
    workspace(1);
    useUi.setState({ settings: { side_panel: 'missions' } as Settings });
    expect(nextWaiting()).toBe(true);
    expect(useUi.getState().settings?.side_panel).toBe('hidden');
    expect(useUi.getState().promptTick).toMatchObject({ bay: 1, index: 1 });
  });
});
