import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { attachTo, readSessionFile, saveSessionFile } from '../lib/api';
import FileViewer from './FileViewer';

vi.mock('../lib/api', () => ({ act: vi.fn(), attachTo: vi.fn(), readSessionFile: vi.fn(), saveSessionFile: vi.fn() }));
vi.mock('../lib/platform', () => ({ native: null, web: true }));
const path = 'C:\\repo\\notes.txt';
const file = { text: 'first\r\nsecond\r\nthird', revision: 'r1', readOnly: null };
const button = (name: string) => screen.getByRole('button', { name });

beforeAll(() => {
  // jsdom has no layout for the text ranges CodeMirror measures between frames.
  Range.prototype.getClientRects = () => document.body.getClientRects();
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.mocked(readSessionFile).mockResolvedValue(file);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('starts read-only, refits the same document on a fold and attaches just the selected lines', async () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => media);
  render(<FileViewer bay={7} path={path} onClose={vi.fn()} />);
  const content = await screen.findByRole('textbox', { name: 'notes.txt' });
  const view = EditorView.findFromDOM(content)!;
  expect(content.getAttribute('contenteditable')).toBe('false');
  expect(document.activeElement).not.toBe(content);
  expect(button('Wrap lines').getAttribute('aria-pressed')).toBe('true');
  act(() => view.dispatch({ selection: { anchor: 2, head: view.state.doc.line(3).from } }));
  act(() => { media.matches = false; media.dispatchEvent(new Event('change')); });
  expect(button('Wrap lines').getAttribute('aria-pressed')).toBe('false');
  expect(EditorView.findFromDOM(content)).toBe(view);
  expect(readSessionFile).toHaveBeenCalledTimes(1);
  fireEvent.click(button('Attach lines 1–2'));
  expect(attachTo).toHaveBeenCalledWith(7, path, [1, 2]);
});

it('saves a snapshot, keeps newer typing dirty, and warns before abandoning a failed save', async () => {
  const close = vi.fn();
  render(<FileViewer bay={7} path={path} onClose={close} />);
  const content = await screen.findByRole('textbox', { name: 'notes.txt' });
  const view = EditorView.findFromDOM(content)!;
  fireEvent.click(button('Edit'));
  expect(view.state.readOnly).toBe(false);
  const type = (insert: string) => act(() => view.dispatch({ changes: { from: view.state.doc.length, insert } }));
  type('!');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  fireEvent.click(button('Undo'));
  expect(screen.queryByText('Unsaved changes')).toBeNull();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  fireEvent.click(button('Redo'));
  expect(saveSessionFile).not.toHaveBeenCalled();
  let finish!: (value: string) => void;
  vi.mocked(saveSessionFile).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  fireEvent.keyDown(content, { key: 's', ctrlKey: true });
  expect(saveSessionFile).toHaveBeenCalledExactlyOnceWith(7, path, 'r1', 'first\nsecond\nthird!');
  type('?');
  await act(async () => finish('r2'));
  expect(screen.getByText('Unsaved changes')).toBeTruthy();
  vi.mocked(saveSessionFile).mockRejectedValueOnce('Changed on disk');
  fireEvent.click(button('Save'));
  expect(saveSessionFile).toHaveBeenLastCalledWith(7, path, 'r2', 'first\nsecond\nthird!?');
  expect(await screen.findByText('Changed on disk')).toBeTruthy();
  fireEvent.click(button('Reload'));
  fireEvent.click(button('Keep editing'));
  expect(readSessionFile).toHaveBeenCalledTimes(1);
  expect(view.state.doc.toString()).toBe('first\nsecond\nthird!?');
  fireEvent.keyDown(content, { key: 'Escape' });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(button('Discard'));
  expect(close).toHaveBeenCalledTimes(1);
});

it('keeps minified output horizontally virtualized on phones', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
  const text = `// generated\n${'value,'.repeat(15000)}\n`;
  vi.mocked(readSessionFile).mockResolvedValueOnce({ ...file, text });
  render(<FileViewer bay={7} path={path} onClose={vi.fn()} />);
  const content = await screen.findByRole('textbox', { name: 'notes.txt' });
  const view = EditorView.findFromDOM(content)!;
  expect(view.state.doc.length).toBe(text.length);
  expect(view.lineWrapping).toBe(false);
  expect(content.textContent!.length).toBeLessThan(text.length / 2);
});

it('renders Markdown, and never lets a short preview become a save', async () => {
  vi.mocked(readSessionFile).mockResolvedValueOnce({ text: '# Details', revision: null, readOnly: 'Preview only' });
  render(<FileViewer bay={7} path="C:\\repo\\details.md" onClose={vi.fn()} />);
  expect(await screen.findByRole('heading', { name: 'Details' })).toBeTruthy();
  fireEvent.click(button('View source'));
  expect(screen.getByText('Preview only')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 's', metaKey: true });
  expect(saveSessionFile).not.toHaveBeenCalled();
});

it('finds a match without enabling edits and closes find before the file', async () => {
  const close = vi.fn();
  render(<FileViewer bay={7} path={path} onClose={close} />);
  const view = EditorView.findFromDOM(await screen.findByRole('textbox', { name: 'notes.txt' }))!;
  fireEvent.click(button('Find in file'));
  const input = screen.getByRole('textbox', { name: 'Find in file' });
  fireEvent.input(input, { target: { value: 'third' } });
  fireEvent.click(button('Next match'));
  expect(view.state.selection.main.from).toBe(view.state.doc.line(3).from);
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect(input.isConnected).toBe(false));
  expect(view.state.readOnly).toBe(true);
  expect(close).not.toHaveBeenCalled();
});
