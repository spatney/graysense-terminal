import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, applyWorktreeSetup, changeFolder, openWorktreeTerminal, startInWorktree, worktreeReview, worktreeSetup } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { BayDto, WorktreeReview } from '../../lib/types';
import { CopyLocation } from '../terminal/CopyLocation';
import { CopySetupDialog, CopySetupNotice } from './CopySetup';
import { Hero } from './Hero';
import { WorktreeDialog } from './WorktreeDialog';

vi.mock('../../lib/api', async (original) => ({
  ...(await original<typeof import('../../lib/api')>()), act: vi.fn(), worktreeReview: vi.fn(), worktreeSetup: vi.fn(), applyWorktreeSetup: vi.fn(), changeFolder: vi.fn(), startInWorktree: vi.fn(), openWorktreeTerminal: vi.fn(),
}));
vi.mock('./Composer', () => ({ Composer: () => null, START_HINT: '' }));

const bay: BayDto = {
  id: 7, kind: 'agent', title: 'Device-code login', cwd: 'C:\\repo.worktrees\\login', folder: 'login', shell: null, owner: null,
  agent: {
    sessionId: 's', model: null, effort: null, contextTier: null, mode: 'interactive',
    status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false },
    intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
    context: null, toolCount: 0, turns: 1, changedFiles: [], busySince: null, mission: null,
    canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
    subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: true, rewind: null, handoff: null, resumable: true, premiumCost: null,
    worktree: { path: 'C:\\repo.worktrees\\login', branch: 'graysense/login', base: 'main', repo: 'C:\\repo', pending: false, busy: null },
  },
};

const review = (patch: Partial<WorktreeReview> = {}): WorktreeReview => ({
  branch: 'graysense/login', base: 'main', added: 3, removed: 1, ahead: 1, behind: 2, dirty: true, ignored: false, overlap: [], truncated: false,
  files: [{ path: 'src/login.ts', added: 3, removed: 1 }],
  diff: 'diff --git a/src/login.ts b/src/login.ts\nindex 1111111..2222222 100644\n--- a/src/login.ts\n+++ b/src/login.ts\n@@ -1 +1,3 @@\n-old\n+new\n+more\n+lines',
  ...patch,
});

