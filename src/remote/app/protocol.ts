import type { Overlay, ReviewDraft, useUi } from '../../lib/store';
import type { Action, TranscriptPatch } from '../../lib/types';

export type Ui = ReturnType<typeof useUi.getState>;
export type SharedOverlay = Extract<Overlay, { kind: 'agents' | 'shortcuts' | 'usage' | 'workspaces' | 'worktree' | 'worktreeSetup' | 'whatsNew' | 'search' | 'palette' }>;

export function isSharedOverlay(o: Overlay | null): o is SharedOverlay {
  return !!o && ['agents', 'shortcuts', 'usage', 'workspaces', 'worktree', 'worktreeSetup', 'whatsNew', 'search', 'palette'].includes(o.kind);
}

export type TerminalFrame = { generation: string; cols: number; rows: number; screen: string; name: string; exited?: boolean };

// Each part gets its own relay acknowledgement and freshness check, even on mobile links.
export const UPLOAD_LIMIT = 10 * 1024 * 1024;
export const UPLOAD_PART = 384 * 1024;

export type SharedUi = Pick<Ui,
  | 'app' | 'settings' | 'bays' | 'sessions' | 'missions' | 'memory'
  | 'plugins' | 'mcp' | 'sync' | 'update' | 'stats' | 'cpuHistory' | 'activity' | 'toasts' | 'savedDraftSessions'
  | 'drafts' | 'reviewDraft' | 'dock' | 'drawer' | 'drawerHeight' | 'settingsCat' | 'memoryTab'
  | 'revealMission' | 'revealMemory' | 'revealEdit' | 'captureTick' | 'settingsLink'
> & Partial<Pick<Ui, 'subagents' | 'threads' | 'organizer'>>
  & { overlay: SharedOverlay | null; transcripts: TranscriptPatch[]; terminals: Record<number, TerminalFrame>; uploadLimit?: number; fileEditor?: boolean };

export type AppScreen = { kind: 'app'; epoch: string; state: SharedUi | null };

export type UiChange =
  | { key: 'overlay'; value: SharedOverlay | null }
  | { key: 'reviewDraft'; value: ReviewDraft }
  | { key: 'drafts'; bay: number; before: string; value: string }
  | { key: 'drawer'; bay: number; value: boolean }
  | { key: 'dock'; bay: number; value: Ui['dock'][number] }
  | { key: 'settingsCat' | 'memoryTab' | 'drawerHeight' | 'revealMission' | 'revealMemory' | 'revealEdit' | 'captureTick' | 'settingsLink'; value: unknown };

export type AppCall =
  | { kind: 'action'; action: Action; requestId?: string; eventId?: string }
  | { kind: 'ui'; changes: UiChange[] }
  | { kind: 'terminal'; bay: number; generation: string; op: 'write' | 'restart' | 'clear'; data?: string }
  | { kind: 'upload'; id: string; bay: number | null; sessionId: string | null; name: string; size: number; offset: number; bytes: string }
  | { kind: 'cancelUpload'; id: string }
  | { kind: 'query'; name: string; args: Record<string, unknown> };

export type AppInput = { type: 'app'; epoch: string; call: AppCall };

export function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// Store one JSON string per domain at each end. During streaming, send only the
// changed span, never the entire history or Memory on each keystroke.
type Change = [key: string, start: number, end: number, insert: string];
export type AppDelta = { kind: 'app'; epoch: string; changes: Change[] | null };

// A few new characters can sit between megabytes of unchanged chats. Compare whole
// chunks first, then find the exact UTF-16 offsets expected by existing clients.
function changedSpan(key: string, before: string, after: string): Change {
  const chunk = 2048;
  const n = Math.min(before.length, after.length);
  let start = 0;
  while (start + chunk <= n && before.slice(start, start + chunk) === after.slice(start, start + chunk)) start += chunk;
  while (start < n && before[start] === after[start]) start++;
  let a = before.length;
  let b = after.length;
  while (a - start >= chunk && b - start >= chunk && before.slice(a - chunk, a) === after.slice(b - chunk, b)) {
    a -= chunk;
    b -= chunk;
  }
  while (a > start && b > start && before[a - 1] === after[b - 1]) {
    a--;
    b--;
  }
  return [key, start, a, after.slice(start, b)];
}

export class AppWriter {
  private epoch = '';
  private previous = new Map<string, { value: unknown; json: string }>();

  encode({ epoch, state }: AppScreen): AppDelta {
    if (epoch !== this.epoch) {
      this.epoch = epoch;
      this.previous.clear();
    }
    if (!state) {
      this.previous.clear();
      return { kind: 'app', epoch, changes: null };
    }
    const changes: Change[] = [];
    for (const [key, value] of Object.entries(state)) {
      const old = this.previous.get(key);
      if (old && old.value === value) continue;
      const json = JSON.stringify(value);
      this.previous.set(key, { value, json });
      const before = old?.json ?? '';
      if (before === json) continue;
      changes.push(changedSpan(key, before, json));
    }
    return { kind: 'app', epoch, changes };
  }
}

export class AppReader {
  private epoch = '';
  private previous = new Map<string, string>();
  private state: SharedUi | null = null;
  private revision = 0;

  decode({ epoch, changes }: AppDelta, revision: number): AppScreen {
    if (revision !== ++this.revision) throw new Error('Missed a host update. Reconnect to refresh.');
    if (epoch !== this.epoch || !changes) {
      this.epoch = epoch;
      this.state = null;
      this.previous.clear();
    }
    if (changes) {
      const fields: Record<string, unknown> = Object.create(null);
      for (const [key, start, end, insert] of changes) {
        const before = this.previous.get(key) ?? '';
        const json = before.slice(0, start) + insert + before.slice(end);
        fields[key] = JSON.parse(json);
        this.previous.set(key, json);
      }
      const next = { ...this.state, ...fields };
      if (!next.app || !next.settings || !next.bays) throw new Error('Incomplete desktop snapshot.');
      this.state = next as SharedUi;
    }
    return { kind: 'app', epoch, state: this.state };
  }
}

// Firebase limits the size of a single value. A large initial state or image
// travels as ordered chunks of one authenticated envelope, never as extra keys.
const MAX_PACKET = 32 * 1024 * 1024;
export async function writePacket(packet: string, limit: number, write: (piece: string) => Promise<void>) {
  if (packet.length > MAX_PACKET) throw new Error('This transfer is too large for the relay.');
  if (packet.length <= limit) return write(packet);
  const size = limit - 24;
  for (let start = 0; start < packet.length; start += size) {
    const prefix = start + size < packet.length ? '~' : '!';
    await write(`${prefix}${start}:${packet.slice(start, start + size)}`);
  }
}

export function packetReader() {
  let buffer = '';
  return (piece: string): string | undefined => {
    if (piece[0] !== '~' && piece[0] !== '!') {
      if (buffer) throw new Error('Interrupted relay transfer.');
      return piece;
    }
    const prefix = `${piece[0]}${buffer.length}:`;
    if (!piece.startsWith(prefix) || piece.length <= prefix.length) throw new Error('Out-of-order relay transfer.');
    buffer += piece.slice(prefix.length);
    if (buffer.length > MAX_PACKET) throw new Error('Relay transfer is too large.');
    if (piece[0] === '~') return;
    const complete = buffer;
    buffer = '';
    return complete;
  };
}
