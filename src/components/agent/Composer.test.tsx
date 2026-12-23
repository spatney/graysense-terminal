import { act as reactAct, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, changeFolder, completePath, newSession, pickFiles, savePastedImage } from '../../lib/api';
import { focusComposer, useUi } from '../../lib/store';
import type { AgentDto, BayDto, DirEntry } from '../../lib/types';
import { ComposerKeyboard } from '../../remote/viewport';
import { showMenu } from '../ui';
import { AgentBay } from './AgentBay';
import { Composer } from './Composer';

const browser = vi.hoisted(() => ({ web: false, upload: vi.fn() }));
vi.mock('../../lib/platform', () => ({ get web() { return browser.web; }, uploadAttachment: browser.upload }));
vi.mock('../../lib/api', () => ({
  act: vi.fn(),
  changeFolder: vi.fn(),
  completePath: vi.fn(),
  learnsIn: () => true,
  newSession: vi.fn(),
  newShell: vi.fn(),
  pickFiles: vi.fn(),
  pickFolder: vi.fn(),
  savePastedImage: vi.fn(),
}));
vi.mock('./ModelPicker', () => ({
  ModelPicker: () => null,
  useModelChoice: () => ({ name: 'Auto', label: 'Auto', model: null, effort: null }),
}));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  Icon: () => null,
  Seg: () => null,
  showMenu: vi.fn(),
  useAutosize: vi.fn(),
}));

const bay: BayDto = {
  id: 1, kind: 'agent', title: 'Test', cwd: 'C:\\repo', folder: 'repo', shell: null, owner: null,
  agent: {
    sessionId: 'test', model: null, effort: null, contextTier: null, mode: 'interactive',
    status: { kind: 'thinking', label: 'Thinking', detail: null, busy: true, attention: false },
    intent: null, name: null, deferred: false, incognito: false, tokensIn: 0, tokensOut: 0,
    context: null, toolCount: 0, turns: 0, changedFiles: [], busySince: null, mission: null,
    canvases: [], apps: [], attachments: [], autoApprove: false, pending: 0, memoryUsed: 0,
    subagentsActive: 0, project: 'repo', projectKey: 'repo', sentHistory: [], queued: [], canRewind: false, rewind: null, handoff: null, resumable: true, premiumCost: null,
  },
};
const entry = (name: string): DirEntry => ({ name, path: `C:\\repo\\${name}`, isDir: false, size: 0, modified: 0 });

function type(text: string) {
  const input = screen.getByRole<HTMLTextAreaElement>('combobox', { name: 'Message' });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text, selectionStart: text.length, selectionEnd: text.length } });
  return input;
}

beforeEach(() => {
  vi.clearAllMocks();
  browser.web = false;
  vi.mocked(act).mockResolvedValue(null);
  vi.mocked(completePath).mockResolvedValue([]);
  vi.mocked(newSession).mockResolvedValue(2);
  useUi.setState({ drafts: {}, sending: {}, bays: [], app: null, focusTick: {}, toasts: [] });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe('starting a session in a folder', () => {
  const starting: AgentDto = {
    ...bay.agent!, sessionId: null, resumable: false, inRepo: true,
    status: { kind: 'booting', label: 'Starting', detail: null, busy: true, attention: false },
  };
  const view = (agent: AgentDto) => <AgentBay visible bay={{ ...bay, agent }} />;
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    useUi.setState({ transcripts: {} });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the centered composer and Git choices immediately and keeps the same input when ready', async () => {
    const { rerender } = render(view(starting));
    const box = screen.getByRole<HTMLTextAreaElement>('combobox', { name: 'Message' });
    const hint = box.placeholder;
    expect(box.closest('.chat.fresh')).not.toBeNull();
    expect(screen.getByRole('radio', { name: /In a separate copy/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(box));
    type('Check the build');
    box.setSelectionRange(6, 9);

    rerender(view({ ...starting, sessionId: 'new', status: { ...starting.status, kind: 'idle', label: 'Ready', busy: false } }));
    expect(screen.getByRole('combobox', { name: 'Message' })).toBe(box);
    expect(document.activeElement).toBe(box);
    expect([box.placeholder, box.selectionStart, box.selectionEnd]).toEqual([hint, 6, 9]);
    expect(act).not.toHaveBeenCalled();
  });

  it('switches to the transcript when the first message is sent before startup finishes', async () => {
    render(view({ ...starting, inRepo: false }));
    expect(screen.queryByRole('radio')).toBeNull();
    type('Check the build');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'send', bay: 1, text: 'Check the build', queue: false }));
    reactAct(() => useUi.setState({ transcripts: { 1: [{ type: 'user', text: 'Check the build', files: [] }] } }));
    expect(screen.getByText('Check the build')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  });

  it('does not show the welcome screen while loading an existing conversation', () => {
    render(view({ ...starting, sessionId: 'existing', resumable: true }));
    expect(screen.getByRole('combobox', { name: 'Message' }).closest('.chat.fresh')).toBeNull();
  });

  it('previews a slow send without adding transcript items and hands off to exactly one echo', async () => {
    let finish!: () => void;
    vi.mocked(act).mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(null); }));
    useUi.setState({ bays: [{ ...bay, agent: starting }] });
    render(view(starting));
    fireEvent.keyDown(type('First message'), { key: 'Enter' });
    expect(screen.getByText('First message')).toBeTruthy();
    expect(useUi.getState().transcripts[1]).toBeUndefined();
    const next = type('Next draft');
    reactAct(() => useUi.setState({ transcripts: { 1: [{ type: 'user', text: 'First message', files: [] }] } }));
    expect(screen.getAllByText('First message')).toHaveLength(1);
    await reactAct(async () => finish());
    expect(next.value).toBe('Next draft');
    expect(useUi.getState().sending[1]).toBeUndefined();
  });

  it('returns a rejected message without losing a newer draft', async () => {
    let reject!: () => void;
    vi.mocked(act).mockImplementationOnce(() => new Promise((resolve) => { reject = () => resolve(undefined); }));
    useUi.setState({ bays: [{ ...bay, agent: starting }] });
    render(view(starting));
    fireEvent.keyDown(type('Original'), { key: 'Enter' });
    type('New idea');
    await reactAct(async () => reject());
    expect(screen.getByRole<HTMLTextAreaElement>('combobox', { name: 'Message' }).value).toBe('Original\n\nNew idea');
    expect(useUi.getState().sending[1]).toBeUndefined();
  });
});

