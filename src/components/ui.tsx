import { Component, type ReactNode, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { report } from '../lib/errors';
import { isEditable } from '../lib/focus';
import { web } from '../lib/platform';
import { toast } from '../lib/store';
import { appPoint, appRect, MOBILE, popupViewport } from '../remote/viewport';
import { Icon } from './Icon';

export { BrandMark, Icon } from './Icon';

export function Kbd({ keys }: { keys: string[] }) {
  return (
    <span className="kbd">
      {keys.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; label?: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!on)} />;
}

export function Seg<T extends string>({ value, options, onChange, size }: { value: T; options: { value: T; label: ReactNode; tip?: string }[]; onChange: (v: T) => void; size?: 'sm' }) {
  return (
    <div className={`seg ${size ?? ''}`} role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} data-tip={o.tip} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Text with highlighted UTF-16 ranges. */
export function Marked({ text, ranges }: { text: string; ranges: [number, number][] }) {
  if (!ranges.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

// ------------------------------------------------------------------ tooltips

/** Tooltips for any element with `data-tip` (and optional `data-keys="Ctrl+K"`). */
export function Tooltips() {
  const [tip, setTip] = useState<{ text: string; keys: string[]; x: number; y: number; below: boolean } | null>(null);
  const timer = useRef<number>(0);
  const target = useRef<Element | null>(null);
  useEffect(() => {
    const hide = () => {
      window.clearTimeout(timer.current);
      target.current = null;
      setTip(null);
    };
    const over = (e: PointerEvent) => {
      const el = (e.target as Element | null)?.closest?.('[data-tip]');
      if (el === target.current) return;
      hide();
      if (!el) return;
      const text = el.getAttribute('data-tip');
      if (!text) return;
      target.current = el;
      timer.current = window.setTimeout(() => {
        if (!el.isConnected) return;
        const r = appRect(el);
        const below = r.top < 48;
        setTip({ text, keys: (el.getAttribute('data-keys') ?? '').split('+').filter(Boolean), x: r.left + r.width / 2, y: below ? r.bottom + 6 : r.top - 6, below });
      }, 420);
    };
    window.addEventListener('pointerover', over);
    window.addEventListener('pointerdown', hide, true);
    window.addEventListener('keydown', hide, true);
    window.addEventListener('wheel', hide, true);
    return () => {
      window.removeEventListener('pointerover', over);
      window.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('keydown', hide, true);
      window.removeEventListener('wheel', hide, true);
    };
  }, []);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!tip || !ref.current) return setPos(null);
    const w = ref.current.offsetWidth;
    const h = ref.current.offsetHeight;
    const left = Math.min(Math.max(6, tip.x - w / 2), window.innerWidth - w - 6);
    setPos({ left, top: Math.max(6, Math.min(tip.below ? tip.y : tip.y - h, window.innerHeight - h - 6)) });
  }, [tip]);
  useEffect(() => {
    const el = target.current;
    if (!tip || !el?.hasAttribute('data-live-tip')) return;
    const update = () => {
      const text = el.getAttribute('data-tip');
      if (text && text !== tip.text) setTip({ ...tip, text });
    };
    const observer = new MutationObserver(update);
    observer.observe(el, { attributes: true, attributeFilter: ['data-tip'] });
    update();
    return () => observer.disconnect();
  }, [tip]);
  if (!tip) return null;
  return createPortal(
    <div ref={ref} className="tooltip" style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}>
      <span>{tip.text}</span>
      {tip.keys.length > 0 && <Kbd keys={tip.keys} />}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ menus

/**
 * A menu row. `detail` is dim text after the label that gives way first when space is short (a
 * folder's location); `tip` is a tooltip. A `submenu` opens beside its row (one level deep).
 */
export type MenuItem =
  | { label: string; icon?: string; hint?: string; detail?: string; tip?: string; danger?: boolean; checked?: boolean; disabled?: boolean; onSelect: () => void }
  | { label: string; icon?: string; tip?: string; disabled?: boolean; submenu: MenuItem[] }
  | { sep: true }
  | { section: string };

interface MenuState {
  items: MenuItem[];
  x: number;
  y: number;
  anchor?: Element;
  /** Align the menu's right edge with x. */
  alignRight?: boolean;
  /** Open above y instead of below. */
  above?: boolean;
}

const useMenuStore = create<{ menu: MenuState | null }>(() => ({ menu: null }));

function menuPoint(anchor: Element, { alignRight, above }: Pick<MenuState, 'alignRight' | 'above'>) {
  const r = appRect(anchor);
  return { x: alignRight ? r.right : r.left, y: above ? r.top - 4 : r.bottom + 4 };
}

/** Open a menu at the pointer (`MouseEvent`) or under an element. */
export function showMenu(at: { clientX: number; clientY: number } | Element, items: MenuItem[], opts: { alignRight?: boolean; above?: boolean } = {}) {
  if (at instanceof Element) {
    useMenuStore.setState({ menu: { items, ...menuPoint(at, opts), anchor: web ? at : undefined, ...opts } });
  } else {
    useMenuStore.setState({ menu: { items, ...appPoint(at.clientX, at.clientY), ...opts } });
  }
}

export function closeMenu() {
  useMenuStore.setState({ menu: null });
}

/** Moving focus from a phone keyboard to a popup changes the visible area, not the user's intent. */
export function usePopupViewport(close: (() => void) | null) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!close) return;
    const width = window.innerWidth;
    const mobile = web && window.matchMedia?.(MOBILE).matches;
    const viewport = mobile ? window.visualViewport : null;
    const resize = () => mobile && window.innerWidth === width ? redraw() : close();
    window.addEventListener('blur', close);
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    return () => {
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', resize);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
    };
  }, [close]);
  return web ? popupViewport() : { top: 0, bottom: window.innerHeight };
}

