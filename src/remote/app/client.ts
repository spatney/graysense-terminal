import { type RemoteBackend } from '../../lib/platform';
import { toast, useUi, withToasts } from '../../lib/store';
import type { Action, ItemDto } from '../../lib/types';
import type { Client } from '../relay';
import { randomId } from '../pairing';
import { type AppCall, base64, fromBase64, isSharedOverlay, type SharedUi, type TerminalFrame, type Ui, type UiChange, UPLOAD_LIMIT, UPLOAD_PART } from './protocol';

/** Browser-local changes that aren't core actions. Do not forward arbitrary store patches. */
function edits(s: Ui, prev: Ui) {
  const out: UiChange[] = [];
  if (s.reviewDraft && s.reviewDraft !== prev.reviewDraft) out.push({ key: 'reviewDraft', value: s.reviewDraft });
  if (s.overlay !== prev.overlay) {
    if (isSharedOverlay(s.overlay)) out.push({ key: 'overlay', value: s.overlay });
    else if (isSharedOverlay(prev.overlay)) out.push({ key: 'overlay', value: null });
  }
  if (s.drafts !== prev.drafts) {
    for (const bay of new Set([...Object.keys(s.drafts), ...Object.keys(prev.drafts)].map(Number))) {
      const before = prev.drafts[bay] ?? '';
      const value = s.drafts[bay] ?? '';
      if (value !== before) out.push({ key: 'drafts', bay, before, value });
    }
  }
  if (s.dock !== prev.dock) for (const [id, value] of Object.entries(s.dock)) {
    if (value !== prev.dock[+id]) out.push({ key: 'dock', bay: +id, value });
  }
  if (s.drawer !== prev.drawer) for (const [id, value] of Object.entries(s.drawer)) {
    if (value !== prev.drawer[+id]) out.push({ key: 'drawer', bay: +id, value });
  }
  for (const key of ['drawerHeight', 'settingsCat', 'memoryTab', 'revealMission', 'revealMemory', 'revealEdit', 'captureTick', 'settingsLink'] as const) {
    if (s[key] !== prev[key]) out.push({ key, value: s[key] });
  }
  return out;
}

function actionCall(action: Action): AppCall {
  const s = useUi.getState();
  if (action.type === 'rewindStart' || action.type === 'reply') {
    const item = s.transcripts[action.bay]?.[action.index];
    return {
      kind: 'action', action,
      eventId: item?.type === 'user' ? item.eventId ?? undefined : undefined,
      requestId: item && 'requestId' in item ? item.requestId : undefined,
    };
  }
  return { kind: 'action', action };
}

