import { act as reactAct, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MenuHost, type MenuItem, Modal, closeMenu, showMenu } from './ui';

afterEach(() => {
  reactAct(() => closeMenu());
  cleanup();
  vi.useRealTimers();
});

function open(items: MenuItem[]) {
  render(<MenuHost />);
  reactAct(() => showMenu({ clientX: 10, clientY: 10 }, items));
  return screen.getByRole('menu');
}

function folders(pickApp: () => void, choose: () => void, other: () => void): MenuItem[] {
  return [
    { label: 'New session', onSelect: other },
    { label: 'New agent in folder', submenu: [{ label: 'app', detail: '~\\code', onSelect: pickApp }, { sep: true }, { label: 'Choose a folder…', onSelect: choose }] },
    { label: 'New terminal', onSelect: other },
  ];
}

describe('menus with a submenu', () => {
  it('opens it from the keyboard, steps through it, and runs the chosen item', () => {
    const [pickApp, choose, other] = [vi.fn(), vi.fn(), vi.fn()];
    const menu = open(folders(pickApp, choose, other));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowRight' });
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    // The separator is skipped both ways.
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(pickApp).toHaveBeenCalledTimes(1);
    expect(choose).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('goes back to the menu with ArrowLeft, and Escape closes one level at a time', () => {
    const [pickApp, choose, other] = [vi.fn(), vi.fn(), vi.fn()];
    const menu = open(folders(pickApp, choose, other));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    fireEvent.keyDown(menu, { key: 'ArrowLeft' });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'Enter' });
    expect(other).toHaveBeenCalledTimes(1);

    const again = folders(pickApp, choose, other);
    reactAct(() => showMenu({ clientX: 10, clientY: 10 }, again));
    fireEvent.click(screen.getByRole('menuitem', { name: /New agent in folder/ }));
    const root = screen.getAllByRole('menu')[0];
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('starts on the first row when opened from the keyboard, and on none from the pointer', () => {
    const [pickApp, choose, other] = [vi.fn(), vi.fn(), vi.fn()];
    render(<MenuHost />);
    // Enter on a button (or Shift+F10) comes before the menu...
    fireEvent.keyDown(document.body, { key: 'Enter' });
    reactAct(() => showMenu({ clientX: 10, clientY: 10 }, folders(pickApp, choose, other)));
    expect(screen.getByRole('menuitem', { name: 'New session' }).classList.contains('hot')).toBe(true);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Enter' });
    expect(other).toHaveBeenCalledTimes(1);

    // ...a right-click doesn't start on a row, even when :focus-visible still holds from typing
    // (a click in a terminal leaves the focus where it was).
    const matches = Element.prototype.matches;
    const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, s: string) {
      return s === ':focus-visible' || matches.call(this, s);
    });
    try {
      fireEvent.keyDown(document.body, { key: 'd' });
      fireEvent.pointerDown(document.body, { button: 2 });
      reactAct(() => showMenu({ clientX: 10, clientY: 10 }, folders(pickApp, choose, other)));
      expect(screen.getByRole('menu').querySelector('.hot')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it('opens when the pointer rests on its row and closes when it rests on another', () => {
    vi.useFakeTimers();
    const [pickApp, choose, other] = [vi.fn(), vi.fn(), vi.fn()];
    open(folders(pickApp, choose, other));
    const row = screen.getByRole('menuitem', { name: /New agent in folder/ });
    fireEvent.pointerEnter(row);
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    reactAct(() => vi.advanceTimersByTime(100));
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    expect(row.getAttribute('aria-expanded')).toBe('true');

    // Passing over another row on the way to the submenu doesn't close it...
    fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'New terminal' }));
    reactAct(() => vi.advanceTimersByTime(100));
    fireEvent.pointerEnter(screen.getAllByRole('menu')[1]);
    reactAct(() => vi.advanceTimersByTime(400));
    expect(screen.getAllByRole('menu')).toHaveLength(2);
    // ...resting there does.
    fireEvent.pointerEnter(screen.getByRole('menuitem', { name: 'New session' }));
    reactAct(() => vi.advanceTimersByTime(400));
    expect(screen.getAllByRole('menu')).toHaveLength(1);

    fireEvent.click(row);
    fireEvent.click(screen.getByRole('menuitem', { name: /Choose a folder/ }));
    expect(choose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

it('gives the keyboard back when a menu closes, unless what was picked took it', () => {
  render(<><button type="button">Open</button><input aria-label="Name" /><MenuHost /></>);
  const [opener, name] = [screen.getByRole('button', { name: 'Open' }), screen.getByRole('textbox', { name: 'Name' })];
  const menu = () => {
    opener.focus();
    reactAct(() => showMenu(opener, [{ label: 'Copy', onSelect: () => {} }, { label: 'Rename', onSelect: () => name.focus() }, { label: 'More', onSelect: () => showMenu(opener, [{ label: 'Then this', onSelect: () => {} }]) }]));
    expect(document.activeElement).toBe(screen.getByRole('menu'));
  };
  menu();
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  expect(document.activeElement).toBe(opener);
  menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
  expect(document.activeElement).toBe(name);
  // One menu after another: back to what had it before the first.
  menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Then this' }));
  expect(document.activeElement).toBe(opener);
});

describe('a dialog', () => {
  it('takes the keyboard, keeps Tab inside it, and gives the keyboard back when it closes', () => {
    render(<button type="button">Open</button>);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    const dialog = render(
      <Modal onClose={() => {}}>
        <button type="button">First</button>
        <button type="button">Last</button>
      </Modal>,
    );
    const [first, last] = [screen.getByRole('button', { name: 'First' }), screen.getByRole('button', { name: 'Last' })];
    expect(document.activeElement).toBe(first);
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    dialog.unmount();
    expect(document.activeElement).toBe(opener);
  });
});