describe('composer file completion', () => {
  it('selects with the keyboard without sending, then attaches the file before sending', async () => {
    vi.mocked(completePath).mockResolvedValue([entry('a.ts'), entry('My File.ts')]);
    render(<Composer bay={bay} />);
    const input = type('Read @');
    await screen.findByRole('option', { name: 'a.ts' });
    expect(completePath).toHaveBeenCalledWith('C:\\repo\\', '');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(useUi.getState().drafts[1]).toBe('Read @');
    fireEvent.keyDown(input, { key: 'Tab' });
    await waitFor(() => expect(input.value).toBe('Read @"C:\\repo\\My File.ts" '));
    expect(act).toHaveBeenCalledTimes(0);
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    expect(vi.mocked(act).mock.calls.map(([action]) => action)).toEqual([
      { type: 'attach', bay: 1, paths: ['C:\\repo\\My File.ts'] },
      { type: 'send', bay: 1, text: 'Read @"C:\\repo\\My File.ts"', queue: false },
    ]);
  });

  it('dismisses the picker without stopping a running agent or losing the draft', async () => {
    vi.mocked(completePath).mockResolvedValue([entry('a.ts')]);
    render(<Composer bay={bay} />);
    const input = type('@a');
    await screen.findByRole('option');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(useUi.getState().drafts[1]).toBe('@a');
    expect(act).toHaveBeenCalledTimes(0);
  });

  it('ignores stale requests and shows directory errors instead of stale matches', async () => {
    let finishOld!: (entries: DirEntry[]) => void;
    vi.mocked(completePath).mockImplementation((_dir, prefix) => {
      if (prefix === 'old') return new Promise((resolve) => { finishOld = resolve; });
      if (prefix === 'bad') return Promise.reject(new Error('Access denied'));
      return Promise.resolve([entry('new.ts')]);
    });
    render(<Composer bay={bay} />);
    type('@old');
    await waitFor(() => expect(completePath).toHaveBeenCalledWith('C:\\repo\\', 'old'));
    type('@new');
    await screen.findByRole('option', { name: 'new.ts' });
    await reactAct(async () => finishOld([entry('old.ts')]));
    expect(screen.queryByRole('option', { name: 'old.ts' })).toBeNull();
    type('@bad');
    await screen.findByText('Error: Access denied');
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('keeps the draft and does not send if a mentioned file cannot be attached', async () => {
    vi.mocked(act).mockResolvedValue(undefined);
    render(<Composer bay={bay} />);
    const text = 'Read @"C:\\repo\\missing.ts"';
    fireEvent.keyDown(type(text), { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledTimes(1));
    expect(vi.mocked(act).mock.calls[0][0].type).toBe('attach');
    expect(useUi.getState().drafts[1]).toBe(text);
  });

  it('carries home-screen file mentions into the new session before sending', async () => {
    render(<Composer bay={null} />);
    const text = 'Read @"C:\\repo\\a.ts"';
    fireEvent.keyDown(type(text), { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    expect(newSession).toHaveBeenCalledWith();
    expect(vi.mocked(act).mock.calls.map(([action]) => action)).toEqual([
      { type: 'attach', bay: 2, paths: ['C:\\repo\\a.ts'] },
      { type: 'send', bay: 2, text, queue: false },
    ]);
    expect(useUi.getState().drafts[0]).toBe('');
    expect(useUi.getState().drafts[2]).toBe('');
  });
});

describe('composer command completion', () => {
  it('tracks the selected command from the message box and dismisses the list when focus leaves', () => {
    render(<Composer bay={bay} />);
    const input = type('/');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    const command = screen.getByRole('option', { selected: true });
    expect(command.textContent).toContain('/new');
    expect(input.getAttribute('aria-activedescendant')).toBe(command.id);
    fireEvent.blur(input);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input.value).toBe('/');
    expect(newSession).not.toHaveBeenCalled();
  });
});

describe('composer steering', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reveals tools without submitting or replacing the mobile draft, then folds on the next keyboard opening', () => {
    browser.web = true;
    vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
    const view = (open: boolean) => <ComposerKeyboard value={open}><Composer bay={bay} /></ComposerKeyboard>;
    const { rerender } = render(view(false));
    const box = type('Keep --exactCase');
    expect(box.getAttribute('autocorrect')).toBe('off');
    expect(box.getAttribute('writingsuggestions')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Show message tools' })).toBeNull();
    rerender(view(true));
    fireEvent.click(screen.getByRole('button', { name: 'Show message tools' }));
    expect(screen.getByRole('button', { name: 'Hide message tools' }).getAttribute('aria-expanded')).toBe('true');
    rerender(view(false));
    rerender(view(true));
    expect(screen.getByRole('button', { name: 'Show message tools' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('combobox', { name: 'Message' })).toBe(box);
    expect(box.value).toBe('Keep --exactCase');
    expect(act).not.toHaveBeenCalled();
  });

  it('offers a tap to queue without desktop shortcuts in the mobile hint', async () => {
    browser.web = true;
    const media = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', () => media);
    render(<Composer bay={bay} />);
    const box = screen.getByRole<HTMLTextAreaElement>('combobox', { name: 'Message' });
    expect(box.placeholder).not.toMatch(/Ctrl|Esc/);
    type('Check the logs next');
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    const queue = vi.mocked(showMenu).mock.calls[0][1].find((item) => 'label' in item && item.label === 'Queue for after this turn');
    if (!queue || !('onSelect' in queue)) throw new Error('No queue action');
    reactAct(() => queue.onSelect());
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'send', bay: 1, text: 'Check the logs next', queue: true }));
    expect(box.value).toBe('');

    media.matches = false;
    reactAct(() => { media.dispatchEvent(new Event('change')); });
    expect(box.placeholder).toContain('Ctrl+Enter');
    expect(box.hasAttribute('autocorrect')).toBe(false);
    expect(box.getAttribute('spellcheck')).toBe('true');
  });

  it('steers a working agent with Enter and queues with Ctrl+Enter', async () => {
    render(<Composer bay={bay} />);
    fireEvent.keyDown(type('Use tabs'), { key: 'Enter' });
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'send', bay: 1, text: 'Use tabs', queue: false }));
    fireEvent.keyDown(type('Then run it'), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'send', bay: 1, text: 'Then run it', queue: true }));
  });
});

