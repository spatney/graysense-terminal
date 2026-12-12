import { act as settle, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, setSide, showCustomize } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { AgentDto, AppDto, BayDto, McpDto, McpServerDto, SavedPrompt, Settings } from '../../lib/types';
import { PageNarrow } from '../PageHead';
import { CustomizePage } from './CustomizePage';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn(), setSide: vi.fn(), showCustomize: vi.fn() }));

type Ui = ReturnType<typeof useUi.getState>;

function show(tab: string, state: Partial<Ui> = {}, narrow = false) {
  useUi.setState({ settings: { side_panel: tab } as Settings, app: { focused: 3, prompts: [] } as unknown as AppDto, bays: [], mcp: null, plugins: null, overlay: null, drafts: {}, focusTick: {}, ...state });
  return render(
    <PageNarrow.Provider value={narrow}>
      <CustomizePage />
    </PageNarrow.Provider>,
  );
}

const server = (name: string, config: object): McpServerDto => ({ name, enabled: true, source: 'user', plugin: null, config, status: null, error: null });
const servers = (...list: McpServerDto[]): McpDto => ({ loading: false, liveBay: null, tools: [], servers: { Ok: list } });
const alpha = server('alpha', { type: 'local', command: 'npx', args: ['-y', 'alpha-mcp'] });
const beta = server('beta', { type: 'http', url: 'https://beta.example/mcp' });

function session(agent: Partial<AgentDto>): BayDto {
  return { id: 3, kind: 'agent', title: 'Fix the login loop', agent: { sessionId: 's-1', deferred: false, agent: null, agents: [], skills: [], ...agent } } as unknown as BayDto;
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.mocked(act).mockReset().mockResolvedValue(null);
  vi.mocked(setSide).mockReset().mockResolvedValue(null);
  vi.mocked(showCustomize).mockReset().mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Customize', () => {
  it('switches tabs through the side panel, so an agent can open one', () => {
    const prompts: SavedPrompt[] = [{ id: 1, name: 'Review', text: 'Review the changes.' }];
    show('prompts', { app: { focused: 3, prompts } as unknown as AppDto, mcp: servers(alpha, beta) });
    const tabs = screen.getByRole('tablist', { name: 'Customize' });
    const count = (tab: HTMLElement) => tab.querySelector('.pg-count')?.textContent;
    expect(count(within(tabs).getByRole('tab', { name: /Prompts/, selected: true }))).toBe('1');
    expect(count(within(tabs).getByRole('tab', { name: /MCP servers/ }))).toBe('2');
    fireEvent.click(within(tabs).getByRole('tab', { name: /Agents & skills/ }));
    expect(showCustomize).toHaveBeenCalledWith('skills');
  });

  it('lists saved prompts with the parts filled in each time, to change or delete', () => {
    const p: SavedPrompt = { id: 7, name: 'Release notes', text: 'Notes for {{version}} since {{last tag}}. Put {{version}} up top.' };
    show('prompts', { app: { focused: 3, prompts: [p] } as unknown as AppDto });
    expect(screen.getByText('/release-notes')).toBeTruthy();
    expect([...document.querySelectorAll('.cz-fills code')].map((c) => c.textContent)).toEqual(['{{version}}', '{{last tag}}']);
    fireEvent.click(screen.getByRole('button', { name: 'Change Release notes' }));
    expect(useUi.getState().overlay).toEqual({ kind: 'savePrompt', id: 7, name: 'Release notes', text: p.text });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Release notes' }));
    expect(act).toHaveBeenCalledWith({ type: 'promptDelete', id: 7 });
    fireEvent.click(screen.getByRole('button', { name: 'New prompt' }));
    expect(useUi.getState().overlay).toEqual({ kind: 'savePrompt', text: '' });
  });

  it('works as a custom agent of the session in front, and back as Copilot', async () => {
    const agents = [{ id: 'rev', name: 'Reviewer', description: 'Reviews changes.', source: 'repository' }];
    show('skills', { bays: [session({ agents })] });
    expect(screen.getByText('repository')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Work as Reviewer' }));
    expect(act).toHaveBeenCalledWith({ type: 'selectAgent', bay: 3, agent: 'rev' });
    await settle(async () => useUi.setState({ bays: [session({ agents, agent: 'rev' })] }));
    expect(screen.getByText('Working as it')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop working as Reviewer' }));
    expect(act).toHaveBeenCalledWith({ type: 'selectAgent', bay: 3, agent: null });
  });

  it('puts a skill in the session’s message box, and goes there', async () => {
    const skills = [{ name: 'changelog', description: 'Writes CHANGELOG entries.', hint: 'version', source: 'release-helper' }];
    show('skills', { bays: [session({ skills })] });
    expect(screen.getByText('release-helper')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Use changelog' }));
    expect(setSide).toHaveBeenCalledWith('hidden');
    await waitFor(() => expect(useUi.getState().drafts[3]).toBe('Use the changelog skill (version): '));
    expect(useUi.getState().focusTick[3]).toBe(1);
  });

  it('shows the picked MCP server’s details beside the list on a wide page', async () => {
    show('mcp', { mcp: servers(alpha, beta) });
    const detail = () => document.querySelector<HTMLElement>('.pg-detail')!;
    expect(within(detail()).getByRole('heading', { level: 2 }).textContent).toBe('alpha');
    expect(within(detail()).getByText('npx -y alpha-mcp')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^beta/ }));
    expect(within(detail()).getByRole('heading', { level: 2 }).textContent).toBe('beta');
    expect(within(detail()).getByText('https://beta.example/mcp')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: /^beta/ }), { key: 'ArrowUp' });
    expect(within(detail()).getByRole('heading', { level: 2 }).textContent).toBe('alpha');
    fireEvent.keyDown(screen.getByRole('button', { name: /^alpha/ }), { key: 'ArrowDown' });
    expect(within(detail()).getByRole('heading', { level: 2 }).textContent).toBe('beta');
    // Gone from the list: the first is shown instead.
    await settle(async () => useUi.setState({ mcp: servers(alpha) }));
    expect(within(detail()).getByRole('heading', { level: 2 }).textContent).toBe('alpha');
    fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
    expect(screen.getByRole('dialog', { name: 'Add MCP server' })).toBeTruthy();
  });

  it('opens an MCP server’s details in place on a narrow page', () => {
    show('mcp', { mcp: servers(alpha, beta) }, true);
    expect(document.querySelector('.pg-detail')).toBeNull();
    const row = screen.getByRole('button', { name: /^beta/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(row.closest('.mcp-server')!.querySelector('.mcp-details')).toBeTruthy();
  });
});
