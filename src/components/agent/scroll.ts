import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export const ReadingHistory = createContext(false);

// Hold a paragraph, not a pixel in the document: a log can fold or older turns can load above it.
function bookmark(el: HTMLElement) {
  const bounds = el.getBoundingClientRect();
  let node = el.querySelector<HTMLElement>('.chat-feed');
  while (node?.matches('.chat-feed, .turn, .answer, .md, .worklog, .worklog-body')) {
    const children: HTMLCollection = node.children;
    let lo = 0;
    let hi = children.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (children[mid].getBoundingClientRect().bottom <= bounds.top) lo = mid + 1;
      else hi = mid;
    }
    const child = children[lo];
    if (!(child instanceof HTMLElement)) break;
    node = child;
  }
  const scale = bounds.height ? el.clientHeight / bounds.height : 1;
  return { top: el.scrollTop, node, offset: node ? (node.getBoundingClientRect().top - bounds.top) * scale : 0 };
}

export function useChatScroll(activity: string, visible = true, position?: { top?: number }) {
  const scroller = useRef<HTMLDivElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const following = useRef(position?.top == null);
  const saved = useRef<ReturnType<typeof bookmark> | null>(null);
  const measured = useRef<{ width: number; height: number } | null>(null);
  const [away, setAway] = useState(position?.top != null);
  const [unread, setUnread] = useState(false);
  const last = useRef(activity);
  // Where following the end last put the view (nowhere yet, so any scroll before that is the reader's).
  const placed = useRef(Infinity);

  const restore = useCallback(() => {
    const el = scroller.current;
    if (!el || !el.clientHeight) return;
    measured.current = { width: el.clientWidth, height: el.clientHeight };
    const mark = saved.current;
    if (following.current) {
      el.scrollTop = el.scrollHeight;
      placed.current = el.scrollTop;
    } else if (mark?.node && el.contains(mark.node)) {
      const bounds = el.getBoundingClientRect();
      if (!bounds.height) return;
      const delta = (mark.node.getBoundingClientRect().top - bounds.top) * el.clientHeight / bounds.height - mark.offset;
      if (Math.abs(delta) >= 1) el.scrollTop += delta;
    } else if (mark) {
      el.scrollTop = mark.top;
      saved.current = bookmark(el);
    }
  }, []);
  const latest = useCallback(() => {
    following.current = true;
    saved.current = null;
    setAway(false);
    setUnread(false);
    restore();
  }, [restore]);
  const pause = useCallback(() => {
    const el = scroller.current;
    if (!el || !following.current) return;
    following.current = false;
    saved.current = bookmark(el);
    setAway(true);
  }, []);
  useLayoutEffect(() => {
    if (activity !== last.current && !following.current) setUnread(true);
    last.current = activity;
  }, [activity]);
  useLayoutEffect(() => {
    if (!visible || !feed.current || !scroller.current) return;
    if (!following.current && !saved.current && position?.top != null) {
      scroller.current.scrollTop = position.top;
      saved.current = bookmark(scroller.current);
    }
    restore();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(restore);
    observer?.observe(feed.current);
    observer?.observe(scroller.current);
    return () => {
      observer?.disconnect();
      if (position) position.top = following.current ? undefined : saved.current?.top;
    };
  }, [visible, restore, position]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !visible) return;
    const selected = () => {
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) pause();
    };
    document.addEventListener('selectionchange', selected);
    return () => document.removeEventListener('selectionchange', selected);
  }, [visible, pause]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el || !visible || !el.clientHeight) return;
    // WebKit can move to an anchor before reporting a keyboard resize. That isn't a user gesture.
    const size = measured.current;
    if (following.current && size && (el.clientWidth !== size.width || el.clientHeight !== size.height)) return;
    // Our own move to the end is reported late, often after more of the reply has arrived below it.
    // Only moving up from there is the reader leaving.
    if (following.current && el.scrollTop >= placed.current - 1) return;
    // A deliberate one-line scroll must win over the next chunk, even on a trackpad. Display scaling
    // rounds these, so the very end can measure just over a pixel away.
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 2) {
      if (!following.current) latest();
    } else {
      following.current = false;
      saved.current = bookmark(el);
      setAway(true);
    }
  };
  return { scroller, feed, onScroll, away, unread, latest, pause };
}
