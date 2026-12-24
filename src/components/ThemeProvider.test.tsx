import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useUi } from '../lib/store';
import type { Settings, ThemeId } from '../lib/types';
import { ThemeProvider, usePalette } from './ThemeProvider';

const invoke = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../lib/platform', () => ({ native: { invoke }, web: false }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUi.setState({ settings: null });
  localStorage.clear();
  useUi.setState({ toasts: [] });
  delete document.documentElement.dataset.theme;
});

function Palette() {
  return <output>{usePalette()}</output>;
}

it('follows the OS from startup, remembers the preference, and leaves fixed themes alone', () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', (query: string) => {
    expect(query).toBe('(prefers-color-scheme: light)');
    return media;
  });
  const switchOS = (light: boolean) => act(() => {
    media.matches = light;
    media.dispatchEvent(new Event('change'));
  });
  const choose = (theme: ThemeId) => act(() => useUi.setState({ settings: { theme } as Settings }));
  const { container } = render(<ThemeProvider><Palette /></ThemeProvider>);
  const check = (palette: 'paper' | 'graphite') => {
    expect(container.textContent).toBe(palette);
    expect(document.documentElement.dataset.theme).toBe(palette);
    expect(invoke).toHaveBeenLastCalledWith('window_theme', expect.objectContaining({ dark: palette === 'graphite' }));
  };
  check('paper');
  choose('system');
  switchOS(false);
  check('graphite');
  expect(localStorage.getItem('gs-theme')).toBe('system');
  choose('graphite');
  switchOS(true);
  check('graphite');
  choose('paper');
  switchOS(false);
  check('paper');
  choose('system');
  check('graphite');
});

it('starts as the device looks after Graphite was only the default, and offers it back once', () => {
  const start = (saved: string, light: boolean, theme: ThemeId = 'system') => {
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: light }));
    if (saved) localStorage.setItem('gs-theme', saved);
    const { container } = render(<ThemeProvider><Palette /></ThemeProvider>);
    const first = container.textContent;
    act(() => useUi.setState({ settings: { theme } as Settings }));
    const offers = useUi.getState().toasts.map((t) => t.action?.[0]);
    cleanup();
    useUi.setState({ settings: null, toasts: [] });
    return { first, then: container.textContent, offers };
  };
  // The first paint is already right: no dark flash on a light desktop.
  expect(start('graphite', true)).toMatchObject({ first: 'paper', offers: ['Keep Graphite'] });
  expect(start('', true)).toMatchObject({ first: 'paper', offers: [] });
  // Picked since, it's kept from the start.
  expect(start('graphite', true, 'graphite')).toMatchObject({ first: 'graphite', offers: [] });
  localStorage.clear();
  // On a dark desktop nothing looks different, so there's nothing to say.
  expect(start('slate', false)).toMatchObject({ first: 'graphite', offers: [] });
});
