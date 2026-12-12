import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, focusBay } from '../lib/api';
import { useUi } from '../lib/store';
import type { AgentDto, BayDto } from '../lib/types';
import { AgentsOverview } from './AgentsOverview';

vi.mock('../lib/api', () => ({ act: vi.fn(), closeBay: vi.fn(), focusBay: vi.fn(), setAutoApprove: vi.fn() }));

const agent = (id: number, title: string, status: Partial<AgentDto['status']>, more: Partial<AgentDto> = {}) =>
  ({
    id, kind: 'agent', title, cwd: `C:\\${title}`, folder: title, shell: null, owner: null,
    agent: { status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false, ...status }, intent: null, busySince: null, tokensIn: 0, tokensOut: 0, premiumCost: null, queued: [], changedFiles: [], autoApprove: false, worktree: null, ...more },
  }) as unknown as BayDto;

const rows = () => screen.queryAllByRole('listitem').map((r) => r.querySelector('b')?.textContent);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the agents overview', () => {
  it('opens on what needs you, filters by what agents are doing, and stops them all', () => {
    useUi.setState({
      bays: [
        agent(1, 'api', { kind: 'waiting', label: 'Needs approval', busy: true, attention: true }),
        agent(2, 'web', { kind: 'tool', label: 'Running', busy: true }, { intent: 'Running the tests', busySince: Date.now() - 65_000, tokensIn: 1200, tokensOut: 300, changedFiles: ['a.ts', 'b.ts'] }),
        agent(3, 'docs', {}),
        { id: 4, kind: 'shell', title: 'pwsh', cwd: 'C:\\', folder: 'C:\\', agent: null, shell: null, owner: null } as BayDto,
      ],
    });
    render(<AgentsOverview onClose={() => {}} />);
    expect(rows()).toEqual(['api']);
    fireEvent.click(screen.getByRole('radio', { name: /Working/ }));
    expect(rows()).toEqual(['web']);
    expect(screen.getByText('Running the tests')).toBeTruthy();
    expect(screen.getByText('1m 5s · 1.5k tokens · 2 files changed')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /All/ }));
    expect(rows()).toEqual(['api', 'web', 'docs']);
    fireEvent.click(screen.getByRole('button', { name: /Stop all/ }));
    expect(vi.mocked(act).mock.calls.map((c) => c[0])).toEqual([{ type: 'abort', bay: 1 }, { type: 'abort', bay: 2 }]);
    fireEvent.click(screen.getAllByText('docs')[0]);
    expect(focusBay).toHaveBeenCalledWith(3);
  });
});
