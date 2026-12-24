import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { base, RemoteAccount } from './Account';
import { desktopLogin } from './desktopLogin';
import { newLink } from './pairing';
import { beginSignIn, keepShare, keptShare, rememberShare, resumeShare, takeSignIn } from './tab';

const googleUser = { uid: 'owner', email: 'user@example.test', emailVerified: true, providerData: [{ providerId: 'google.com' }] };
let notify: (user: typeof googleUser | null) => void;
const { auth, platform, invoke, popup, redirect, result, exchange, signOut } = vi.hoisted(() => {
  vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-graysense');
  return {
    auth: { currentUser: null as typeof googleUser | null, restoring: false, app: { options: {} } },
    platform: { web: true },
    invoke: vi.fn(), popup: vi.fn(), redirect: vi.fn(), result: vi.fn(), exchange: vi.fn(), signOut: vi.fn(),
  };
});

vi.mock('../lib/platform', () => ({ native: { invoke }, get web() { return platform.web; } }));
vi.mock('firebase/auth', async (original) => ({
  ...await original<typeof import('firebase/auth')>(),
  initializeAuth: () => auth, connectAuthEmulator: vi.fn(), beforeAuthStateChanged: () => vi.fn(),
  onAuthStateChanged: (_auth: unknown, next: typeof notify) => {
    notify = next;
    if (!auth.restoring) next(auth.currentUser);
    return vi.fn();
  },
  signInWithPopup: popup, signInWithRedirect: redirect, getRedirectResult: result, signInWithCredential: exchange, signOut,
}));
vi.mock('firebase/database', () => ({ getDatabase: vi.fn(), connectDatabaseEmulator: vi.fn(), forceWebSockets: vi.fn() }));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
  auth.currentUser = null;
  auth.restoring = false;
  platform.web = true;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('uses a Google popup on the web, keeps the link private and explains blocked popups', async () => {
  popup.mockRejectedValueOnce({ code: 'auth/popup-blocked' });
  render(<RemoteAccount initialLink={newLink(base)}>{() => 'Ready to pair'}</RemoteAccount>);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Allow pop-ups');
  expect(popup).toHaveBeenCalledExactlyOnceWith(auth, expect.objectContaining({ providerId: 'google.com' }), expect.anything());
  expect(redirect).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it.each([
  { action: 'signs out', user: null },
  { action: 'switches accounts', user: { ...googleUser, uid: 'other' } },
])('restores a remembered sign-in but drops its pairing links when another tab $action', ({ user }) => {
  auth.currentUser = googleUser;
  const link = newLink(base);
  rememberShare(base, googleUser.uid, link);
  keepShare(base, googleUser.uid, link, true);
  const change = vi.fn();
  render(<RemoteAccount initialLink={link} onLinkChange={change}>{() => 'Ready to pair'}</RemoteAccount>);
  expect(screen.getByText('Ready to pair')).toBeTruthy();
  expect(resumeShare(base, googleUser.uid)).toBe(link);
  expect(popup).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();

  act(() => notify(user));
  expect(resumeShare(base, googleUser.uid)).toBe('');
  expect(keptShare(base, googleUser.uid)).toBeNull();
  expect(change).toHaveBeenCalledExactlyOnceWith(null);
  expect(signOut).not.toHaveBeenCalled();
});

it('still has a kept link when the browser lost the sign-in, or someone else signs in and out', () => {
  const link = newLink(base);
  keepShare(base, googleUser.uid, link, true);
  render(<RemoteAccount>{() => 'Ready to pair'}</RemoteAccount>);
  expect(screen.getByText('Your private link is ready')).toBeTruthy();
  act(() => notify({ ...googleUser, uid: 'other' }));
  expect(keptShare(base, 'other')).toBeNull();
  act(() => notify(null));
  expect(keptShare(base, googleUser.uid)).toEqual({ link, auto: true });
});

it('finishes a Home Screen redirect before pairing and carries a link only as a one-use prefill', async () => {
  vi.stubGlobal('navigator', { standalone: true });
  redirect.mockImplementationOnce(() => new Promise<never>(() => {}));
  const link = newLink(base);
  const page = render(<RemoteAccount initialLink={link}>{() => 'Ready to pair'}</RemoteAccount>);
  fireEvent.click(screen.getByText('Sign in with Google'));
  expect(redirect).toHaveBeenCalledExactlyOnceWith(auth, expect.objectContaining({ providerId: 'google.com' }), expect.anything());
  expect(popup).not.toHaveBeenCalled();
  page.unmount();

  const restore = vi.fn();
  const pair = vi.fn(() => 'Ready to pair');
  result.mockImplementationOnce(async () => {
    auth.currentUser = googleUser;
    return { user: auth.currentUser };
  });
  render(<RemoteAccount onLinkChange={restore}>{pair}</RemoteAccount>);
  expect(screen.queryByText('Sign in with Google')).toBeNull();
  await screen.findByText('Ready to pair');
  expect(restore).toHaveBeenCalledExactlyOnceWith(link);
  expect(restore).toHaveBeenCalledBefore(pair);
  expect(takeSignIn(base)).toBeNull();
  expect(resumeShare(base, 'owner')).toBe('');
});

it('can retry an interrupted standalone redirect without an old link or a new popup', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)' }));
  beginSignIn(base, newLink(base));
  result.mockResolvedValueOnce(null);
  redirect.mockRejectedValueOnce({ code: 'auth/network-request-failed' });
  const restore = vi.fn();
  render(<RemoteAccount onLinkChange={restore}>{() => 'Ready to pair'}</RemoteAccount>);
  expect((await screen.findByRole('alert')).textContent).toContain('didn’t finish');
  fireEvent.click(screen.getByText('Sign in with Google'));
  await screen.findByText(/Couldn’t reach Google/);
  expect(restore).not.toHaveBeenCalled();
  expect(popup).not.toHaveBeenCalled();
  expect(takeSignIn(base)).toBeNull();
});