describe('composer focus', () => {
  it('takes the keyboard when asked, and not again when its bay is shown again', async () => {
    const { rerender } = render(
      <Activity mode="visible">
        <Composer bay={bay} />
      </Activity>,
    );
    const box = screen.getByRole('combobox', { name: 'Message' });
    reactAct(() => focusComposer(1));
    await waitFor(() => expect(document.activeElement).toBe(box));
    box.blur();
    rerender(
      <Activity mode="hidden">
        <Composer bay={bay} />
      </Activity>,
    );
    rerender(
      <Activity mode="visible">
        <Composer bay={bay} />
      </Activity>,
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(document.activeElement).not.toBe(box);
  });
});

describe('composer /cd', () => {
  it('moves the session to a folder typed from where it is, home, or one picked', async () => {
    useUi.setState({ app: { home: 'C:\\Users\\me', defaultDir: 'C:\\repo' } as any });
    render(<Composer bay={bay} />);
    fireEvent.keyDown(type('/cd ..\\web'), { key: 'Enter' });
    await waitFor(() => expect(changeFolder).toHaveBeenCalledWith(1, 'C:\\repo\\..\\web'));
    fireEvent.keyDown(type('/cd ~\\code'), { key: 'Enter' });
    await waitFor(() => expect(changeFolder).toHaveBeenLastCalledWith(1, 'C:\\Users\\me\\code'));
    fireEvent.keyDown(type('/cd "D:\\Work Items"'), { key: 'Enter' });
    await waitFor(() => expect(changeFolder).toHaveBeenLastCalledWith(1, 'D:\\Work Items'));
    fireEvent.keyDown(type('/cd'), { key: 'Enter' });
    await waitFor(() => expect(changeFolder).toHaveBeenLastCalledWith(1));
    // Nothing goes to the agent, and the box is cleared.
    expect(act).not.toHaveBeenCalled();
    expect(useUi.getState().drafts[1]).toBe('');
  });
});

describe('composer image paste', () => {
  const shot = 'C:\\data\\pasted-images\\pasted-image-1.png';
  const image = (type = 'image/png') => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type });
  // jsdom has no DataTransfer; React reads the clipboardData the event is given.
  const paste = (files: File[], text = '') =>
    fireEvent.paste(screen.getByRole('combobox', { name: 'Message' }), { clipboardData: { getData: () => text, files, items: [] } });

  it('keeps a pasted screenshot and attaches it to the next message', async () => {
    vi.mocked(savePastedImage).mockResolvedValue(shot);
    render(<Composer bay={bay} />);
    expect(paste([image()])).toBe(false);
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'attach', bay: 1, paths: [shot] }));
    expect(Array.from(vi.mocked(savePastedImage).mock.calls[0][0])).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('pastes text as text, even with a picture alongside', () => {
    render(<Composer bay={bay} />);
    expect(paste([image()], 'A1\tB1')).toBe(true);
    expect(savePastedImage).toHaveBeenCalledTimes(0);
  });

  it('opens one session for images pasted on the home screen and carries the draft over', async () => {
    vi.mocked(savePastedImage).mockResolvedValue(shot);
    render(<Composer bay={null} />);
    type('What is wrong here?');
    paste([image()]);
    paste([image()]);
    await waitFor(() => expect(act).toHaveBeenCalledTimes(2));
    expect(newSession).toHaveBeenCalledTimes(1);
    for (const [action] of vi.mocked(act).mock.calls) expect(action).toEqual({ type: 'attach', bay: 2, paths: [shot] });
    expect(useUi.getState().drafts).toEqual({ 0: '', 2: 'What is wrong here?' });
  });

  it('reports an image it cannot keep without opening a session', async () => {
    vi.mocked(savePastedImage).mockRejectedValue('Graysense can paste PNG, JPEG, GIF and WebP images.');
    render(<Composer bay={null} />);
    paste([image('image/svg+xml')]);
    await waitFor(() => expect(useUi.getState().toasts.map((t) => t.text)).toEqual(['Graysense can paste PNG, JPEG, GIF and WebP images.']));
    expect(newSession).toHaveBeenCalledTimes(0);
    expect(act).toHaveBeenCalledTimes(0);
  });
});

