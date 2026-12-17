import { invoke } from '@tauri-apps/api/core';
import type { ITheme } from '@xterm/xterm';
import type { ThemeId } from './types';

export const THEMES: { id: ThemeId; name: string; mode: string }[] = [
  { id: 'graphite', name: 'Graphite', mode: 'Dark' },
  { id: 'paper', name: 'Paper', mode: 'Light' },
];

export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Switch the page's palette and paint the native title bar to match. */
export function applyTheme(theme: ThemeId) {
  document.documentElement.dataset.theme = theme;
  void invoke('window_theme', { caption: cssVar('--chrome'), text: cssVar('--text'), border: cssVar('--border'), dark: theme !== 'paper' }).catch(() => {});
}

const DARK_ANSI = {
  black: '#20232d',
  red: '#ff818e',
  green: '#6ed6a7',
  yellow: '#f6c276',
  blue: '#89a6ff',
  magenta: '#c4a0ff',
  cyan: '#64cddd',
  white: '#d4daea',
  brightBlack: '#8993aa',
  brightRed: '#ffa0a9',
  brightGreen: '#96eac4',
  brightYellow: '#ffdc99',
  brightBlue: '#afc3ff',
  brightMagenta: '#dec0ff',
  brightCyan: '#91e8f2',
  brightWhite: '#f5f7ff',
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