it('finishes a slow sign-in without restoring an expired pairing link', async () => {
  beginSignIn(base, newLink(base));
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
  const restore = vi.fn();
  auth.currentUser = googleUser;
  result.mockResolvedValueOnce({ user: auth.currentUser });
  try {
    render(<RemoteAccount onLinkChange={restore}>{() => 'Ready to pair'}</RemoteAccount>);
    await screen.findByText('Ready to pair');
    expect(result).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('explains blocked tab storage instead of navigating away with no way back', async () => {
  vi.stubGlobal('navigator', { standalone: true });
  render(<RemoteAccount>{() => 'Ready to pair'}</RemoteAccount>);
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Blocked', 'SecurityError'); });
  try {
    fireEvent.click(screen.getByText('Sign in with Google'));
    expect((await screen.findByRole('alert')).textContent).toContain('Allow site storage');
    expect(redirect).not.toHaveBeenCalled();
    expect(screen.getByText('Sign in with Google')).toBeTruthy();
  } finally {
    write.mockRestore();
  }
});

it('waits for the saved desktop account without offering a second browser sign-in', async () => {
  platform.web = false;
  auth.restoring = true;
  const stop = vi.fn();
  render(<RemoteAccount desktopLogin={desktopLogin} beforeSignOut={stop}>{() => 'Ready to share'}</RemoteAccount>);
  expect(screen.getByRole('status').textContent).toContain('Checking sign-in');
  expect(screen.queryByText('Sign in with Google')).toBeNull();
  expect(screen.queryByText('Ready to share')).toBeNull();

  act(() => notify(googleUser));
  expect(screen.getByText(googleUser.email)).toBeTruthy();
  expect(screen.getByText('Ready to share')).toBeTruthy();
  expect(invoke).not.toHaveBeenCalled();
  expect(result).not.toHaveBeenCalled();

  signOut.mockImplementationOnce(async () => notify(null));
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByRole('button', { name: 'Sign in with Google' });
  expect(stop).toHaveBeenCalledBefore(signOut);
  expect(screen.queryByText('Ready to share')).toBeNull();
});

it('only redeems the browser credential for the pending desktop request', async () => {
  platform.web = false;
  vi.stubGlobal('navigator', { standalone: true });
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
  expect(redirect).not.toHaveBeenCalled();
});

it('requires a verified Google user and tears down sharing before signing out', () => {
  auth.currentUser = { ...googleUser, providerData: [{ providerId: 'password' }] };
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
