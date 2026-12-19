import { isPrivateLink } from './pairing';

// Only a successfully paired browser tab may resume. Never keep a peer, a screen or an input.
const key = 'gs-remote-share';
const unavailable = 'Tab storage is unavailable. Reopen the private link after refreshing.';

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
