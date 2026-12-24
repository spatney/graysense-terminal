import { act as settle, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { AppDto, MemoryStateDto, Settings } from '../../lib/types';
import { SettingsPanel } from './SettingsPanel';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn() }));

const settings = {
  theme: 'graphite',
  zoom: 1,
  chat_text: 'default',
  terminal_font_size: 13.5,
  show_reasoning: true,
  smooth_streaming: true,
  show_tips: true,
  show_cli_sessions: false,
  performance_hud: false,
  desktop_notifications: true,
  default_model: null,
  default_effort: null,
  default_context: null,
  default_auto_approve: false,
  track_file_changes: true,
  session_folders: true,
  sessions_folder: 'C:\\Users\\me\\Graysense\\Sessions',
  cursor_blink: true,
  shell_integration: true,
  shell: null,
  auto_update: true,
  summon_key: null,
  'memory.enabled': true,
  'memory.learn': true,
  'memory.share': true,
  'memory.review_all': false,
  'memory.learning_model': null,
  'memory.tidy': true,
  'memory.no_learn_projects': [],
  recent_dirs: [],
} as unknown as Settings;
const app = { models: [], home: 'C:\\Users\\me', configDir: 'C:\\Users\\me\\AppData\\Roaming\\Graysense', version: '0.8.0', client: 'ready', account: { login: 'me', host: 'https://github.com' }, setup: null } as unknown as AppDto;
const memory = (patch: Partial<MemoryStateDto> = {}): MemoryStateDto => ({ memories: [], lastRun: null, learning: 0, tidying: false, lastTidy: null, ...patch });

function show(state: Partial<ReturnType<typeof useUi.getState>> = {}) {
  useUi.setState({ settings, app, update: null, sync: null, memory: memory(), settingsCat: 'appearance', ...state });
  return render(<SettingsPanel />);
}

const heading = () => screen.getByRole('heading', { level: 2 }).textContent;

beforeEach(() => {
  Element.prototype.scrollTo ??= () => {};
  vi.mocked(act).mockReset().mockResolvedValue(null);
});
afterEach(cleanup);

describe('the Settings page', () => {
  it('shows one category at a time, picked from its list or with the arrow keys', () => {
    show();
    expect(heading()).toBe('Appearance');
    expect(screen.getByText('Theme')).toBeTruthy();
    const agents = screen.getByRole('button', { name: 'Agents' });
    fireEvent.click(agents);
    expect(heading()).toBe('Agents');
    expect(screen.getByText('Default model')).toBeTruthy();
    expect(screen.queryByText('Theme')).toBeNull();
    fireEvent.keyDown(agents, { key: 'ArrowDown' });
    expect(heading()).toBe('Terminal');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Terminal' }));
  });

  it('opens at the category asked for', () => {
    show({ settingsCat: 'advanced' });
    expect(heading()).toBe('Advanced');
    expect(screen.getByRole('button', { name: 'Advanced' }).getAttribute('aria-current')).toBe('true');
  });

  it('switches between System and the two fixed themes with either pair of arrow keys', () => {
    show();
    const picker = within(screen.getByRole('radiogroup', { name: 'Theme' }));
    const system = picker.getByRole('radio', { name: 'System Auto', checked: false });
    const dark = picker.getByRole('radio', { name: 'Graphite Dark', checked: true });
    const light = picker.getByRole('radio', { name: 'Paper Light', checked: false });
    for (const key of ['ArrowDown', 'ArrowRight']) {
      fireEvent.keyDown(dark, { key });
      expect(document.activeElement).toBe(light);
      expect(act).toHaveBeenLastCalledWith({ type: 'setSettings', changes: { theme: 'paper' } });
    }
    fireEvent.keyDown(dark, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(system);
    expect(act).toHaveBeenLastCalledWith({ type: 'setSettings', changes: { theme: 'system' } });
    settle(() => useUi.setState({ settings: { ...settings, theme: 'system' } }));
    expect(system.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(system, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(light);
  });

  it('lets you opt into CLI threads from Appearance or a settings search', () => {
    show();
    const name = 'Show CLI sessions in the sidebar';
    expect(screen.getByRole('switch', { name, checked: false })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search settings' }), { target: { value: 'CLI threads' } });
    fireEvent.click(screen.getByRole('switch', { name }));
    expect(act).toHaveBeenCalledWith({ type: 'setSettings', changes: { show_cli_sessions: true } });
  });

  it('goes to the category a link asks for, even the one it’s on, while searching', async () => {
    show({ settingsCat: 'sync' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Search settings' }), { target: { value: 'data' } });
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    await settle(async () => useUi.setState((s) => ({ settingsCat: 'sync', settingsLink: s.settingsLink + 1 })));
    expect(heading()).toBe('Sync');
    expect((screen.getByRole('textbox', { name: 'Search settings' }) as HTMLInputElement).value).toBe('');
  });

  it('searches every category, listing what matches under each one’s name', () => {
    show();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search settings' }), { target: { value: 'folder' } });
    expect(screen.getByRole('status').textContent).toBe('4 settings match “folder”');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Agents', 'Terminal', 'Advanced']);
    expect(screen.getByRole('button', { name: 'Agents: 2 matches' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Terminal: 1 match' }));
    expect(heading()).toBe('Terminal');
    expect((screen.getByRole('textbox', { name: 'Search settings' }) as HTMLInputElement).value).toBe('');
  });

  it('says so when nothing matches', () => {
    show();
    fireEvent.change(screen.getByRole('textbox', { name: 'Search settings' }), { target: { value: 'xylophone' } });
    expect(screen.getByText('No matching settings')).toBeTruthy();
  });
});

describe('Settings › Memory', () => {
  it('tidies on request and can be switched off', () => {
    show({ settingsCat: 'memory', memory: memory({ lastTidy: Math.floor(Date.now() / 1000) - 3 * 86400 }) });
    expect(screen.getByText('Last tidied 3 days ago.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tidy up now' }));
    expect(act).toHaveBeenCalledWith({ type: 'memoryTidy' });
    fireEvent.click(screen.getByRole('switch', { name: 'Tidy up every week' }));
    expect(act).toHaveBeenCalledWith({ type: 'setSettings', changes: { 'memory.tidy': false } });
  });

  it('shows tidying under way, and is not asked twice', () => {
    show({ settingsCat: 'memory', memory: memory({ tidying: true }) });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Tidying…' }).disabled).toBe(true);
  });

  it('holds learning’s settings while memory is off', () => {
    show({ settingsCat: 'memory', settings: { ...settings, 'memory.enabled': false } });
    expect(screen.getByRole<HTMLButtonElement>('switch', { name: 'Learn from conversations' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Learning model' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('switch', { name: 'Memory' }));
    expect(act).toHaveBeenCalledWith({ type: 'setSettings', changes: { 'memory.enabled': true } });
  });
});
