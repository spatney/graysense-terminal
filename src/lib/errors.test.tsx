import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Boundary } from '../components/ui';
import { installErrorLog } from './errors';

const invoke = vi.hoisted(() => vi.fn(async (_command: string, _args: { text: string }) => null));
vi.mock('./platform', () => ({ native: { invoke }, invoke, web: false }));

afterEach(cleanup);

it('logs each thing that goes wrong in the page once', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  installErrorLog();
  const logged = () => invoke.mock.calls.map(([, { text }]) => text.split('\n')[0]);
  const fail = (message: string, error?: Error) => window.dispatchEvent(new ErrorEvent('error', { message, error }));
  const broken = new Error('no such bay');
  fail('Uncaught Error: no such bay', broken);
  fail('Uncaught Error: no such bay', broken);
  fail('ResizeObserver loop completed with undelivered notifications.');
  window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'That tab is closed.' }));
  function Broken(): never {
    throw new Error('bad item');
  }
  render(<Boundary label="This session"><Broken /></Boundary>);
  expect(logged()).toEqual(['Uncaught: Error: no such bay', 'Unhandled: That tab is closed.', 'This session crashed: Error: bad item']);
  // Something that fails differently each time doesn't fill the log.
  for (let i = 0; i < 100; i++) fail(`Frame ${i} failed`);
  expect(logged()).toHaveLength(50);
});
