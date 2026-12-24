import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useState } from 'react';
import { native } from '../lib/platform';
import { toast, useUi } from '../lib/store';
import { applyTheme, type Palette } from '../lib/theme';
import type { ThemeId } from '../lib/types';
import { useMedia } from './ui';

const ActivePalette = createContext<Palette>('graphite');
export const usePalette = () => useContext(ActivePalette);

/** Set once the theme saved is known to be a choice. Before 0.17, Graphite was the default: the core moves it to System. */
const CHOSEN = 'gs-theme-chosen';

/** The theme to start with, before the core says, and whether it's Graphite that moved to System. */
function startupTheme(): { theme: ThemeId; moved: boolean } {
  // Remote follows this device until a full-app share supplies its preference.
  if (!native) return { theme: 'system', moved: false };
  const saved = localStorage.getItem('gs-theme');
  if (saved === 'paper') return { theme: saved, moved: false };
  const dark = saved === 'graphite' || saved === 'carbon' || saved === 'slate';
  const chosen = dark && !!localStorage.getItem(CHOSEN);
  return { theme: chosen ? 'graphite' : 'system', moved: dark && !chosen };
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [startup] = useState(startupTheme);
  const saved = useUi((s) => s.settings?.theme);
  const light = useMedia('(prefers-color-scheme: light)');
  const preference = saved ?? startup.theme;
  const palette = preference === 'system' ? (light ? 'paper' : 'graphite') : preference;

  useLayoutEffect(() => applyTheme(palette), [palette]);
  useEffect(() => {
    if (!native || !saved) return;
    // Say why it looks different, once, and only when it does.
    if (startup.moved && !localStorage.getItem(CHOSEN) && saved === 'system' && palette === 'paper') {
      toast('info', 'Graysense now follows your device’s light or dark setting.', ['Keep Graphite', { type: 'setSettings', changes: { theme: 'graphite' } }]);
    }
    localStorage.setItem(CHOSEN, '1');
    localStorage.setItem('gs-theme', saved);
  }, [saved, startup.moved, palette]);

  return <ActivePalette.Provider value={palette}>{children}</ActivePalette.Provider>;
}