export function browserBackend(client: Client, epoch: string, disconnect: () => void) {
  let live = true;
  let applying = false;
  let state: SharedUi;
  let queue = Promise.resolve();
  let batch: UiChange[] | undefined;
  let pending = 0;
  let conflict = false;
  let uploading = false;
  const previews = new Map<string, File>();
  const listeners = new Map<number, (frame: TerminalFrame) => void>();

  // Serialize requests: desktop code often opens a session, then immediately
  // focuses it or sends its first message. Draft updates travel in that order too.
  function enqueue<T>(run: () => Promise<T>) {
    const task = queue.then(() => {
      if (!live) throw new Error('The shared view closed.');
      return run();
    });
    queue = task.then(() => {}, () => {});
    return task;
  }
  const send = (call: AppCall) => client.send({ type: 'app', epoch, call });
  const backend: RemoteBackend = {
    disconnect,
    terminal(bay, update) {
      listeners.set(bay, update);
      if (state.terminals[bay]) update(state.terminals[bay]);
      return () => listeners.delete(bay);
    },
    async upload(bay, file, signal, progress) {
      if (uploading) throw new Error('Wait for the current upload to finish.');
      if (!file.size || file.size > Math.min(UPLOAD_LIMIT, state.uploadLimit ?? UPLOAD_LIMIT)) throw new Error('Choose a non-empty file up to 10 MB.');
      const { name, size } = file;
      if (!name || name.length > 120 || /[/\\:\x00-\x1f]/.test(name)) throw new Error('Choose a file with a simple name of up to 120 characters.');
      const sessionId = bay == null ? null : state.bays.find((b) => b.id === bay)?.agent?.sessionId;
      const check = () => {
        signal.throwIfAborted();
        if (!live || sessionId === undefined || (bay == null ? state.bays.length > 0 : state.bays.find((b) => b.id === bay)?.agent?.sessionId !== sessionId)) {
          throw new Error('The chat changed. Choose the file again.');
        }
      };
      check();
      uploading = true;
      const id = randomId();
      let partial = false;
      try {
        let result: unknown;
        if (!state.uploadLimit) {
          // Older hosts already accept clipboard images, but cannot save arbitrary files.
          if (!/^image\/(png|jpeg|gif|webp)$/i.test(file.type)) throw new Error('Update Graysense on the host to upload files. This version only accepts images.');
          const bytes = base64(new Uint8Array(await file.arrayBuffer()));
          result = await enqueue(() => {
            check();
            return send({ kind: 'query', name: 'save_pasted_image', args: { bytes } });
          });
        } else {
          for (let offset = 0; offset < size; offset += UPLOAD_PART) {
            check();
            const end = Math.min(offset + UPLOAD_PART, size);
            const bytes = base64(new Uint8Array(await file.slice(offset, end).arrayBuffer()));
            batch = undefined;
            result = await enqueue(() => {
              check();
              return send({ kind: 'upload', id, bay, sessionId: sessionId ?? null, name, size, offset, bytes });
            });
            partial = end < size;
            progress(end);
          }
        }
        check();
        if (typeof result !== 'string' || !result) throw new Error('The host did not save this file.');
        // The uploading device already has the image. Avoid a second trip for its thumbnail.
        if (file.type.startsWith('image/')) {
          previews.set(result, file);
          if (previews.size > 8) previews.delete(previews.keys().next().value!);
        }
        return result;
      } finally {
        uploading = false;
        if (partial && live) await enqueue(() => send({ kind: 'cancelUpload', id }));
      }
    },
    async invoke(method, args) {
      batch = undefined;
      const params = args instanceof Uint8Array ? { bytes: base64(args) } : args ?? {};
      if (method === 'read_image' && 'path' in params && typeof params.path === 'string') {
        const file = previews.get(params.path);
        if (file) return file.arrayBuffer();
      }
      if (method === 'read_session_file' && !state.fileEditor && 'path' in params) {
        const text = await enqueue(() => send({ kind: 'query', name: 'read_text', args: { path: params.path } }));
        if (typeof text !== 'string') throw new Error('No text preview for this file.');
        return { text, revision: null, readOnly: 'Preview only (up to 256 KB). Update Graysense on the host to edit.' };
      }
      let call: AppCall;
      if (method === 'act' && 'action' in params) {
        call = actionCall(params.action as Action);
      } else if ((method === 'terminal_write' || method === 'terminal_clear' || method === 'terminal_restart') && 'bay' in params) {
        const bay = Number(params.bay);
        const frame = state.terminals[bay];
        if (!frame) throw new Error('The terminal is not connected.');
        const op = method === 'terminal_write' ? 'write' : method === 'terminal_clear' ? 'clear' : 'restart';
        call = { kind: 'terminal', bay, generation: frame.generation, op, data: 'data' in params ? String(params.data) : undefined };
      } else {
        call = { kind: 'query', name: method, args: params as Record<string, unknown> };
      }
      if (method.startsWith('pick_')) toast('info', 'Complete the file picker on the host.');
      return enqueue(async () => {
        if (conflict && call.kind === 'action' && (call.action.type === 'send' || call.action.type === 'newSession')) {
          conflict = false;
          throw new Error('Review the new draft on the host before sending.');
        }
        const result = await send(call);
        return method === 'read_image' && typeof result === 'string' ? fromBase64(result).buffer : result;
      });
    },
  };

  function update(next: SharedUi) {
    if (!live) return;
    applying = true;
    try {
      const before = state;
      state = next;
      const { transcripts, terminals, toasts, overlay, uploadLimit: _uploadLimit, fileEditor: _fileEditor, ...rest } = next;
      const patch: Partial<Ui> = { ...rest, ready: true };
      const current = useUi.getState().overlay;
      if (!pending && (!current || isSharedOverlay(current))) patch.overlay = overlay;
      if (transcripts !== before?.transcripts) {
        patch.transcriptFrom = {};
        patch.transcripts = {};
        for (const p of transcripts) {
          const items = new Array<ItemDto>(p.len);
          for (const [index, item] of p.items) items[index] = item;
          patch.transcripts[p.bay] = items;
          patch.transcriptFrom[p.bay] = p.from;
        }
      }
      if (toasts !== before?.toasts) {
        const incoming = toasts.filter((t) => !before?.toasts.some((p) => p.id === t.id && p.text === t.text));
        patch.toasts = withToasts(useUi.getState().toasts, incoming);
      }
      // Do not replace a keystroke with the echo of an earlier keystroke.
      if (pending) {
        delete patch.drafts;
        delete patch.drawer;
        delete patch.dock;
        delete patch.reviewDraft;
      }
      useUi.setState(patch);
      if (terminals !== before?.terminals) {
        for (const [id, render] of listeners) {
          const frame = terminals[id];
          const old = before?.terminals[id];
          if (frame && (frame.screen !== old?.screen || frame.generation !== old?.generation || frame.cols !== old?.cols ||
            frame.rows !== old?.rows || frame.exited !== old?.exited)) render(frame);
        }
      }
    } finally {
      applying = false;
    }
  }

  const off = useUi.subscribe((s, prev) => {
    if (applying || !live) return;
    const changes = edits(s, prev);
    if (!changes.length) return;
    if (!batch) {
      const current: UiChange[] = [];
      batch = current;
      pending++;
      void enqueue(async () => {
        if (batch === current) batch = undefined;
        try {
          await send({ kind: 'ui', changes: current });
          if (current.some((c) => c.key === 'drafts')) conflict = false;
        } catch (e) {
          conflict = true;
          if (live) toast('error', String(e));
        } finally {
          if (!--pending && live) update(state);
        }
      }).catch((e) => { if (live) toast('error', String(e)); });
    }
    for (const change of changes) {
      const last = batch.find((c) => c.key === change.key && (!('bay' in c) || ('bay' in change && c.bay === change.bay)));
      if (last) last.value = change.value;
      else batch.push(change);
    }
  });
  return {
    backend, update,
    close() {
      live = false;
      off();
      listeners.clear();
      previews.clear();
      useUi.setState(useUi.getInitialState(), true);
    },
  };
}
