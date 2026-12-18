import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, signInToCopilot } from '../../lib/api';
import type { SetupDto } from '../../lib/types';
import { SetupCard } from './SetupCard';

vi.mock('../../lib/api', () => ({ act: vi.fn(), signInToCopilot: vi.fn() }));

const card = (kind: SetupDto['kind'], checking = false) => render(<SetupCard setup={{ kind, detail: 'binary not found: copilot-runtime.exe', checking }} />);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Copilot setup', () => {
  it('signs you in from a terminal, and tries again when asked', () => {
    card('signedOut');
    expect(screen.getByRole('heading').textContent).toBe('Sign in to GitHub Copilot');
    expect(screen.queryByText(/winget install/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signInToCopilot).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(act).toHaveBeenCalledWith({ type: 'clientRetry' });
  });

  it("says what's missing without offering to sign in, with the details a click away", () => {
    card('missing');
    expect(screen.getByText(/runtime comes with Graysense/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByText(/copilot-runtime\.exe$/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText('binary not found: copilot-runtime.exe')).toBeTruthy();
  });

  it('waits while it checks', () => {
    card('failed', true);
    const busy = screen.getByRole('button', { name: /Checking/ }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
  });
});