describe('a session’s worktree', () => {
  const onClose = vi.fn();
  beforeEach(() => {
    vi.mocked(act).mockReset().mockResolvedValue(null);
    onClose.mockReset();
    useUi.setState({ bays: [bay] });
  });
  afterEach(cleanup);

  it('recognizes a subfolder of the copy but offers a new drawer for a similarly named sibling', () => {
    const shell: BayDto = { id: 12, owner: 7, agent: null, kind: 'shell', title: 'PowerShell', shell: null, folder: 'src', cwd: 'c:/REPO.worktrees/login/src' };
    const { rerender } = render(<CopyLocation bay={shell} />);
    expect(screen.getByText(/Separate copy · graysense\/login/)).toBeTruthy();
    rerender(<CopyLocation bay={{ ...shell, cwd: 'C:\\repo.worktrees\\login-2' }} />);
    expect(openWorktreeTerminal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Open terminal in copy/ }));
    expect(openWorktreeTerminal).toHaveBeenCalledWith(7, 12);
  });

  it('recommends a separate copy for a shared folder and lets the user switch back before sending', () => {
    const w = bay.agent!.worktree!;
    const plain = { ...bay, cwd: w.repo, agent: { ...bay.agent!, worktree: null, turns: 0, resumable: false, overlap: { worktree: true, text: 'Another agent is editing files.' } } };
    const { rerender } = render(<Hero bay={plain} />);
    const copy = screen.getByRole('radio', { name: /In a separate copy Recommended/ });
    fireEvent.click(copy);
    expect(startInWorktree).toHaveBeenCalledWith(7);
    rerender(<Hero bay={{ ...plain, agent: { ...plain.agent, overlap: null, deferred: true, worktree: { ...w, pending: true, path: w.repo, branch: '' } } }} />);
    fireEvent.click(screen.getByRole('radio', { name: /In the project folder/ }));
    expect(changeFolder).toHaveBeenCalledWith(7, w.repo);
  });

  it('requires approval for local settings, remembers only the requested command and dismisses setup for this checkout', async () => {
    const w = bay.agent!.worktree!;
    localStorage.clear();
    vi.mocked(worktreeSetup).mockResolvedValue({ configs: ['.env', '.env.local'], command: 'npm ci', dependenciesPresent: false });
    vi.mocked(applyWorktreeSetup).mockResolvedValue(undefined);
    const first = render(<CopySetupDialog bay={7} onClose={onClose} />);
    const input = await screen.findByDisplayValue('npm ci');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '.env' }).checked).toBe(false);
    expect(applyWorktreeSetup).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('.env.local'));
    fireEvent.change(input, { target: { value: 'npm run bootstrap' } });
    fireEvent.click(screen.getByLabelText(/Remember this command/));
    fireEvent.click(screen.getByRole('button', { name: 'Copy and run' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(applyWorktreeSetup).toHaveBeenCalledWith(7, w.path, ['.env.local'], 'npm run bootstrap');
    first.unmount();
    render(<CopySetupNotice bay={7} w={w} />);
    expect(worktreeSetup).toHaveBeenCalledTimes(1);
    render(<CopySetupDialog bay={7} onClose={onClose} />);
    await screen.findByDisplayValue('npm run bootstrap');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '.env.local' }).checked).toBe(false);
    expect(applyWorktreeSetup).toHaveBeenCalledTimes(1);
    localStorage.clear();
  });

  it('shows what its branch changes, and merges it with the message given', async () => {
    vi.mocked(worktreeReview).mockResolvedValue(review());
    render(createElement(WorktreeDialog, { bay: 7, onClose }));
    expect(await screen.findByText('1 file changed, 1 commit, some not committed yet')).toBeTruthy();
    expect(screen.getByText('main has 2 new commits')).toBeTruthy();
    expect(screen.getByText('login.ts')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Device-code login'), { target: { value: 'Log in with device codes' } });
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: /Apply changes to main/ }));
    expect(act).toHaveBeenCalledWith({ type: 'worktreeMerge', bay: 7, message: 'Log in with device codes', close: false });
    expect(onClose).toHaveBeenCalled();
  });

  it('asks before deleting it, and has nothing to open a pull request for when the branch is unchanged', async () => {
    vi.mocked(worktreeReview).mockResolvedValue(review({ files: [], added: 0, removed: 0, ahead: 0, behind: 0, dirty: false, diff: '' }));
    render(createElement(WorktreeDialog, { bay: 7, onClose }));
    expect(await screen.findByText(/Nothing to merge yet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open pull request/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: /Apply changes to main/ }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Discard copy…/ }));
    expect(act).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete copy and branch' }));
    expect(act).toHaveBeenCalledWith({ type: 'closeBay', bay: 7, worktree: 'discard' });
  });

  it('waits while the agent works', async () => {
    vi.mocked(worktreeReview).mockResolvedValue(review());
    useUi.setState({ bays: [{ ...bay, agent: { ...bay.agent!, status: { kind: 'thinking', label: 'Thinking', detail: null, busy: true, attention: false } } }] });
    render(createElement(WorktreeDialog, { bay: 7, onClose }));
    await screen.findByText('1 file changed, 1 commit, some not committed yet');
    expect(screen.getByRole('button', { name: /Apply changes to main/ }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/Wait for the agent to finish/)).toBeTruthy();
  });

  it('shows potential conflicts and keeps local settings by default', async () => {
    vi.mocked(worktreeReview).mockResolvedValue(review({ overlap: ['src/login.ts'], ignored: true }));
    render(createElement(WorktreeDialog, { bay: 7, onClose }));
    await screen.findByText(/Changed in both places: src\/login.ts/);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Keep for later' }));
    expect(act).toHaveBeenCalledWith({ type: 'closeBay', bay: 7, worktree: 'keep' });
  });

  it('blocks destructive actions when the preview fails', async () => {
    vi.mocked(worktreeReview).mockRejectedValue('Wrong branch');
    render(createElement(WorktreeDialog, { bay: 7, onClose }));
    await screen.findByText('Wrong branch');
    for (const name of [/Discard copy/, /Apply changes/, /Open pull request/]) {
      expect(screen.getByRole('button', { name }).hasAttribute('disabled')).toBe(true);
    }
  });
});
