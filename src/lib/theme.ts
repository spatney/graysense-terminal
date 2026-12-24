import { native } from './platform';
import type { ITheme } from '@xterm/xterm';
import type { ThemeId } from './types';

export type Palette = Exclude<ThemeId, 'system'>;

export const THEMES: { id: ThemeId; name: string; mode: string }[] = [
  { id: 'system', name: 'System', mode: 'Auto' },
  { id: 'graphite', name: 'Graphite', mode: 'Dark' },
  { id: 'paper', name: 'Paper', mode: 'Light' },
];

export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Switch the page's palette and paint the native title bar to match. */
export function applyTheme(theme: Palette) {
  document.documentElement.dataset.theme = theme;
  if (native) void native.invoke('window_theme', { caption: cssVar('--chrome'), text: cssVar('--text'), border: cssVar('--border'), dark: theme !== 'paper' })
    .catch((error) => console.warn('Could not update the title bar theme', error));
}

const DARK_ANSI = {
  black: '#1d2125',
  red: '#ff8085',
  green: '#6cdaa6',
  yellow: '#f9c376',
  blue: '#80afff',
  magenta: '#d4a0ee',
  cyan: '#55cde5',
  white: '#d2dadf',
  brightBlack: '#8e9ba6',
  brightRed: '#ffa2a3',
  brightGreen: '#96ebbf',
  brightYellow: '#ffdc96',
  brightBlue: '#a9ceff',
  brightMagenta: '#e8baff',
  brightCyan: '#86edfa',
  brightWhite: '#f5f8fa',
};

const LIGHT_ANSI = {
  black: '#1a2030',
  red: '#ae2643',
  green: '#146643',
  yellow: '#815212',
  blue: '#2c51b0',
  magenta: '#7438a7',
  cyan: '#096673',
  white: '#687084',
  brightBlack: '#515b70',
  brightRed: '#c42648',
  brightGreen: '#087850',
  brightYellow: '#906009',
  brightBlue: '#375cdf',
  brightMagenta: '#8744c1',
  brightCyan: '#087481',
  brightWhite: '#717789',
};

/** xterm.js colours from the current theme. */
export function terminalTheme(): ITheme {
  const light = document.documentElement.dataset.theme === 'paper';
  const accent = cssVar('--accent');
  return {
    background: cssVar('--code-bg'),
    foreground: cssVar('--code-text'),
    cursor: accent,
    cursorAccent: cssVar('--code-bg'),
    selectionBackground: cssVar('--selection'),
    selectionForeground: cssVar('--code-text'),
    selectionInactiveBackground: `${accent}24`,
    scrollbarSliderBackground: light ? '#00000022' : '#ffffff1c',
    scrollbarSliderHoverBackground: light ? '#00000035' : '#ffffff30',
    scrollbarSliderActiveBackground: light ? '#00000045' : '#ffffff40',
    ...(light ? LIGHT_ANSI : DARK_ANSI),
  };
}
