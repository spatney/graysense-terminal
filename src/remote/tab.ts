import { isPrivateLink } from './pairing';

// Only a successfully paired browser tab may resume. Never keep a peer, a screen or an input.
const key = 'gs-remote-share';
const unavailable = 'Tab storage is unavailable. Reopen the private link after refreshing.';

// A Google redirect replaces the page. Carry an unopened link once, never as a paired session.
const signInKey = 'gs-remote-sign-in';

export function beginSignIn(base: string, link: string) {
  const fragment = isPrivateLink(base, link) ? link.trim().slice(base.length) : '';
  try {
    sessionStorage.setItem(signInKey, JSON.stringify({ base, fragment, expires: Date.now() + 5 * 60_000 }));
    return true;
  } catch {
    return false;
  }
}

/** null: no redirect. An empty string still needs Firebase to finish signing in. */
export function takeSignIn(base: string) {
  try {
    const raw = sessionStorage.getItem(signInKey);
    if (!raw) return null;
    sessionStorage.removeItem(signInKey);
    const saved: { base?: unknown; fragment?: unknown; expires?: unknown } | null = JSON.parse(raw);
    if (saved?.base !== base) return null;
    const link = typeof saved.fragment === 'string' ? base + saved.fragment : '';
    return typeof saved.expires === 'number' && saved.expires > Date.now() && isPrivateLink(base, link) ? link : '';
  } catch (e) {
    console.warn(e instanceof SyntaxError ? 'Discarding an unreadable sign-in request.' : unavailable);
    return null;
  }
}

export function forgetShare() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    console.warn('Could not clear the remote connection in tab storage. Close this tab.');
  }
}

export function rememberShare(base: string, uid: string, link: string) {
  try {
    sessionStorage.setItem(key, JSON.stringify({ base, uid, fragment: link.trim().slice(base.length) }));
  } catch {
    console.warn(unavailable);
  }
}

export function resumeShare(base: string, uid: string) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return '';
    const saved: { base?: unknown; uid?: unknown; fragment?: unknown } | null = JSON.parse(raw);
    if (saved?.base === base && saved.uid === uid && typeof saved.fragment === 'string') {
      const link = base + saved.fragment;
      if (isPrivateLink(base, link)) return link;
    }
  } catch (e) {
    console.warn(e instanceof SyntaxError ? 'Discarding an unreadable remote connection.' : unavailable);
  }
  forgetShare();
  return '';
}
