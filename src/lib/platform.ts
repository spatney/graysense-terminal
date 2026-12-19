import type { InvokeArgs } from '@tauri-apps/api/core';
import type { TerminalFrame } from '../remote/app/protocol';

// The dev server serves both entry points. The production browser build must
// never import the native bridge or fall back to it after disconnecting.
export const web = import.meta.env.MODE === 'remote' || (import.meta.env.DEV && typeof document !== 'undefined' && document.documentElement.hasAttribute('data-remote'));
export const native = web ? null : await import('./native');

export interface RemoteBackend {
  invoke: (method: string, args?: InvokeArgs) => Promise<unknown>;
  upload: (bay: number | null, file: File, signal: AbortSignal, progress: (bytes: number) => void) => Promise<string>;
  terminal: (bay: number, update: (frame: TerminalFrame) => void) => () => void;
  disconnect: () => void;
}

let remote: RemoteBackend | undefined;

export function installBackend(backend: RemoteBackend) {
  if (native || remote) throw new Error('This window already has a backend.');
  remote = backend;
  return () => { if (remote === backend) remote = undefined; };
}

export function attachTerminal(bay: number, update: (frame: TerminalFrame) => void) {
  if (!remote) throw new Error('Not connected to Graysense.');
  return remote.terminal(bay, update);
}

export function disconnectRemote() {
  remote?.disconnect();
}

export const uploadAttachment: RemoteBackend['upload'] = async (...args) => {
  if (!remote) throw new Error('Not connected to Graysense.');
  return remote.upload(...args);
};

export async function invoke<T>(method: string, args?: InvokeArgs): Promise<T> {
  if (native) return native.invoke<T>(method, args);
  if (!remote) throw new Error('Not connected to Graysense.');
  return await remote.invoke(method, args) as T;
}

export async function openUrl(url: string) {
  if (native) return native.openUrl(url);
  if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
}
