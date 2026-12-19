import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUi } from '../lib/store';
import type { AppDto, BayDto } from '../lib/types';
import RemoteDialog from './RemoteDialog';
import type { Account } from './Account';
import { hostRelay } from './relay';
import { readLink } from './pairing';

const { user, base } = vi.hoisted(() => ({ user: { uid: 'demo', emailVerified: true }, base: 'https://demo-graysense.web.app/' }));
vi.mock('./Account', () => ({
  base,
  RemoteAccount: ({ children }: { children: (account: Account) => ReactNode }) => children({ user, auth: { currentUser: user } } as Account),
}));
vi.mock('firebase/auth', () => ({ beforeAuthStateChanged: () => vi.fn() }));
vi.mock('./relay', async (original) => ({ ...await original<typeof import('./relay')>(), hostRelay: vi.fn() }));

const chat = { id: 1, title: 'Review', kind: 'agent', cwd: 'C:\\project', agent: { sessionId: 'one', incognito: false } } as BayDto;
const other = { ...chat, id: 2, title: 'Other' };
const privateChat = { ...chat, id: 3, title: 'Private', agent: { ...chat.agent!, incognito: true } };
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const scope = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));

beforeEach(() => {
  useUi.setState({ app: { focused: 1 } as AppDto, bays: [chat, other, privateChat], overlay: { kind: 'remote' } });
});

afterEach(() => {
  cleanup();
  useUi.getState().sharing?.stop();
  useUi.setState(useUi.getInitialState(), true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('preselects the requested session and never substitutes the focused or a private chat', () => {
  render(<RemoteDialog bay={2} onClose={vi.fn()} />);
  expect(screen.getByRole<HTMLInputElement>('radio', { name: 'One session' }).checked).toBe(true);
  const target = screen.getByRole<HTMLSelectElement>('combobox');
  expect(target.value).toBe('2');
  expect(target.textContent).not.toContain('Private');
  act(() => useUi.setState({ bays: [chat, privateChat] }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Start sharing' }).disabled).toBe(true);
  act(() => useUi.setState({ bays: [privateChat] }));
  expect(screen.getByText('No sessions to share')).toBeTruthy();
  scope('Workspace');
  expect(screen.getByRole<HTMLSelectElement>('combobox').value).toBe('');
  expect(hostRelay).not.toHaveBeenCalled();
});

it('requires fresh full-app consent and hides the QR code on reconnect, dismissal and revocation', async () => {
  const stop = vi.fn();
  vi.mocked(hostRelay).mockReturnValue(stop);
  const show = () => render(<RemoteDialog onClose={vi.fn()} />);
  const { unmount } = show();
  scope('Full app');
  fireEvent.click(screen.getByRole('checkbox'));
  scope('Workspace');
  scope('Full app');
  expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
  click('Share full app');
  expect(hostRelay).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  click('Share full app');
  await waitFor(() => expect(hostRelay).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('Show QR code')).toBeNull();
  const status = vi.mocked(hostRelay).mock.calls[0][4];
  act(() => status(0));
  expect(screen.getByText('Mirroring is paused.')).toBeTruthy();
  expect(screen.queryByRole('figure')).toBeNull();
  click('Show QR code');
  expect(screen.getByRole('figure').querySelector('svg')).toBeTruthy();
  act(() => status(null));
  expect(screen.queryByRole('figure')).toBeNull();
  act(() => status(1));
  expect(screen.getByText('1 device connected')).toBeTruthy();
  click('Show QR code');
  unmount();
  expect(stop).not.toHaveBeenCalled();
  show();
  expect(screen.queryByRole('figure')).toBeNull();
  click('Show QR code');
  click('Stop sharing');
  expect(screen.queryByRole('figure')).toBeNull();
  expect(stop).toHaveBeenCalledTimes(1);
  expect(useUi.getState().sharing).toBeNull();
  scope('Full app');
  expect(screen.getByRole<HTMLInputElement>('checkbox').checked).toBe(false);
});

it('copies only on request, shows denied clipboard access and never displays the private URL', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.mocked(hostRelay).mockImplementation((_db, _uid, _pair, _source, status) => { status(0); return vi.fn(); });
  render(<RemoteDialog onClose={vi.fn()} />);
  click('Start sharing');
  await screen.findByText('Copy private link');
  expect(writeText).not.toHaveBeenCalled();
  click('Copy private link');
  expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t copy');
  click('Copy private link');
  await screen.findByText('Link copied');
  const link = writeText.mock.calls[1][0];
  expect((await readLink(base, link)).room).toBe(vi.mocked(hostRelay).mock.calls[0][2].room);
  expect(document.body.innerHTML.includes(link)).toBe(false);
  expect(JSON.stringify(useUi.getState()).includes(link)).toBe(false);
});
