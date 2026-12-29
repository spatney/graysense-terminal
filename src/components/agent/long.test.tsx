import { act as flush, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, tryAct } from '../../lib/api';
import { useUi } from '../../lib/store';
import type { AgentDto, AssistantItem, BayDto, ItemDto, ToolDto } from '../../lib/types';
import { findHits, matcher, PageMatches } from './find';
import { ReadingHistory } from './scroll';
import { group, Transcript } from './Transcript';
import type { Part } from './turns';
import { WorkLog } from './WorkLog';

vi.mock('../../lib/api', async (original) => ({ ...(await original<typeof import('../../lib/api')>()), act: vi.fn(async () => null), tryAct: vi.fn(async () => null) }));

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tool = (i: number, state: ToolDto['state'] = 'ok'): ToolDto => ({
  type: 'tool', name: 'powershell', label: `Step ${i}`, verb: 'Run command', target: null, family: 'shell', state, progress: null, output: '', result: null, error: null,
  files: [], elapsed: 1, started: 0, mcpServer: null, hasApp: false, args: {}, diff: null,
});
const steps = Array.from({ length: 1000 }, (_, i): Part => ({ t: 'step', i, item: tool(i) }));
const rows = () => screen.getAllByText(/^Step \d+$/).map((el) => Number(el.textContent!.slice(5)));

describe('the log of a turn that goes on for hours', () => {
  const log = (n: number, { live = true, reading = false, toolDetail = none, startOpen = false } = {}) => (
    <ReadingHistory.Provider value={reading}>
      <WorkLog turn={{ parts: steps.slice(0, n), live, took: null, tokens: 0 }} toolDetail={toolDetail} startOpen={startOpen} />
    </ReadingHistory.Provider>
  );
  const none = () => null;

  it('keeps the steps you are at, and lets go of them once you have moved on', () => {
    const { rerender } = render(log(20));
    expect(rows()).toHaveLength(8);
    fireEvent.click(screen.getByText('Step 15'));
    rerender(log(110));
    expect(rows()[0]).toBe(12);
    // Reading further up, nothing goes, however long it takes.
    rerender(log(400, { reading: true }));
    expect(rows()[0]).toBe(12);
    // Following again: what's left is about a tall screen of them, and it stays that way.
    rerender(log(400));
    expect(rows()).toHaveLength(80);
    for (let n = 400; n <= 1000; n += 50) rerender(log(n));
    expect(rows().length).toBeLessThan(180);
    expect(rows().at(-1)).toBe(999);
  });

  it('shows a finished one from its latest steps, then earlier ones a few hundred at a time or all at once', () => {
    render(log(1000, { live: false, startOpen: true }));
    expect([rows().length, rows()[0]]).toEqual([200, 800]);
    fireEvent.click(screen.getByText('Show 200 earlier steps'));
    expect(rows()[0]).toBe(600);
    fireEvent.click(screen.getByText('Show all 600'));
    expect(rows()).toHaveLength(1000);
    expect(screen.queryByText(/earlier step/)).toBeNull();
  });

  it('renders only the steps that changed again', () => {
    const toolDetail = vi.fn(none);
    const { rerender } = render(log(300, { live: false, startOpen: true, toolDetail }));
    expect(toolDetail).toHaveBeenCalledTimes(200);
    rerender(log(301, { live: false, startOpen: true, toolDetail }));
    expect(toolDetail.mock.calls.length).toBeLessThanOrEqual(202);
  });
});

describe('finding while an agent works', () => {
  it('searches what is new, not the whole conversation again', () => {
    let read = 0;
    const said = (text: string): ItemDto => ({ type: 'assistant', done: true, get text() { read++; return text; } }) as AssistantItem;
    const items: ItemDto[] = [{ type: 'user', text: 'Fix the build', files: [] }, said('The build is broken.'), tool(1), said('The build works.')];
    const before = group(items, false, true);
    read = 0;
    expect(findHits(before, 'build')).toHaveLength(3);
    expect(read).toBeGreaterThan(0);
    const after = group([...items, tool(2), said('Now the build is fast: a build takes 2 s.')], false, true);
    read = 0;
    expect(findHits(after, 'build')).toHaveLength(5);
    const once = read;
    read = 0;
    expect(findHits(after, 'build')).toHaveLength(5);
    expect([once > 0, read]).toEqual([true, 0]);
    // Another word is another search.
    expect(findHits(after, 'fast')).toHaveLength(1);
  });

  it('keeps the matches on the page that nothing changed around', () => {
    const page = document.createElement('div');
    page.innerHTML = '<p data-find="1">a build</p><p data-find="2">the build</p>';
    const matches = new PageMatches();
    const re = matcher('build')!;
    const [first, second] = matches.in(page, re);
    expect(matches.in(page, re)).toEqual([first, second]);
    page.lastElementChild!.firstChild!.nodeValue = 'the build, then a build';
    page.insertAdjacentHTML('beforeend', '<p data-find="3">no match, then <b>build</b></p>');
    const now = matches.in(page, re);
    expect(now.map((r) => r.toString())).toEqual(['build', 'build', 'build', 'build']);
    expect([now[0] === first, now[1] === second]).toEqual([true, false]);
    expect(matches.in(page, matcher('then')!)).toHaveLength(2);
    matches.stop();
  });

  it('lets go of the earlier messages it loaded once it is closed', () => {
    const agent = { sessionId: 's', status: { kind: 'idle', label: 'Ready', detail: null, busy: false, attention: false }, canvases: [], queued: [], canRewind: false, handoff: null } as unknown as AgentDto;
    const bay = { id: 7, kind: 'agent', title: 'Long', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null, agent } as BayDto;
    useUi.setState({ transcriptFrom: { 7: 900 } });
    render(<Transcript bay={bay} items={[{ type: 'user', text: 'Latest', files: [] }]} visible />);
    expect(tryAct).not.toHaveBeenCalled();
    fireEvent(window, new CustomEvent('gs-chat-find', { detail: 7 }));
    expect(act).toHaveBeenCalledWith({ type: 'transcriptWindow', bay: 7, from: 0 });
    flush(() => useUi.setState({ transcriptFrom: { 7: 0 } }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Find in conversation' }), { key: 'Escape' });
    expect(tryAct).toHaveBeenCalledExactlyOnceWith({ type: 'transcriptWindow', bay: 7, from: null });
  });
});
