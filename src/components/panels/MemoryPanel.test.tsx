import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, showSettings } from '../../lib/api';
import { type MemoryTab, useUi } from '../../lib/store';
import type { MemoryDto, MemoryStateDto, Settings } from '../../lib/types';
import { PageNarrow } from '../PageHead';
import { MemoryPanel } from './MemoryPanel';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn(), showSettings: vi.fn() }));

const settings = { 'memory.enabled': true, 'memory.learn': true, 'memory.share': true, 'memory.review_all': false, 'memory.learning_model': null, 'memory.tidy': true } as unknown as Settings;
const T = Math.floor(Date.now() / 1000) - 3600;

function memory(id: number, patch: Partial<MemoryDto> = {}): MemoryDto {
  return {
    id,
    kind: 'fact',
    kindLabel: 'Fact',
    project: null,
    projectName: null,
    text: `Memory ${id}`,
    state: 'active',
    origin: 'learned',
    confidence: 0.8,
    pinned: false,
    proposal: null,
    created: T,
    updated: T - id,
    lastUsed: null,
    uses: 0,
    reinforced: 0,
    sources: [],
    history: [],
    commands: [],
    stale: false,
    userOwned: false,
    archivedReason: null,
    attachments: [],
    votes: 0,
    opens: 0,
    lastOpened: null,
    relevance: 0,
    ...patch,
  };
}

function show(memories: MemoryDto[], { narrow = false, tab = 'learned' as MemoryTab, state = {} as Partial<MemoryStateDto> } = {}) {
  useUi.setState({ settings, memory: { memories, lastRun: null, learning: 0, tidying: false, lastTidy: null, ...state }, memoryTab: tab });
  return render(
    <PageNarrow.Provider value={narrow}>
      <MemoryPanel />
    </PageNarrow.Provider>,
  );
}

const shownBeside = () => document.querySelector('[data-mem-detail]')?.getAttribute('data-mem-detail');

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  Element.prototype.scrollTo ??= () => {};
  Element.prototype.scrollBy ??= () => {};
  vi.mocked(act).mockReset().mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Memory page', () => {
  it('shows the memory you pick beside the list, with what you can do with it', () => {
    show([memory(1, { text: 'The API server runs on port 8080', sources: [{ session: null, title: 'Fix the login loop', quote: null, at: T }] }), memory(2, { text: 'Prefer pnpm over npm' })]);
    expect(shownBeside()).toBe('1');
    expect(screen.getByText('Fix the login loop')).toBeTruthy();
    const pnpm = screen.getByRole('button', { name: 'Prefer pnpm over npm' });
    fireEvent.click(pnpm);
    expect(shownBeside()).toBe('2');
    expect(pnpm.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-mem-detail]')!).getByRole('button', { name: 'Pin' }));
    expect(act).toHaveBeenCalledWith({ type: 'memoryPin', id: 2, pinned: true });
  });

  it('opens a memory in place on a narrow page', () => {
    show([memory(1, { text: 'The API server runs on port 8080' })], { narrow: true });
    expect(shownBeside()).toBeUndefined();
    const card = screen.getByRole('button', { name: 'The API server runs on port 8080' });
    fireEvent.click(card);
    expect(card.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Origin')).toBeTruthy();
  });

  it('keeps suggestions on Review, counted on its tab, and accepts them all', () => {
    show([memory(3, { state: 'pending', kind: 'preference', text: 'Use git switch' }), memory(4, { proposal: 'The docs deploy from main' }), memory(5)], { tab: 'review' });
    expect(screen.getByRole('tab', { name: 'Review 2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
    expect(act).toHaveBeenCalledWith({ type: 'memoryAcceptAll', ids: [3, 4] });
  });

  it('shows the proposed next step but leaves rules and deletions out of bulk review', () => {
    show([memory(1, { kind: 'episode', state: 'pending', next: 'Verify dark mode' }), memory(2, { kind: 'rule', state: 'pending' }), memory(3, { proposal: '' })], { tab: 'review' });
    expect(screen.getByText('Verify dark mode')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Accept 1 suggestion' }));
    expect(act).toHaveBeenCalledWith({ type: 'memoryAcceptAll', ids: [1] });
  });

  it('moves between tabs, and keeps the one you were on', () => {
    show([memory(1)]);
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(useUi.getState().memoryTab).toBe('notes');
    expect(localStorage.getItem('gs-memory-tab')).toBe('notes');
    expect(screen.getByPlaceholderText('Search or ask your notes')).toBeTruthy();
  });

  it('says when it’s tidying up', () => {
    show([], { state: { tidying: true } });
    expect(screen.getByRole('status').textContent).toContain('Tidying up');
  });

  it('keeps its settings in Settings › Memory', () => {
    show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Memory settings' }));
    expect(showSettings).toHaveBeenCalledWith('memory');
  });
});