export function popupTop(anchor: DOMRect, height: number, gap: number, top: number, bottom: number) {
  const above = anchor.top - height - gap >= top + gap || anchor.top - top > bottom - anchor.bottom;
  const y = above ? anchor.top - height - gap : anchor.bottom + gap;
  return Math.max(top + gap, Math.min(y, bottom - height - gap));
}

/** Rows that can be highlighted: actions and submenus that aren't disabled. */
function selectable(items: MenuItem[]): number[] {
  return items.flatMap((it, i) => (('onSelect' in it || 'submenu' in it) && !it.disabled ? [i] : []));
}

/** The selectable row after (or before) `from`, wrapping around; from none, the first (or last). */
function stepRow(rows: number[], from: number, down: boolean): number {
  if (!rows.length) return -1;
  const at = rows.indexOf(from);
  if (at < 0) return down ? rows[0] : rows[rows.length - 1];
  return rows[(at + (down ? 1 : -1) + rows.length) % rows.length];
}

function MenuRows({ items, hot, open, onHover, onPick }: { items: MenuItem[]; hot: number; open?: number; onHover: (i: number) => void; onPick: (i: number) => void }) {
  return (
    <>
      {items.map((it, i) => {
        if ('sep' in it) return <div key={i} className="menu-sep" />;
        if ('section' in it) return <div key={i} className="menu-label">{it.section}</div>;
        if ('submenu' in it) {
          return (
            <button key={i} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open === i} data-row={i} data-tip={it.tip} className={`menu-item ${hot === i || open === i ? 'hot' : ''}`} disabled={it.disabled} onPointerEnter={() => onHover(i)} onClick={() => onPick(i)}>
              <Icon name={it.icon ?? 'blank'} />
              <span className="ellipsis">{it.label}</span>
              <Icon name="chevron-right" className="menu-more" />
            </button>
          );
        }
        return (
          <button key={i} type="button" role="menuitem" data-row={i} data-tip={it.tip} className={`menu-item ${it.danger ? 'danger' : ''} ${hot === i ? 'hot' : ''} ${it.checked ? 'checked' : ''}`} disabled={it.disabled} onPointerEnter={() => onHover(i)} onClick={() => onPick(i)}>
            <Icon name={it.checked ? 'check' : (it.icon ?? 'blank')} />
            <span className="ellipsis">{it.label}</span>
            {it.detail && <span className="menu-detail">{it.detail}</span>}
            {it.hint && <span className="hint">{it.hint}</span>}
          </button>
        );
      })}
    </>
  );
}

