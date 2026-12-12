import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { restartToUpdate, setSide } from '../lib/api';
import { useUi } from '../lib/store';
import type { AppDto, Settings, UpdateStatus } from '../lib/types';
import { AccountButton, initials } from './AccountMenu';

vi.mock('../lib/api', () => ({ act: vi.fn(), restartToUpdate: vi.fn(), setSide: vi.fn(() => Promise.resolve()), showSettings: vi.fn(() => Promise.resolve()) }));
vi.mock('../lib/nav', () => ({ showSyncSettings: vi.fn() }));

const app = (more: Partial<AppDto> = {}) =>
  ({
    client: 'ready',
    setup: null,
    account: { login: 'octo-cat', host: 'https://github.com' },
    quota: { entitlement: 300, used: 86, remainingPercent: 71.3, unlimited: false, overage: 0, resetDate: null },
    version: '0.7.0',
    ...more,
  }) as unknown as AppDto;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the account', () => {
  it('shows who Copilot works as and the allowance, and a menu with updates, memory and settings', () => {
    useUi.setState({ app: app(), settings: { 'memory.enabled': true } as Settings, sync: null, update: { phase: 'ready', nextVersion: '0.7.1' } as UpdateStatus, memory: { ...useUi.getState().memory, learning: 0 } });
    render(<AccountButton />);
    const button = screen.getByRole('button', { name: 'Account and Graysense' });
    expect(button.textContent).toContain('octo-cat');
    expect(button.textContent).toContain('214 premium requests left');
    // An update to restart into: a dot on the avatar.
    expect(button.querySelector('.pip.accent')).not.toBeNull();
    fireEvent.click(button);
    expect(screen.getByText('214 of 300 left')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Restart to update/ }));
    expect(restartToUpdate).toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: /^Memory/ }));
    expect(setSide).toHaveBeenCalledWith('memory');
  });

  it('says what to do when Copilot isn’t ready', () => {
    useUi.setState({ app: app({ setup: { kind: 'signedOut', detail: '', checking: false }, account: null, quota: null }), settings: { 'memory.enabled': true } as Settings, update: null, sync: null });
    render(<AccountButton />);
    const button = screen.getByRole('button', { name: 'Account and Graysense' });
    expect(button.textContent).toContain('Sign in to Copilot');
    expect(button.querySelector('.pip.warn')).not.toBeNull();
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: /Sign in to Copilot/ }));
    expect(useUi.getState().overlay).toEqual({ kind: 'setup' });
    useUi.setState({ overlay: null });
  });

  it('makes initials from the login', () => {
    expect([initials('octo-cat'), initials('sapatney'), initials(null)]).toEqual(['OC', 'SA', 'G']);
  });
});
