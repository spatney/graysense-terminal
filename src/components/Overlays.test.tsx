import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { newSession } from '../lib/api';
import { openOverlay, useUi } from '../lib/store';
import type { AppDto, BayDto } from '../lib/types';
import { Overlays, parseQuery, rankCommands, recentCommands } from './Overlays';

vi.mock('../lib/api', async (original) => ({ ...(await original<typeof import('../lib/api')>()), act: vi.fn(), newSession: vi.fn(), search: vi.fn(async () => []) }));

const titles = () => Array.from(document.querySelectorAll('.finder-item .finder-item-title')).map((t) => t.textContent);
const bar = () => screen.getByRole('textbox', { name: 'Search or run a command' });

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  useUi.setState({ overlay: null });
});

describe('the command bar', () => {
  it('reads what a query asks for from its first character', () => {
    expect(parseQuery('> new')).toEqual({ mode: 'commands', q: 'new' });
    expect(parseQuery('@api')).toEqual({ mode: 'sessions', q: 'api' });
    expect(parseQuery('#main.rs')).toEqual({ mode: 'files', q: 'main.rs' });
    expect(parseQuery(' fix the build ')).toEqual({ mode: 'all', q: 'fix the build' });
  });

  it('puts commands run lately ahead of others that match about as well', () => {
    const cmd = (id: string, label: string) => ({ id, label, icon: 'x', group: 'Start', run: () => {} });
    const all = [cmd('term', 'New terminal'), cmd('new', 'New session')];
    expect(rankCommands(all, 'new', []).map((c) => c.id)).toEqual(['term', 'new']);
    expect(rankCommands(all, 'new', ['new']).map((c) => c.id)).toEqual(['new', 'term']);
  });

  it('opens with > for commands, recent first, and remembers what you run', () => {
    useUi.setState({ app: { focused: null } as unknown as AppDto, bays: [] as BayDto[], transcripts: {} });
    localStorage.setItem('gs-recent-commands', JSON.stringify(['term']));
    openOverlay({ kind: 'palette' });
    render(<Overlays />);
    expect(bar()).toHaveProperty('value', '> ');
    expect(titles()[0]).toBe('New terminal');
    fireEvent.change(bar(), { target: { value: '> new session' } });
    fireEvent.keyDown(bar(), { key: 'Enter' });
    expect(newSession).toHaveBeenCalled();
    expect(recentCommands()).toEqual(['new', 'term']);
  });
});
