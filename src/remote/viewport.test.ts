import { afterEach, expect, it, vi } from 'vitest';
import { appPoint, appRect, popupViewport, watchRemoteViewport } from './viewport';

const root = document.documentElement;
let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function phone() {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('innerHeight', 720);
  const viewport = Object.assign(new EventTarget(), { height: 720, offsetLeft: 0, offsetTop: 0, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  const change = vi.fn();
  stop = watchRemoteViewport(change);
  const box = document.body.appendChild(document.createElement('div'));
  box.className = 'composer';
  box.appendChild(document.createElement('textarea')).focus();
  return { viewport, change };
}

it('uses Safari’s panned viewport for a keyboard, not for toolbar movement or pinch zoom', () => {
  const { viewport, change } = phone();
  viewport.height = 650;
  viewport.dispatchEvent(new Event('resize'));
  expect(change).toHaveBeenLastCalledWith(false);
  Object.assign(viewport, { scale: 2, height: 325 });
  viewport.dispatchEvent(new Event('resize'));
  expect(root.style.getPropertyValue('--remote-height')).toBe('650px');
  expect(root.hasAttribute('data-keyboard')).toBe(false);
  Object.assign(viewport, { scale: 1, height: 272, offsetTop: 142 });
  viewport.dispatchEvent(new Event('scroll'));
  expect(root.style.getPropertyValue('--remote-top')).toBe('142px');
  expect(root.style.getPropertyValue('--remote-height')).toBe('272px');
  expect(change).toHaveBeenLastCalledWith(true);
  expect(root.hasAttribute('data-keyboard')).toBe(true);
  // Switching to model search can keep the same visible viewport.
  document.body.appendChild(document.createElement('input')).focus();
  expect(change).toHaveBeenLastCalledWith(false);
  expect(root.hasAttribute('data-keyboard')).toBe(true);
});

it('fits a retained scale and pan after unfolding, without fighting a later pinch', () => {
  vi.stubGlobal('innerWidth', 466);
  const { viewport } = phone();
  vi.stubGlobal('innerWidth', 951);
  vi.stubGlobal('innerHeight', 669);
  window.dispatchEvent(new Event('resize'));
  Object.assign(viewport, { scale: 1.71, height: 669 / 1.71, offsetLeft: 196, offsetTop: 82 });
  viewport.dispatchEvent(new Event('resize'));
  const fit = root.style.getPropertyValue('--remote-fit');
  expect(fit).not.toBe('');
  expect(popupViewport().bottom).toBeCloseTo(669);
  expect(root.hasAttribute('data-keyboard')).toBe(false);
  const anchor = document.createElement('button');
  anchor.getBoundingClientRect = () => new DOMRect(296, 182, 40, 30);
  expect(appRect(anchor).left).toBeCloseTo(171);
  expect(appRect(anchor).bottom).toBeCloseTo(222.3);

  window.dispatchEvent(new Event('pointerdown'));
  Object.assign(viewport, { scale: 2, height: 669 / 2 });
  viewport.dispatchEvent(new Event('resize'));
  expect(root.style.getPropertyValue('--remote-fit')).toBe(fit);
  Object.assign(viewport, { scale: 1, height: 669, offsetLeft: 0, offsetTop: 0 });
  viewport.dispatchEvent(new Event('resize'));
  expect(root.style.getPropertyValue('--remote-fit')).toBe('');
  expect(appPoint(100, 120)).toEqual({ x: 100, y: 120 });
});

it('drops a stale keyboard pan after a display resize', () => {
  const { viewport } = phone();
  Object.assign(viewport, { height: 320, offsetTop: 224 });
  viewport.dispatchEvent(new Event('resize'));
  expect(root.hasAttribute('data-keyboard')).toBe(true);
  vi.stubGlobal('innerWidth', 951);
  vi.stubGlobal('innerHeight', 669);
  Object.assign(viewport, { height: 587, offsetTop: 82 });
  window.dispatchEvent(new Event('resize'));
  expect(root.style.getPropertyValue('--remote-top')).toBe('0px');
  expect(root.style.getPropertyValue('--remote-height')).toBe('100dvh');
  expect(root.hasAttribute('data-keyboard')).toBe(false);
});

it('tracks a keyboard that resizes both viewports and can close without blurring the draft', () => {
  const { viewport, change } = phone();
  const resize = (height: number) => {
    vi.stubGlobal('innerHeight', height);
    viewport.height = height;
    window.dispatchEvent(new Event('resize'));
  };
  resize(354);
  expect(change).toHaveBeenLastCalledWith(true);
  resize(720);
  expect(change).toHaveBeenLastCalledWith(false);
  expect(root.hasAttribute('data-keyboard')).toBe(false);
  vi.stubGlobal('innerWidth', 844);
  resize(390);
  expect(change).toHaveBeenLastCalledWith(false);
  resize(178);
  expect(change).toHaveBeenLastCalledWith(true);
});
