import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, setAutoApprove, setMode } from '../../lib/api';
import type { AgentDto, BayDto } from '../../lib/types';
import { ModeChip } from './ComposerChips';

vi.mock('../../lib/api', () => ({ act: vi.fn(), setAutoApprove: vi.fn(), setMode: vi.fn() }));

const agent = (patch: Partial<AgentDto>): AgentDto => ({
  sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
  status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
  intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
  context: null, toolCount: 0, turns: 0, changedFiles: [], busySince: null, mission: null,
  canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
  subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
  ...patch,
});
const bayOf = (a: AgentDto): BayDto => ({ id: 3, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null, agent: a });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('the mode chip', () => {
  it('switches the mode and the custom agent from one menu, and approvals without closing it', () => {
    const a = agent({ agents: [{ id: 'rev', name: 'Reviewer', description: 'Reviews changes before they ship' }] });
    render(<ModeChip bay={bayOf(a)} agent={a} />);
    const chip = screen.getByRole('button', { name: 'Mode: Ask' });

    fireEvent.click(chip);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Approve all tool calls/ }));
    expect(setAutoApprove).toHaveBeenCalledWith(3, true);
    expect(screen.getByRole('dialog', { name: 'Mode' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Plan/ }));
    expect(setMode).toHaveBeenCalledWith(3, 'plan');
    expect(screen.queryByRole('dialog', { name: 'Mode' })).toBeNull();

    fireEvent.click(chip);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Reviewer/ }));
    expect(act).toHaveBeenCalledWith({ type: 'selectAgent', bay: 3, agent: 'rev' });
    // Esc closes it, back on the chip.
    fireEvent.click(chip);
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Mode' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Mode' })).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it('says which custom agent it works as, and that it approves every tool call', () => {
    const a = agent({ mode: 'autopilot', autoApprove: true, agents: [{ id: 'rev', name: 'Reviewer', description: '' }], agent: 'rev' });
    render(<ModeChip bay={bayOf(a)} agent={a} />);
    expect(screen.getByRole('button', { name: 'Mode: Reviewer · Autopilot, approving all tool calls' })).toBeTruthy();
  });
});
