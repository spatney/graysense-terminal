import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { loadHighlighter } from '../lib/highlight';
import { Connected } from './Connected';
import { RemoteAgent } from './RemoteAgent';
import type { Screen } from './relay';

const chat: Extract<Screen, { kind: 'agent' }> = {
  kind: 'agent', title: 'My chat', status: 'Ready', autoApprove: false,
  messages: [{ role: 'user', text: 'Show **this**' }, { role: 'assistant', text: '### Result\n\n**Done** [Docs](https://example.org)\n\n|name|value|\n|-|-|\n|x|1|\n\n```ts\nconst x = 1;\n```' }],
};
const client = { send: vi.fn(async () => {}), close: vi.fn() };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('formats older hosts’ replies, keeps input literal, and never embeds remote images or local links', async () => {
  await loadHighlighter();
  const view = { ...chat, messages: [...chat.messages, { role: 'assistant' as const, text: '![icon](https://example.org/logo.png) [path](file:///private) <iframe></iframe>' }] };
  const { container } = render(<RemoteAgent view={view} client={client} message="" setMessage={vi.fn()} />);
  expect(screen.getByText('Show **this**')).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Result' })).toBeTruthy();
  expect(screen.getByRole('table').textContent).toContain('value');
  expect(container.querySelector('.hljs-keyword')?.textContent).toBe('const');
  const link = screen.getByRole('link');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toContain('noreferrer');
  expect(container.querySelector('img, iframe')).toBeNull();
});

it('shows live thinking, expandable tool output and the exact approval independently of Markdown', () => {
  const view: typeof chat = {
    ...chat,
    messages: [{ role: 'assistant', text: '', work: { live: true, took: null, tokens: 0, parts: [
      { i: 1, t: 'step', item: { type: 'reasoning', text: '**Reading** the project', done: false } },
      { i: 2, t: 'step', item: { type: 'tool', family: 'shell', state: 'ok', label: 'Run tests', target: null, started: 0, elapsed: 1, diff: null, command: 'npm test', output: 'All passed' } },
    ] } }],
    request: { type: 'permission', id: 'choice', what: 'Run', details: 'echo **literal**', warning: null },
  };
  const { rerender } = render(<RemoteAgent view={view} client={client} message="" setMessage={vi.fn()} />);
  expect(screen.getByText('Reading').tagName).toBe('STRONG');
  fireEvent.click(screen.getByRole('button', { name: /Run tests/ }));
  expect(screen.getByText('npm test')).toBeTruthy();
  expect(screen.getByText('All passed')).toBeTruthy();
  expect(screen.getByText('echo **literal**').tagName).toBe('PRE');
  const work = view.messages[0].work!;
  rerender(<RemoteAgent view={{ ...view, messages: [{ ...view.messages[0], work: { ...work, live: false } }] }} client={client} message="" setMessage={vi.fn()} />);
  expect(screen.getByText('npm test')).toBeTruthy();
  expect(client.send).not.toHaveBeenCalled();
});

it('a small upward scroll pauses following, and new activity can be followed again', () => {
  const show = (view: typeof chat) => <RemoteAgent view={view} client={client} message="" setMessage={vi.fn()} />;
  const { rerender } = render(show(chat));
  const log = screen.getByLabelText('Conversation');
  Object.defineProperties(log, { clientHeight: { value: 400 }, scrollHeight: { value: 900 } });
  fireEvent.scroll(log, { target: { scrollTop: 485 } });
  expect(screen.getByRole('button', { name: 'Latest' })).toBeTruthy();
  rerender(show({ ...chat, messages: [...chat.messages, { role: 'assistant', text: 'More progress' }] }));
  expect(log.scrollTop).toBe(485);
  fireEvent.click(screen.getByRole('button', { name: 'New activity' }));
  expect(log.scrollTop).toBe(900);
  expect(screen.queryByRole('button', { name: 'New activity' })).toBeNull();
});

it('shows a pending message immediately without clearing subsequent typing on acknowledgement', async () => {
  let done!: () => void;
  client.send.mockImplementationOnce(() => new Promise<void>((resolve) => { done = resolve; }));
  const show = (view: typeof chat) => <Connected screen={view} client={client} disconnect={vi.fn()} />;
  const { rerender } = render(show(chat));
  const box = await screen.findByLabelText<HTMLTextAreaElement>('Message Copilot');
  fireEvent.change(box, { target: { value: 'Check the project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByText('Check the project')).toBeTruthy();
  expect(box.value).toBe('');
  fireEvent.change(box, { target: { value: 'Next question' } });
  await act(async () => done());
  rerender(show({ ...chat, messages: [...chat.messages, { key: 'u2', role: 'user', text: 'Check the project' }] }));
  expect(screen.getAllByText('Check the project')).toHaveLength(1);
  expect(box.value).toBe('Next question');
});

it('routes the controls to the displayed chat, keeping drafts separate when moving between sessions', async () => {
  const tabs = [1, 2].map((id) => ({ id, kind: 'agent' as const, title: `Chat ${id}`, folder: 'repo', state: 'idle', status: 'Ready' }));
  const workspace = { active: 1, tabs, folders: [{ id: null, label: 'Default' }, { id: 2, label: 'Other' }] };
  const controls = { model: 'quick', effort: 'low', models: [{ id: 'quick', name: 'Quick', efforts: ['low', 'high'], defaultEffort: 'low', multiplier: 1 }], canStop: true };
  const show = (active: number) => <Connected screen={{ ...chat, workspace: { ...workspace, active }, controls }} client={client} disconnect={vi.fn()} />;
  const { rerender } = render(show(1));
  const draft = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Copilot' });
  fireEvent.change(await screen.findByLabelText('Message Copilot'), { target: { value: 'Only for chat 1' } });
  draft().setSelectionRange(3, 5);
  const nav = within(screen.getByRole('complementary'));
  fireEvent.click(nav.getByText('Chat 2'));
  expect(client.send).toHaveBeenCalledWith({ type: 'select', id: 2, target: 1 });
  rerender(show(2));
  expect(draft().value).toBe('');
  await vi.waitFor(() => expect(nav.getByRole<HTMLButtonElement>('button', { name: 'New session' }).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText('Thinking effort'), { target: { value: 'high' } });
  expect(client.send).toHaveBeenCalledWith({ type: 'model', model: 'quick', effort: 'high', target: 2 });
  rerender(show(1));
  expect(draft().value).toBe('Only for chat 1');
  expect([draft().selectionStart, draft().selectionEnd]).toEqual([3, 5]);
});

it('shows how subagents are going as hosts up to 0.16 say it, without a way in it can not offer', () => {
  const old = (name: string, done: boolean | null) => ({ t: 'step', i: 0, item: { type: 'subagent', name, description: 'Look into it', done, tools: 3, current: 'view · app.ts' } });
  const parts = [old('running one', null), old('done one', true), old('failed one', false)].map((p, i) => ({ ...p, i }));
  const messages = [{ role: 'assistant', text: '', work: { live: true, took: null, tokens: 0, parts } }] as unknown as typeof chat.messages;
  const { container } = render(<RemoteAgent view={{ ...chat, messages }} client={client} message="" setMessage={vi.fn()} />);
  const cards = [...container.querySelectorAll('.sub-card')];
  expect(cards.map((c) => c.className.split(' ').at(-1))).toEqual(['running', 'done', 'failed']);
  expect(cards[0].textContent).toContain('view · app.ts');
  expect(cards[1].textContent).toContain('3 tool calls');
  expect(cards.every((c) => c.tagName === 'DIV')).toBe(true);
});