/** How long the pointer rests on a row before its submenu opens. */
const SUBMENU_OPEN_MS = 90;
/** Longer while another submenu is open, so moving diagonally toward that one doesn't switch it. */
const SUBMENU_SWITCH_MS = 220;

export function MenuHost() {
  const menu = useMenuStore((s) => s.menu);
  const { top: minY, bottom: maxY } = usePopupViewport(menu ? closeMenu : null);
  const host = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const timer = useRef(0);
  const [hot, setHot] = useState(-1);
  // The open submenu: its row in the menu, and its own highlighted row (-1 until the keyboard or pointer is in it).
  const [sub, setSub] = useState<{ at: number; hot: number } | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null);
  // Whether the keyboard was used last (Enter on a button, Shift+F10) rather than the pointer. Not
  // :focus-visible, which stays on after typing when a click doesn't move the focus (as in a terminal).
  const fromKeyboard = useRef(false);
  const opener = useRef<Element | null>(null);
  const subAt = sub?.at ?? -1;
  useLayoutEffect(() => {
    if (!menu || !ref.current) return setPos(null);
    const w = ref.current.offsetWidth;
    const h = ref.current.offsetHeight;
    const { x, y } = menu.anchor?.isConnected ? menuPoint(menu.anchor, menu) : menu;
    let left = menu.alignRight ? x - w : x;
    let top = menu.above ? y - h : y;
    left = Math.min(Math.max(6, left), window.innerWidth - w - 6);
    if (top + h > maxY - 6) top = y - h - 8;
    top = Math.max(minY + 6, Math.min(top, maxY - h - 6));
    setPos({ left, top });
  }, [menu, minY, maxY]);
  useLayoutEffect(() => {
    setHot(-1);
    setSub(null);
    window.clearTimeout(timer.current);
    if (!menu || !ref.current) {
      // The keyboard goes back to what had it, unless what was picked has put it elsewhere. On a
      // phone, a text box would bring up the one on the screen.
      const back = opener.current;
      opener.current = null;
      const typing = web && isEditable(back) && window.matchMedia?.(MOBILE).matches;
      if (back instanceof HTMLElement && back.isConnected && document.activeElement === document.body && !typing) back.focus({ preventScroll: true });
      return;
    }
    opener.current ??= document.activeElement;
    ref.current.focus({ preventScroll: true });
    // Opened from the keyboard: start on the first row, as Windows menus do (the rows show where it is).
    if (fromKeyboard.current) setHot(stepRow(selectable(menu.items), -1, true));
  }, [menu]);
  useLayoutEffect(() => {
    const row = ref.current?.querySelector(`[data-row="${subAt}"]`);
    if (!row || !ref.current || !subRef.current) return setSubPos(null);
    const r = appRect(row);
    const box = appRect(ref.current);
    const w = subRef.current.offsetWidth;
    const h = subRef.current.offsetHeight;
    // Beside the menu, over its border; on the left when the right has no room.
    let left = box.right - 3;
    if (left + w > window.innerWidth - 6) left = Math.max(6, box.left - w + 3);
    setSubPos({ left, top: Math.max(minY + 6, Math.min(r.top - 6, maxY - h - 6)) });
  }, [subAt, pos, minY, maxY]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const key = () => {
      fromKeyboard.current = true;
    };
    const pointer = () => {
      fromKeyboard.current = false;
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', pointer, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', pointer, true);
    };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => {
      if (!host.current?.contains(e.target as Node)) closeMenu();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [menu]);
  if (!menu) return null;
  const parent = sub ? menu.items[sub.at] : undefined;
  const subItems = parent && 'submenu' in parent ? parent.submenu : null;
  const later = (fn: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  const openSub = (i: number, keyboard: boolean) => {
    const it = menu.items[i];
    if (!it || !('submenu' in it) || it.disabled) return;
    window.clearTimeout(timer.current);
    setHot(i);
    setSub({ at: i, hot: keyboard ? stepRow(selectable(it.submenu), -1, true) : -1 });
  };
  const closeSub = () => {
    window.clearTimeout(timer.current);
    setSub(null);
    ref.current?.focus();
  };
  const hover = (i: number) => {
    setHot(i);
    const it = menu.items[i];
    if (sub?.at === i) window.clearTimeout(timer.current);
    else if (it && 'submenu' in it && !it.disabled) later(() => openSub(i, false), sub ? SUBMENU_SWITCH_MS : SUBMENU_OPEN_MS);
    else if (sub) later(closeSub, SUBMENU_SWITCH_MS);
    else window.clearTimeout(timer.current);
  };
  const run = (it: MenuItem | undefined) => {
    if (it && 'onSelect' in it && !it.disabled) {
      closeMenu();
      it.onSelect();
    }
  };
  const pick = (i: number) => {
    const it = menu.items[i];
    if (it && 'submenu' in it) openSub(i, false);
    else run(it);
  };
  const key = (e: React.KeyboardEvent) => {
    const down = e.key === 'ArrowDown';
    if (sub && sub.hot >= 0 && subItems) {
      if (down || e.key === 'ArrowUp') {
        e.preventDefault();
        setSub({ ...sub, hot: stepRow(selectable(subItems), sub.hot, down) });
      } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSub();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        run(subItems[sub.hot]);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (sub) closeSub();
      else closeMenu();
    } else if (down || e.key === 'ArrowUp') {
      e.preventDefault();
      if (sub) closeSub();
      setHot(stepRow(selectable(menu.items), hot, down));
    } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
      const it = menu.items[hot];
      if (it && 'submenu' in it) {
        e.preventDefault();
        openSub(hot, true);
      } else if (e.key === 'Enter' && hot >= 0) {
        e.preventDefault();
        run(it);
      }
    }
  };
  return createPortal(
    <div ref={host} className="menu-host" onKeyDown={key} onContextMenu={(e) => e.preventDefault()}>
      <div ref={ref} className="menu" role="menu" tabIndex={-1} style={pos ?? { left: -9999, top: -9999 }}>
        <MenuRows items={menu.items} hot={hot} open={sub?.at} onHover={hover} onPick={pick} />
      </div>
      {sub && subItems && (
        <div
          ref={subRef}
          className="menu menu-sub"
          role="menu"
          tabIndex={-1}
          style={subPos ?? { left: -9999, top: -9999 }}
          onPointerEnter={() => {
            window.clearTimeout(timer.current);
            setHot(sub.at);
          }}
        >
          <MenuRows items={subItems} hot={sub.hot} onHover={(j) => setSub((s) => (s ? { ...s, hot: j } : s))} onPick={(j) => run(subItems[j])} />
        </div>
      )}
    </div>,
    document.body,
  );
}