describe('composer attach on the home screen', () => {
  it('opens a session for the files you pick, with the draft', async () => {
    vi.mocked(pickFiles).mockResolvedValue(['C:\\repo\\spec.md']);
    render(<Composer bay={null} />);
    type('Review this spec');
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    const items = vi.mocked(showMenu).mock.calls[0][1] as { label?: string; onSelect?: () => void }[];
    items.find((i) => i.label === 'Attach files…')!.onSelect!();
    await waitFor(() => expect(act).toHaveBeenCalledWith({ type: 'attach', bay: 2, paths: ['C:\\repo\\spec.md'] }));
    expect(newSession).toHaveBeenCalledTimes(1);
    expect(useUi.getState().drafts).toEqual({ 0: '', 2: 'Review this spec' });
  });

  it('offers device files and photos in the remote composer and waits for the upload before allowing Send', async () => {
    browser.web = true;
    let finish!: (path: string) => void;
    browser.upload.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    render(<Composer bay={bay} />);
    const box = type('Read the spec');
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    const items = vi.mocked(showMenu).mock.calls[0][1] as { label?: string; onSelect?: () => void }[];
    expect(items.some((i) => i.label?.startsWith('Attach'))).toBe(false);
    const input = screen.getByLabelText<HTMLInputElement>('Upload from this device');
    const choose = vi.spyOn(input, 'click');
    items.find((i) => i.label === 'Upload photos…')!.onSelect!();
    expect(input.accept).toBe('image/*');
    items.find((i) => i.label === 'Upload files…')!.onSelect!();
    expect(input.accept).toBe('');
    expect(choose).toHaveBeenCalledTimes(2);
    const file = new File(['example'], 'spec.txt');
    fireEvent.change(input, { target: { files: [file] } });
    expect(screen.getByText(/Uploading spec.txt/)).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(act).not.toHaveBeenCalled();
    await reactAct(async () => finish('C:\\uploads\\spec.txt'));
    expect(act).toHaveBeenCalledExactlyOnceWith({ type: 'attach', bay: 1, paths: ['C:\\uploads\\spec.txt'] });
    expect(box.value).toBe('Read the spec');
    expect(pickFiles).not.toHaveBeenCalled();
  });
});
