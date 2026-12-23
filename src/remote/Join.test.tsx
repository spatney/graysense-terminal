import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { base, type Account } from './Account';
import { Join } from './Join';
import { newLink } from './pairing';
import { joinRelay } from './relay';
import { rememberShare, resumeShare, takeLink } from './tab';

vi.mock('./Account', () => ({ base: `${location.origin}/` }));
vi.mock('firebase/auth', () => ({ beforeAuthStateChanged: () => vi.fn() }));
vi.mock('./relay', () => ({ joinRelay: vi.fn() }));

const join = vi.mocked(joinRelay);
const paused = { kind: 'app', epoch: 'paused', state: null } as const;

function open(initial = takeLink(), uid = 'owner') {
  const client = { close: vi.fn(), send: vi.fn() };
  join.mockReturnValue(client);
  const account = { user: { uid } } as Account;
  const { unmount } = render(<Join account={account} initial={initial} desktop={(_, _client, disconnect) => (
    <button type="button" onClick={disconnect}>Disconnect</button>
  )} />);
  return { client, unmount };
}

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('opens the camera only on request and stops a late stream after Cancel', async () => {
  let allow!: () => void;
  const stop = vi.fn();
  const getUserMedia = vi.fn(() => new Promise((resolve) => { allow = () => resolve({ getTracks: () => [{ stop }] }); }));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  open();
  expect(getUserMedia).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }));
  expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => allow());
  expect(stop).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Private link')).toBeTruthy();
  expect(join).not.toHaveBeenCalled();
});

it('keeps manual pairing available if the web app cannot use the camera', async () => {
  const getUserMedia = vi.fn().mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  open();
  fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/paste the private link/i);
  fireEvent.change(screen.getByLabelText('Private link'), { target: { value: newLink(base) } });
  expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  expect(join).not.toHaveBeenCalled();
});

it('resumes only after a successful pairing, opens a fresh peer on refresh and forgets on disconnect', async () => {
  const link = newLink(base);
  history.replaceState(null, '', link);
  const first = open();
  expect(location.hash).toBe('');
  expect(join).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(join).toHaveBeenCalledTimes(1));
  expect(resumeShare(base, 'owner')).toBe('');
  act(() => join.mock.calls[0][3](paused));
  expect(JSON.stringify(history.state)).not.toContain(link.split('.').at(-1));
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(first.client.close).toHaveBeenCalled();
  first.unmount();

  const refreshed = open();
  await waitFor(() => expect(join).toHaveBeenCalledTimes(2));
  expect(join.mock.calls[1][2].room).toBe(join.mock.calls[0][2].room);
  act(() => join.mock.calls[1][3](paused));
  expect(refreshed.client.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Disconnect'));
  expect(resumeShare(base, 'owner')).toBe('');
});

it('rejoins a pasted link when a phone drops the connection before refresh and reports a normal navigation', async () => {
  vi.stubGlobal('performance', { now: performance.now.bind(performance), getEntriesByType: () => [{ type: 'navigate' }] });
  const first = open();
  fireEvent.change(screen.getByLabelText('Private link'), { target: { value: newLink(base) } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(join).toHaveBeenCalledTimes(1));
  act(() => join.mock.calls[0][3](paused));
  act(() => join.mock.calls[0][4]('Connection lost.', true));
  first.unmount();

  const refreshed = open();
  expect(screen.getByText('Reconnecting…')).toBeTruthy();
  expect(screen.queryByLabelText('Private link')).toBeNull();
  await waitFor(() => expect(join).toHaveBeenCalledTimes(2));
  expect(join.mock.calls[1][2].room).toBe(join.mock.calls[0][2].room);
  expect(refreshed.client.send).not.toHaveBeenCalled();
  act(() => join.mock.calls[1][4]('Connection lost.', true));
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  expect(resumeShare(base, 'owner')).toBe('');
});

it('does not resume a copied tab’s storage or auto-connect a replacement private link', () => {
  rememberShare(base, 'owner', newLink(base));
  history.replaceState(null, '', '/');
  const fresh = open();
  expect(screen.getByLabelText<HTMLInputElement>('Private link').value).toBe('');
  fresh.unmount();
  rememberShare(base, 'owner', newLink(base));
  history.replaceState(history.state, '', newLink(base));
  open();
  expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  expect(resumeShare(base, 'owner')).toBe('');
  expect(join).not.toHaveBeenCalled();
});

it('does not auto-connect a new link or restore a different account’s pairing', () => {
  rememberShare(base, 'owner', newLink(base));
  const page = open(newLink(base));
  expect(screen.getByRole('button', { name: 'Connect' })).toBeTruthy();
  page.unmount();
  open('', 'other');
  expect(screen.getByLabelText<HTMLInputElement>('Private link').value).toBe('');
  expect(resumeShare(base, 'owner')).toBe('');
  expect(join).not.toHaveBeenCalled();
});

it('forgets a pending restore on cancel without waiting for the host', async () => {
  rememberShare(base, 'owner', newLink(base));
  const page = open();
  await waitFor(() => expect(join).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Cancel'));
  act(() => join.mock.calls[0][3](paused));
  expect(page.client.close).toHaveBeenCalled();
  expect(screen.queryByText('Disconnect')).toBeNull();
  expect(resumeShare(base, 'owner')).toBe('');
});

it('does not keep retrying a revoked share on the next refresh', async () => {
  rememberShare(base, 'owner', newLink(base));
  const page = open();
  await waitFor(() => expect(join).toHaveBeenCalledTimes(1));
  act(() => join.mock.calls[0][4]('The share ended.'));
  expect(screen.getByRole('alert').textContent).toBe('The share ended.');
  page.unmount();
  open();
  expect(screen.getByLabelText<HTMLInputElement>('Private link').value).toBe('');
  expect(join).toHaveBeenCalledTimes(1);
});
