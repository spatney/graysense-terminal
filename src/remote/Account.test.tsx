import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoteAccount } from './Account';
import { desktopLogin } from './desktopLogin';

const { auth, invoke, popup, exchange, signOut } = vi.hoisted(() => {
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-graysense');
  return {
    auth: { currentUser: null as null | { email: string; emailVerified: boolean; providerData: { providerId: string }[] }, app: { options: {} } },
    invoke: vi.fn(), popup: vi.fn(), exchange: vi.fn(), signOut: vi.fn(),
  };
});

vi.mock('../lib/platform', () => ({ native: { invoke }, web: true }));
vi.mock('firebase/auth', async (original) => ({
  ...await original<typeof import('firebase/auth')>(),
  initializeAuth: () => auth, connectAuthEmulator: vi.fn(), beforeAuthStateChanged: () => vi.fn(),
  onAuthStateChanged: (_auth: unknown, next: (user: typeof auth.currentUser) => void) => { next(auth.currentUser); return vi.fn(); },
  signInWithPopup: popup, signInWithCredential: exchange, signOut,
}));
vi.mock('firebase/database', () => ({ getDatabase: vi.fn(), connectDatabaseEmulator: vi.fn(), forceWebSockets: vi.fn() }));

afterEach(() => {
  cleanup();
  auth.currentUser = null;
  vi.clearAllMocks();
});

it('uses a Google popup on the web, keeps the link private and explains blocked popups', async () => {
  popup.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
  render(<RemoteAccount hasLink>{() => 'Ready to pair'}</RemoteAccount>);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Allow pop-ups');
  expect(popup).toHaveBeenCalledExactlyOnceWith(auth, expect.objectContaining({ providerId: 'google.com' }), expect.anything());
  expect(invoke).not.toHaveBeenCalled();
});

it('only redeems the browser credential for the pending desktop request', async () => {
  let resolve!: (value: string) => void;
  const first = new Promise<string>((done) => { resolve = done; });
  invoke.mockReturnValueOnce(first).mockResolvedValueOnce(null).mockResolvedValueOnce('second');
  render(<RemoteAccount desktopLogin={desktopLogin}>{() => 'Ready to pair'}</RemoteAccount>);
  fireEvent.click(screen.getByText('Sign in with Google'));
  expect(invoke).toHaveBeenCalledWith('remote_google_sign_in', expect.anything());
  fireEvent.click(screen.getByText('Cancel'));
  expect(invoke).toHaveBeenCalledWith('cancel_google_sign_in', { request: invoke.mock.calls[0][1].request });
  resolve('late');
  fireEvent.click(await screen.findByText('Sign in with Google'));
  await vi.waitFor(() => expect(exchange).toHaveBeenCalledExactlyOnceWith(auth, expect.objectContaining({ idToken: 'second' })));
  expect(popup).not.toHaveBeenCalled();
});

it('requires a verified Google user and tears down sharing before signing out', () => {
  auth.currentUser = { email: 'user@example.test', emailVerified: true, providerData: [{ providerId: 'password' }] };
  const stop = vi.fn();
  const account = <RemoteAccount beforeSignOut={stop}>{() => 'Ready to pair'}</RemoteAccount>;
  const { unmount } = render(account);
  expect(screen.queryByText('Ready to pair')).toBeNull();
  unmount();
  auth.currentUser.providerData[0].providerId = 'google.com';
  render(account);
  expect(screen.getByText('Ready to pair')).toBeTruthy();
  fireEvent.click(screen.getByText('Sign out'));
  expect(stop).toHaveBeenCalledBefore(signOut);
});
