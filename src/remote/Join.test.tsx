import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { base, type Account } from './Account';
import { Join } from './Join';
import { newLink } from './pairing';
import { joinRelay } from './relay';
import { rememberShare, resumeShare } from './tab';

vi.mock('./Account', () => ({ base: 'https://demo-graysense.web.app/' }));
vi.mock('firebase/auth', () => ({ beforeAuthStateChanged: () => vi.fn() }));
vi.mock('./relay', () => ({ joinRelay: vi.fn() }));

const join = vi.mocked(joinRelay);
const paused = { kind: 'app', epoch: 'paused', state: null } as const;

function open(initial = '', uid = 'owner') {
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
  vi.clearAllMocks();
});

it('resumes only after a successful pairing, opens a fresh peer on refresh and forgets on disconnect', async () => {
  const first = open(newLink(base));
  expect(join).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  await waitFor(() => expect(join).toHaveBeenCalledTimes(1));
  expect(resumeShare(base, 'owner')).toBe('');
  act(() => join.mock.calls[0][3](paused));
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
