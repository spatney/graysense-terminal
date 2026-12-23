import { act as settle, cleanup, fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '../lib/store';
import type { AppDto, BayDto, Settings } from '../lib/types';
import { Workspace } from './Workspace';

/** How many times each terminal mounted (mounting starts its shell again). */
const mounts: Record<number, number> = {};

vi.mock('../lib/api', () => ({ focusBay: vi.fn(), setSide: vi.fn() }));
vi.mock('./agent/AgentBay', () => ({ AgentBay: ({ bay }: { bay: BayDto }) => <div>{bay.title}</div> }));
vi.mock('./agent/Hero', () => ({ Hero: () => <div>home</div> }));
vi.mock('./lazy', () => ({
  TerminalBay: ({ bay }: { bay: BayDto }) => {
    useEffect(() => {
      mounts[bay.id] = (mounts[bay.id] ?? 0) + 1;
    }, [bay.id]);
    return <div>terminal</div>;
  },
  MemoryPanel: () => null,
  SettingsPanel: () => null,
  MissionsPanel: () => null,
  CustomizePage: () => null,
}));

const agent = (id: number) => ({ id, kind: 'agent', title: `Session ${id}`, owner: null, agent: { compare: null } }) as unknown as BayDto;
const terminal = (id: number, owner: number | null) => ({ id, kind: 'shell', title: 'pwsh', owner, agent: null }) as unknown as BayDto;

afterEach(cleanup);

describe('the main area', () => {
  it('previews a terminal drag on a frame, commits once, and supports cancel and reset', () => {
    const app = { focused: 1, split: [] } as unknown as AppDto;
    useUi.setState({ bays: [agent(1), terminal(4, 1)], app, drawer: { 1: true }, drawerHeight: 240 });
    const { container, getByRole } = render(<Workspace />);
    const handle = getByRole('separator', { name: 'Resize the terminal' });
    handle.setPointerCapture = vi.fn();
    const height = () => container.querySelector<HTMLElement>('.bays')!.style.getPropertyValue('--drawer-h');
    Object.defineProperty(container.querySelector('[data-bay-drop="1"]')!, 'offsetHeight', { value: 800 });
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300, button: 0 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 260 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 200 });
      expect(height()).toBe('240px');
      settle(() => vi.advanceTimersByTime(17));
      expect(height()).toBe('340px');
      expect(useUi.getState().drawerHeight).toBe(240);
      fireEvent.pointerCancel(handle, { pointerId: 1 });
      expect(height()).toBe('240px');
      fireEvent.pointerDown(handle, { pointerId: 2, clientY: 300, button: 0 });
      fireEvent.pointerMove(handle, { pointerId: 2, clientY: 200 });
      fireEvent.pointerUp(handle, { pointerId: 2, clientY: 200 });
      expect(useUi.getState().drawerHeight).toBe(340);
      fireEvent.doubleClick(handle);
      expect(height()).toBe('260px');
    } finally {
      vi.useRealTimers();
      localStorage.removeItem('gs-drawer-h');
    }
  });

  it('puts a session’s terminal along the bottom of its pane, and keeps its shell when it pops out', () => {
    const app = { focused: 1, split: [1, 3], maximized: false } as unknown as AppDto;
    useUi.setState({ bays: [agent(1), terminal(2, 1), agent(3)], app, settings: { layout: 'grid', side_panel: 'hidden' } as Settings, drawer: { 1: true }, drawerHeight: 240 });
    const { container } = render(<Workspace />);
    const frame = (id: number) => container.querySelector<HTMLElement>(`[data-bay-drop="${id}"]`)!;
    expect(container.querySelector<HTMLElement>('.bays')!.style.getPropertyValue('--drawer-h')).toBe('240px');
    expect([frame(2).style.gridColumn, frame(2).style.gridRow]).toEqual([frame(1).style.gridColumn, frame(1).style.gridRow]);
    expect(frame(1).classList.contains('has-drawer')).toBe(true);
    expect(frame(2).classList.contains('hidden')).toBe(false);
    expect(frame(3).style.gridColumn).toBe('2 / span 1');

    settle(() => useUi.setState({ drawer: { 1: false } }));
    expect(frame(2).classList.contains('hidden')).toBe(true);
    expect(frame(1).classList.contains('has-drawer')).toBe(false);

    // Popped out: in front, a terminal of its own, still the same terminal.
    const before = frame(2);
    settle(() => useUi.setState({ bays: [agent(1), terminal(2, null), agent(3)], app: { ...app, focused: 2 } }));
    expect(frame(2)).toBe(before);
    expect(frame(2).classList.contains('hidden')).toBe(false);
    expect(frame(1).classList.contains('hidden')).toBe(true);
    expect(mounts[2]).toBe(1);
  });

  it('keeps the sessions behind a page', () => {
    useUi.setState({ bays: [agent(1)], app: { focused: 1, split: [], maximized: false } as unknown as AppDto, settings: { layout: 'grid', side_panel: 'memory' } as Settings, drawer: {} });
    const { container } = render(<Workspace />);
    expect(container.querySelector('.page')).not.toBeNull();
    expect(container.querySelector('.bays')!.classList.contains('hidden')).toBe(true);
    expect(container.querySelector('[data-bay-drop="1"]')).not.toBeNull();
  });
});