// ------------------------------------------------------------------ error boundary

interface BoundaryState {
  error: Error | null;
}

/** Keeps a crash in one part of the window (a panel, a bay) from taking down the rest. */
export class Boundary extends Component<{ children: ReactNode; label: string }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`${this.props.label} crashed`, error);
    report(`${this.props.label} crashed`, error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty" style={{ flex: 1 }}>
        <Icon name="warning" />
        <h4>{this.props.label} ran into a problem</h4>
        <p className="selectable">{this.state.error.message}</p>
        <button type="button" className="btn sm" onClick={() => this.setState({ error: null })}>
          Try again
        </button>
      </div>
    );
  }
}

// ------------------------------------------------------------------ modal

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** What Tab can reach in `root`, in order. */
const tabbable = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[hidden], [inert]'));

/**
 * A dialog over the window. It takes the keyboard (its first control, unless one of its own
 * already did), keeps Tab inside it, and gives the keyboard back to what had it when it closes.
 */
export function Modal({ onClose, children, width = 520, className = '', labelledBy }: { onClose: () => void; children: ReactNode; width?: number | 'auto'; className?: string; labelledBy?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Another dialog is over this one.
      if (Array.from(document.querySelectorAll('.scrim')).at(-1) !== box.current?.parentElement) return;
      // Fields marked `data-keep-escape` (an inline rename, say) use Esc themselves.
      if (e.key === 'Escape' && !e.isComposing && !useMenuStore.getState().menu && !(e.target instanceof Element && e.target.closest('[data-keep-escape]'))) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [onClose]);
  useEffect(() => {
    const el = box.current;
    if (el && !el.contains(document.activeElement)) (tabbable(el)[0] ?? el).focus({ preventScroll: true });
    return () => {
      // Unless what the dialog did put the keyboard somewhere already.
      const now = document.activeElement;
      if ((!now || now === document.body) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [opener]);
  const trap = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || e.defaultPrevented || !box.current) return;
    const all = tabbable(box.current);
    if (!all.length) return;
    const [first, last] = [all[0], all[all.length - 1]];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return createPortal(
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} className={`modal ${className}`} style={{ width }} role="dialog" aria-modal aria-labelledby={labelledBy} onKeyDown={trap}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A small panel anchored to a button: above it when there's room (by the message box, menus open
 * upward), lined up with its left or right edge. It takes the keyboard (`data-autofocus` inside, or
 * itself); Esc, a click elsewhere or the window losing focus closes it. `onClose` must keep its
 * identity across renders (`useCallback`).
 */
export function Popover({ anchor, onClose, align = 'left', label, className = '', onKeyDown, children }: { anchor: HTMLElement; onClose: () => void; align?: 'left' | 'right'; label: string; className?: string; onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const viewport = usePopupViewport(onClose);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // Placed again whenever it renders: what it shows can change its size.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = appRect(anchor);
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.round(Math.min(Math.max(6, align === 'right' ? r.right - w : r.left), window.innerWidth - w - 6));
    const top = Math.round(popupTop(r, h, 6, viewport.top, viewport.bottom));
    setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
  });
  useEffect(() => {
    (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current)?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.contains(t)) onClose();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [anchor, onClose]);
  return createPortal(
    <div
      ref={ref}
      className={`menu ${className}`}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      style={pos ?? { left: -9999, top: -9999 }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          anchor.focus({ preventScroll: true });
          return;
        }
        onKeyDown?.(e);
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function useMedia(query: string | null): boolean {
  const [on, setOn] = useState(() => !!query && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const m = query && window.matchMedia?.(query);
    if (!m) return;
    const change = () => setOn(m.matches);
    change();
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return !!query && on;
}

/** Grow a textarea with its content, up to `max` pixels (re-measured when its width changes). */
export function useAutosize(ref: React.RefObject<HTMLTextAreaElement | null>, value: string | null, max = 320) {
  const manual = value !== null;
  const fit = () => {
    const el = ref.current;
    if (!el || !manual) return;
    // Measure without a scrollbar, then let the browser handle shorter CSS limits in split panes.
    el.style.overflowY = 'hidden';
    el.style.height = '0px';
    el.style.height = `${Math.min(el.scrollHeight + el.offsetHeight - el.clientHeight, max)}px`;
    el.style.overflowY = '';
  };
  useLayoutEffect(fit, [ref, value, max]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !manual) return;
    let width = el.offsetWidth;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      if (el.offsetWidth !== width) {
        width = el.offsetWidth;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(fit);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, max, manual]);
}

/** Copy text and say so. */
export async function copyText(text: string, what = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast('ok', what);
  } catch {
    toast('error', "Couldn't copy to the clipboard");
  }
}
