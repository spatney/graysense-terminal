import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { act, learnsIn, openSession, setProjectLearning, showSettings, tryAct } from '../../lib/api';
import { ago, agoLong, baseName, plural } from '../../lib/format';
import { needsReview as isReview } from '../../lib/notes';
import { type MemoryTab, setMemoryTab, toast, useUi } from '../../lib/store';
import type { MemoryDto, MemoryKind, MemoryStateDto, Settings } from '../../lib/types';
import { appRect } from '../../remote/viewport';
import { PageHead, PageTabs, usePageNarrow } from '../PageHead';
import { Shimmer } from '../Shimmer';
import { Icon, type MenuItem, Seg, Toggle, copyText, showMenu, useAutosize } from '../ui';
import { NotesView } from './NotesView';

type Filter = 'review' | 'all' | 'you' | 'project' | 'sessions' | 'rules' | 'deleted';
type CardAction = 'toggle' | 'copy' | 'pin' | 'edit' | 'delete' | 'restore' | 'purge' | 'accept' | 'dismiss';
type UiState = ReturnType<typeof useUi.getState>;
type Source = MemoryDto['sources'][number];
type SettingChanges = Partial<Record<keyof Settings, unknown>>;

interface Project {
  key: string;
  name: string;
}

/** The new-memory or edit form. Kept by the panel so it survives switching filters and tabs. */
interface Draft {
  /** The memory being edited, or null for a new one. */
  id: number | null;
  text: string;
  kind: MemoryKind;
  /** Project key, or null for everywhere. */
  scope: string | null;
  /** The user picked a scope, so it stops following the kind. */
  scopeTouched: boolean;
  error: string | null;
  saving: boolean;
}

interface Chip {
  id: Filter;
  label: string;
  tip: string;
  icon?: string;
}

const MAX_LEN = 280;
/** The Learned tab's filters (suggestions to review have a tab of their own). */
const FILTERS: Filter[] = ['all', 'you', 'project', 'sessions', 'rules', 'deleted'];

const KIND_ICON: Record<MemoryKind, string> = {
  preference: 'heart',
  fact: 'info',
  procedure: 'checklist',
  episode: 'history',
  rule: 'shield',
  note: 'note',
};

const KINDS: { value: MemoryKind; label: string; tip: string }[] = [
  { value: 'preference', label: 'Preference', tip: 'How you like to work' },
  { value: 'fact', label: 'Fact', tip: 'Something true about a project or your setup' },
  { value: 'procedure', label: 'How-to', tip: 'Commands, conventions and gotchas' },
];

const PLACEHOLDER: Partial<Record<MemoryKind, string>> = {
  preference: 'e.g. I prefer pnpm over npm',
  fact: 'e.g. The API server runs on port 8080',
  procedure: 'e.g. Run npm test before every commit',
  episode: 'What happened in this session',
};

const ORIGIN: Record<MemoryDto['origin'], { label: string; long: string }> = {
  user: { label: 'You', long: 'Added by you' },
  learned: { label: 'Learned', long: 'Learned from a conversation' },
  agent: { label: 'Agent', long: 'Saved by an agent' },
};

const VIEW_NOTE: Partial<Record<Filter, string>> = {
  review: "When agents pick up something they're not sure about, it waits here for a quick yes or no.",
  rules: 'Commands agents may run without asking, learned from your approvals.',
  deleted: "Kept for 30 days so learning doesn't bring them back.",
};

const EMPTY: Record<Filter, (project: Project | null) => { icon: string; title: string; body: string }> = {
  review: () => ({ icon: 'check-all', title: 'All caught up', body: "When your agents pick up something they're not sure about, it waits here for a quick yes or no." }),
  all: () => ({ icon: 'lightbulb-sparkle', title: 'Nothing remembered yet', body: 'Graysense learns from your conversations, or say “remember that …” to an agent.' }),
  you: () => ({ icon: 'account', title: 'Nothing about you yet', body: 'Your preferences, like favorite tools and how you like answers, show up here.' }),
  project: (p) => ({ icon: 'folder', title: `Nothing about ${p?.name ?? 'this project'} yet`, body: 'Facts, conventions and how-tos for this project show up here as you work in it.' }),
  sessions: () => ({ icon: 'history', title: 'No past work yet', body: 'Short summaries of what your sessions did show up here and help new agents pick up where you left off.' }),
  rules: () => ({ icon: 'shield', title: 'No approval rules', body: 'After you approve the same command a few times, Graysense offers to let agents run it without asking in that project.' }),
  deleted: () => ({ icon: 'trash', title: 'Nothing deleted', body: "Deleted memories stay here for 30 days, so learning doesn't bring them back." }),
};

/** The Learned tab's filter when the page reopens. */
let lastFilter: Filter = 'all';

// ------------------------------------------------------------------ helpers

const focusedAgent = (s: UiState) => s.bays.find((b) => b.id === s.app?.focused)?.agent ?? null;
const isKnowledge = (m: MemoryDto) => m.kind === 'preference' || m.kind === 'fact' || m.kind === 'procedure';
const canPin = (m: MemoryDto) => m.state === 'active' && m.kind !== 'rule';
const canEdit = (m: MemoryDto) => m.state !== 'archived' && m.kind !== 'rule';
const when = (ts: number, now: number) => agoLong(ts, now).replace(/^on /, '');
const fullDate = (ts: number) => new Date(ts * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const saveSettings = (changes: SettingChanges) => act({ type: 'setSettings', changes });

/** Notes live on their own tab, so every Learned view leaves them out. */
function inFilter(m: MemoryDto, f: Filter, projectKey: string | null): boolean {
  if (m.kind === 'note') return false;
  const active = m.state === 'active';
  switch (f) {
    case 'review':
      return isReview(m);
    case 'all':
      return active && isKnowledge(m);
    case 'you':
      return active && isKnowledge(m) && (m.project == null || m.kind === 'preference');
    case 'project':
      return active && isKnowledge(m) && projectKey != null && m.project === projectKey;
    case 'sessions':
      return active && m.kind === 'episode';
    case 'rules':
      return active && m.kind === 'rule';
    case 'deleted':
      return m.state === 'archived';
  }
}

/** Where a memory is listed. */
function homeFilter(m: MemoryDto): Filter {
  if (isReview(m)) return 'review';
  if (m.state === 'archived') return 'deleted';
  if (m.kind === 'episode') return 'sessions';
  if (m.kind === 'rule') return 'rules';
  return 'all';
}

/** Newest first; pinned memories lead the lists they're kept in. */
function sortFor(f: Filter, list: MemoryDto[]): MemoryDto[] {
  if (f === 'review' || f === 'deleted') return list.sort((a, b) => b.updated - a.updated || b.id - a.id);
  return list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated || b.id - a.id);
}

function searchText(m: MemoryDto): string {
  return [m.text, m.next ?? '', m.proposal ?? '', m.projectName ?? '', ...m.sources.map((s) => s.title ?? ''), ...m.commands].join('\n').toLowerCase();
}

function cleanQuote(q: string | null | undefined): string | null {
  const t = (q ?? '')
    .trim()
    .replace(/^user input:\s*/i, '')
    .replace(/^merged into another memory:\s*/i, '')
    .replace(/^["“]+|["”]+$/g, '')
    .trim();
  return t || null;
}

const lastQuote = (m: MemoryDto) => cleanQuote(m.sources[m.sources.length - 1]?.quote);

function originText(m: MemoryDto): string {
  const base = ORIGIN[m.origin].long;
  return m.origin !== 'user' && m.history.some((r) => r.why === 'edited') ? `${base}, then edited by you` : base;
}

function whyLabel(why: string): string {
  switch (why) {
    case 'edited':
      return 'Edited by you';
    case 'updated':
      return 'Updated';
    case 'restored':
      return 'Restored';
    case 'deleted':
      return 'Deleted';
    case 'undone':
      return 'Undone';
    case 'dismissed':
      return 'Dismissed';
    case 'removed':
      return 'Removed';
    case 'merged':
      return 'Merged with a copy from another PC';
    default:
      // The AI's merge says why: "Merged into another memory: both say the same thing".
      return why.startsWith('Merged into another memory') ? `Merged${why.slice('Merged into another memory'.length)}` : `Removed by learning: ${why}`;
  }
}

interface ReviewInfo {
  flag: string;
  icon: string;
  warn: boolean;
  yes: string;
  yesTip: string;
  yesDanger: boolean;
  no: string;
  noTip: string;
}

function reviewInfo(m: MemoryDto): ReviewInfo {
  if (m.proposal === '') {
    return { flag: 'Looks outdated', icon: 'warning', warn: true, yes: 'Delete', yesTip: 'Delete this memory', yesDanger: true, no: 'Keep', noTip: 'Keep it as it is' };
  }
  if (m.proposal != null) {
    return { flag: 'Update suggested', icon: 'sparkle', warn: false, yes: 'Accept', yesTip: 'Use the suggested wording', yesDanger: false, no: 'Keep current', noTip: 'Keep the current wording' };
  }
  if (m.kind === 'rule') {
    const where = m.projectName ? ` in ${m.projectName}` : '';
    return { flag: 'Suggested rule', icon: 'shield', warn: false, yes: 'Allow', yesTip: `Let agents run this without asking${where}`, yesDanger: false, no: 'Not now', noTip: 'Dismiss this suggestion' };
  }
  return {
    flag: `Suggested · ${Math.round(m.confidence * 100)}% sure`,
    icon: 'sparkle',
    warn: false,
    yes: 'Accept',
    yesTip: 'Keep this memory',
    yesDanger: false,
    no: 'Dismiss',
    noTip: "Forget it. Learning won't suggest it again.",
  };
}

function newDraft(view: Filter, project: Project | null): Draft {
  const key = view === 'project' ? (project?.key ?? null) : null;
  return { id: null, text: '', kind: key ? 'fact' : 'preference', scope: key, scopeTouched: false, error: null, saving: false };
}

/** The clock for relative times, ticking only while it's on screen. */
function useNow(active: boolean, ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now() / 1000);
    const t = window.setInterval(() => setNow(Date.now() / 1000), ms);
    return () => window.clearInterval(t);
  }, [active, ms]);
  return now;
}

/** The card next to this one in the list (for arrow keys). */
function neighbor(from: HTMLElement, dir: 1 | -1): HTMLElement | null {
  const list = from.closest('.mem-list');
  if (!list) return null;
  const all = Array.from(list.querySelectorAll<HTMLElement>('[data-mem-toggle]'));
  return all[all.indexOf(from) + dir] ?? null;
}

/** A memory's menu. `details` offers to open or close its details in place. */
function cardMenu(m: MemoryDto, expanded: boolean, selection: string, run: (a: CardAction) => void, details = true): MenuItem[] {
  const items: MenuItem[] = [
    ...(details ? [{ label: expanded ? 'Hide details' : 'Show details', icon: expanded ? 'chevron-up' : 'chevron-down', hint: 'Enter', onSelect: () => run('toggle') }] : []),
    ...(selection ? [{ label: 'Copy selection', icon: 'copy', onSelect: () => void copyText(selection, 'Copied') }] : []),
    { label: 'Copy text', icon: selection ? 'blank' : 'copy', onSelect: () => run('copy') },
  ];
  if (m.state === 'archived') {
    items.push({ sep: true }, { label: 'Restore', icon: 'discard', hint: 'R', onSelect: () => run('restore') }, { label: 'Delete forever', icon: 'trash', danger: true, onSelect: () => run('purge') });
    return items;
  }
  if (isReview(m)) {
    const info = reviewInfo(m);
    items.push({ sep: true }, { label: info.yes, icon: info.yesDanger ? 'trash' : 'check', onSelect: () => run('accept') }, { label: info.no, icon: 'close', onSelect: () => run('dismiss') });
  }
  items.push({ sep: true });
  if (canPin(m)) items.push({ label: m.pinned ? 'Unpin' : 'Pin', icon: m.pinned ? 'pinned' : 'pin', hint: 'P', onSelect: () => run('pin') });
  if (canEdit(m)) items.push({ label: 'Edit', icon: 'edit', hint: 'E', onSelect: () => run('edit') });
  items.push({ label: m.kind === 'rule' ? 'Revoke rule' : 'Delete', icon: 'trash', hint: 'Del', danger: true, onSelect: () => run('delete') });
  return items;
}

const Sep = () => (
  <span className="mem-sep" aria-hidden>
    ·
  </span>
);

// ------------------------------------------------------------------ page

/**
 * Memory: the Notes shelf, what Graysense learned, and its suggestions waiting for a yes or no. On a
 * wide page the memory you pick from Learned shows beside the list; on a narrow one it opens in place.
 */
export function MemoryPanel() {
  const mem = useUi((s) => s.memory);
  const settings = useUi((s) => s.settings);
  const reveal = useUi((s) => s.revealMemory);
  const tab = useUi((s) => s.memoryTab);
  const projectKey = useUi((s) => focusedAgent(s)?.projectKey || null);
  const projectName = useUi((s) => focusedAgent(s)?.project || null);
  const project = useMemo<Project | null>(() => (projectKey ? { key: projectKey, name: projectName || baseName(projectKey) } : null), [projectKey, projectName]);
  const enabled = settings?.['memory.enabled'] ?? true;
  const narrow = usePageNarrow();

  const [filter, setFilterState] = useState<Filter>(() => lastFilter);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(() => new Set<number>());
  const [picked, setPicked] = useState<number | null>(null);
  const [flash, setFlash] = useState<{ id: number; n: number } | null>(null);
  const now = useNow(tab !== 'notes');

  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const noteReveal = useRef<number | null>(null);
  const draftRef = useRef(draft);
  // The Learned list with the picked memory beside it.
  const split = tab === 'learned' && !narrow;
  const splitRef = useRef(split);
  useLayoutEffect(() => {
    draftRef.current = draft;
    splitRef.current = split;
  });

  const setFilter = useCallback((f: Filter) => {
    lastFilter = f;
    setFilterState(f);
  }, []);
  const learnedView: Filter = filter === 'review' || (filter === 'project' && !project) ? 'all' : filter;
  const view: Filter = tab === 'review' ? 'review' : learnedView;

  const haystacks = useMemo(() => new Map(mem.memories.map((m) => [m.id, searchText(m)] as const)), [mem.memories]);
  const terms = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const found = useCallback((m: MemoryDto) => terms.every((t) => haystacks.get(m.id)?.includes(t) ?? false), [terms, haystacks]);
  // Search is the Learned tab's; Review lists everything waiting.
  const matches = useCallback((m: MemoryDto) => tab !== 'learned' || found(m), [tab, found]);
  const searching = tab === 'learned' && terms.length > 0;

  const inbox = useMemo(() => mem.memories.reduce((n, m) => n + (inFilter(m, 'review', null) ? 1 : 0), 0), [mem.memories]);
  const remembered = useMemo(() => mem.memories.reduce((n, m) => n + (m.state === 'active' ? 1 : 0), 0), [mem.memories]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { review: 0, all: 0, you: 0, project: 0, sessions: 0, rules: 0, deleted: 0 };
    for (const m of mem.memories) {
      if (!found(m)) continue;
      for (const f of FILTERS) if (inFilter(m, f, projectKey)) c[f] += 1;
    }
    return c;
  }, [mem.memories, found, projectKey]);
  const items = useMemo(() => sortFor(view, mem.memories.filter((m) => inFilter(m, view, projectKey) && matches(m))), [mem.memories, view, projectKey, matches]);
  // Beside the list: the memory picked from it, or else its first.
  const shown = split ? (items.find((m) => m.id === picked) ?? items[0] ?? null) : null;

  const chips = useMemo(() => {
    const list: Chip[] = [
      { id: 'all', label: 'All', tip: 'Preferences, facts and how-tos' },
      { id: 'you', label: 'You', tip: 'About you: your preferences and anything that applies everywhere' },
    ];
    if (project) list.push({ id: 'project', label: project.name, icon: 'folder', tip: `Only ${project.name}, the focused agent's project` });
    list.push({ id: 'sessions', label: 'Past work', tip: 'Summaries of what past sessions did' }, { id: 'rules', label: 'Rules', tip: 'Commands agents may run without asking' }, { id: 'deleted', label: 'Deleted', tip: 'Recently deleted, kept for 30 days' });
    return list;
  }, [project]);

  useEffect(() => {
    if (filter === 'project' && !project) setFilter('all');
  }, [filter, project, setFilter]);

  // The memory being edited went away (deleted elsewhere, or memory was cleared).
  useEffect(() => {
    if (draft?.id != null && !mem.memories.some((m) => m.id === draft.id)) setDraft(null);
  }, [draft, mem.memories]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [view]);

  // Reveal a memory: notes go to the Notes tab (NotesView highlights them and clears the request),
  // suggestions to Review, anything else to Learned, in a view that lists it.
  useEffect(() => {
    if (reveal == null) {
      noteReveal.current = null;
      return;
    }
    const m = mem.memories.find((x) => x.id === reveal);
    if (!m) {
      // It may not have reached the page yet; stop waiting after a moment.
      const t = window.setTimeout(() => {
        if (useUi.getState().revealMemory === reveal) useUi.setState({ revealMemory: null });
      }, 4000);
      return () => window.clearTimeout(t);
    }
    if (m.kind === 'note') {
      if (noteReveal.current !== reveal) {
        noteReveal.current = reveal;
        setMemoryTab('notes');
      }
      return;
    }
    const home = homeFilter(m);
    if (home === 'review') setMemoryTab('review');
    else {
      setMemoryTab('learned');
      if (!inFilter(m, learnedView, projectKey) || !found(m)) {
        setQuery('');
        setFilter(home);
      }
    }
    setPicked(m.id);
    setFlash((f) => ({ id: m.id, n: (f?.n ?? 0) + 1 }));
    if (useUi.getState().revealEdit && m.state !== 'archived') {
      setDraft({ id: m.id, text: m.proposal || m.text, kind: m.kind, scope: m.project, scopeTouched: true, error: null, saving: false });
    }
    useUi.setState({ revealMemory: null, revealEdit: false });
  }, [reveal, mem.memories]);

  // Scroll a flashed memory into view (below the toolbar), and let the highlight fade.
  useEffect(() => {
    if (!flash) return;
    const body = bodyRef.current;
    const el = body?.querySelector<HTMLElement>(`[data-mem-id="${flash.id}"]`);
    if (body && el) {
      const r = appRect(el);
      const b = appRect(body);
      if (r.top < b.top || r.bottom > b.bottom) body.scrollBy({ top: r.top - b.top - Math.max(8, (b.height - r.height) / 2), behavior: 'smooth' });
    }
    const t = window.setTimeout(() => setFlash(null), 1600);
    return () => window.clearTimeout(t);
  }, [flash]);

  const startAdd = useCallback(() => {
    setMemoryTab('learned');
    setDraft((d) => (d && d.id == null ? d : newDraft(learnedView, project)));
    setFocusTick((n) => n + 1);
  }, [learnedView, project]);

  const patchDraft = useCallback((patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d)), []);

  // Closing an edit hands the keyboard back to its card.
  const closeDraft = useCallback(() => {
    const id = draftRef.current?.id;
    setDraft(null);
    if (id != null) requestAnimationFrame(() => bodyRef.current?.querySelector<HTMLElement>(`[data-mem-id="${id}"] [data-mem-toggle]`)?.focus({ preventScroll: true }));
  }, []);

  const saveDraft = async () => {
    const d = draft;
    if (!d || d.saving) return;
    const text = d.text.trim();
    if (!text) return patchDraft({ error: 'Write something to remember first.' });
    if (d.id == null && text.length < 4) return patchDraft({ error: "That's a little short to remember." });
    patchDraft({ saving: true, error: null });
    try {
      if (d.id == null) {
        const id = await tryAct<number>({ type: 'memoryAdd', text, kind: d.kind, project: d.scope });
        setDraft(null);
        if (typeof id === 'number') useUi.setState({ revealMemory: id });
      } else {
        const id = d.id;
        await tryAct({ type: 'memoryEdit', id, text, kind: d.kind, project: d.scope });
        closeDraft();
        setFlash((f) => ({ id, n: (f?.n ?? 0) + 1 }));
      }
    } catch (e) {
      patchDraft({ saving: false, error: String(e) });
    }
  };

  const onAction = useCallback((m: MemoryDto, a: CardAction) => {
    switch (a) {
      case 'toggle':
        // Beside the list, a card shows its details there; otherwise it opens in place.
        if (splitRef.current) setPicked(m.id);
        else
          setExpanded((s) => {
            const next = new Set(s);
            if (!next.delete(m.id)) next.add(m.id);
            return next;
          });
        return;
      case 'copy':
        void copyText(m.text, 'Copied');
        return;
      case 'pin':
        void act({ type: 'memoryPin', id: m.id, pinned: !m.pinned });
        return;
      case 'edit':
        if (splitRef.current) setPicked(m.id);
        // A suggested rewording is what you'd want to tweak; a suggested deletion keeps the text.
        setDraft({ id: m.id, text: m.proposal || m.text, kind: m.kind, scope: m.project, scopeTouched: true, error: null, saving: false });
        return;
      case 'delete':
        void act({ type: 'memoryArchive', id: m.id });
        return;
      case 'restore':
        void act({ type: 'memoryRestore', id: m.id }).then((r) => {
          if (r !== undefined) toast('ok', 'Memory restored');
        });
        return;
      case 'purge':
        void act({ type: 'memoryPurge', id: m.id });
        return;
      case 'accept':
        void act({ type: 'memoryAccept', id: m.id });
        return;
      case 'dismiss':
        void act({ type: 'memoryDismiss', id: m.id });
        return;
    }
  }, []);

  const pageKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (tab === 'learned' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  };

  const searchKeys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && query) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
    } else if (e.key === 'ArrowDown') {
      const first = bodyRef.current?.querySelector<HTMLElement>('[data-mem-toggle]');
      if (first) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const adding = draft != null && draft.id == null;
  const elsewhere = searching && items.length === 0 ? chips.filter((c) => c.id !== view && counts[c.id] > 0) : [];
  const note = VIEW_NOTE[view];
  const editorFor = (m: MemoryDto | null) =>
    draft && (
      <MemoryEditor
        draft={draft}
        memory={m}
        project={project}
        focusTick={focusTick}
        onChange={patchDraft}
        onSave={() => void saveDraft()}
        onCancel={closeDraft}
      />
    );

  const list = items.length > 0 && (
    <div className="mem-list" role="list" aria-label={tab === 'review' ? 'Suggestions' : 'Memories'}>
      {items.map((m) =>
        draft?.id === m.id && !split ? (
          <div key={m.id} role="listitem" data-mem-id={m.id}>
            {editorFor(m)}
          </div>
        ) : (
          <MemoryCard
            key={m.id}
            m={m}
            expanded={!split && expanded.has(m.id)}
            picked={split ? shown?.id === m.id : undefined}
            decide={tab === 'review'}
            flash={flash?.id === m.id ? flash.n : 0}
            now={now}
            onAction={onAction}
          />
        ),
      )}
    </div>
  );
  const offCard = !enabled && <OffCard onTurnOn={() => void saveSettings({ 'memory.enabled': true })} />;
  const dim = enabled ? '' : ' mem-dim';

  let body: ReactNode;
  if (tab === 'notes') {
    body = (
      <div className="pg-body">
        <div className="pg-col pg-notes">
          <NotesView />
        </div>
      </div>
    );
  } else if (tab === 'review') {
    const batch = items.filter((m) => m.kind !== 'rule' && m.proposal !== '').map((m) => m.id);
    const individual = batch.length < items.length;
    body = (
      <div ref={bodyRef} className={`pg-body${dim}`}>
        <div className="pg-col pg-review">
          {offCard}
          {items.length > 0 && (
            <div className="pg-note">
              <Icon name="info" />
              <span className="grow">{individual ? 'Decide on approval rules and deletions individually.' : note}</span>
              {batch.length > 0 && (
                <button type="button" className="btn sm" disabled={draft?.id != null && batch.includes(draft.id)} onClick={() => void act({ type: 'memoryAcceptAll', ids: batch })}>
                  <Icon name="check-all" />
                  {individual ? `Accept ${plural(batch.length, 'suggestion')}` : 'Accept all'}
                </button>
              )}
            </div>
          )}
          {list}
          {items.length === 0 && <EmptyState view="review" project={project} query="" elsewhere={[]} counts={counts} onPick={setFilter} onAdd={startAdd} />}
        </div>
      </div>
    );
  } else {
    const learned = (
      <>
        <div className="panel-toolbar mem-toolbar">
          <div className="search-field">
            <Icon name="search" />
            <input
              ref={searchRef}
              className="input mem-search"
              data-autofocus
              placeholder="Search memories"
              aria-label="Search memories"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={searchKeys}
            />
            {query && (
              <button
                type="button"
                className="icon-btn sm mem-search-clear"
                data-tip="Clear search"
                aria-label="Clear search"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
          <FilterChips chips={chips} value={view} counts={counts} searching={searching} onChange={setFilter} />
          {enabled && <StatusLine mem={mem} learnOn={settings?.['memory.learn'] ?? true} now={now} onTurnOn={() => void saveSettings({ 'memory.learn': true })} />}
        </div>
        <div ref={bodyRef} className={`panel-body mem-body${dim}`}>
          {offCard}
          {adding && !split && <div className="mem-new">{editorFor(null)}</div>}
          {view === 'project' && project && enabled && !searching && <ProjectLearning project={project} on={learnsIn(settings, project.key)} />}
          {note && items.length > 0 && (
            <div className="mem-viewhead">
              <p>{note}</p>
            </div>
          )}
          {list}
          {items.length === 0 && !(adding && !split) && (enabled || searching) && (
            <EmptyState view={view} project={project} query={query} elsewhere={elsewhere} counts={counts} onPick={setFilter} onAdd={startAdd} />
          )}
        </div>
      </>
    );
    body = split ? (
      <div className="pg-body mem-fill">
        <div className="pg-split">
          <div className="pg-list mem-learned">{learned}</div>
          <div className="pg-detail">
            {adding ? (
              <div className="pg-detail-inner">
                <div className="mem-detail-kind">
                  <Icon name="add" />
                  New memory
                </div>
                <div className="mem-detail-editor">{editorFor(null)}</div>
              </div>
            ) : shown ? (
              <MemoryDetail m={shown} now={now} onAction={onAction} editor={draft?.id === shown.id ? editorFor(shown) : null} />
            ) : (
              items.length > 0 && <div className="pg-detail-empty">Pick a memory to see where it came from.</div>
            )}
          </div>
        </div>
      </div>
    ) : (
      <div className="pg-body mem-fill">
        <div className="mem-learned mem-narrow">{learned}</div>
      </div>
    );
  }

  return (
    <div className="pg pg-memory mem-panel" onKeyDown={pageKeys}>
      <PageHead title="Memory" sub={enabled ? `On · ${remembered ? plural(remembered, 'memory', 'memories') : 'nothing remembered yet'}` : 'Off · nothing is learned or shared'}>
        <button type="button" className="btn sm" onClick={startAdd}>
          <Icon name="add" />
          Add a memory
        </button>
        <span className="mem-master" data-tip={enabled ? 'Turn memory off' : 'Turn memory on'}>
          <Toggle on={enabled} disabled={!settings} label="Memory" onChange={(on) => void saveSettings({ 'memory.enabled': on })} />
        </span>
        <button type="button" className="icon-btn" data-tip="Memory settings" aria-label="Memory settings" onClick={() => void showSettings('memory')}>
          <Icon name="settings-gear" />
        </button>
      </PageHead>
      <PageTabs<MemoryTab>
        label="Memory"
        value={tab}
        onChange={setMemoryTab}
        tabs={[
          { id: 'notes', label: 'Notes' },
          { id: 'learned', label: 'Learned' },
          { id: 'review', label: 'Review', count: inbox, accent: true, tip: inbox > 0 ? `${plural(inbox, 'suggestion')} to review` : undefined },
        ]}
      />
      {body}
    </div>
  );
}

/** The memory picked from the list: what it says, what you can do with it, and where it came from. */
function MemoryDetail({ m, now, onAction, editor }: { m: MemoryDto; now: number; onAction: (m: MemoryDto, a: CardAction) => void; editor: ReactNode }) {
  const archived = m.state === 'archived';
  const rule = m.kind === 'rule';
  const run = (a: CardAction) => onAction(m, a);
  const more = (e: React.MouseEvent<HTMLButtonElement>) => showMenu(e.currentTarget, cardMenu(m, true, '', run, false));
  return (
    <div className="pg-detail-inner mem-detail" data-mem-detail={m.id}>
      <div className="mem-detail-kind">
        <Icon name={KIND_ICON[m.kind]} />
        <span>{m.kindLabel}</span>
        <Sep />
        <span className="mem-shrink">{archived ? (m.archivedReason ?? 'Deleted') : (m.projectName ?? 'Everywhere')}</span>
        {m.pinned && !archived && (
          <>
            <Sep />
            <span className="mem-pin">
              <Icon name="pinned" />
              Pinned
            </span>
          </>
        )}
      </div>
      {editor ? (
        <div className="mem-detail-editor">{editor}</div>
      ) : (
        <>
          <p className="mem-detail-text selectable">{m.text}</p>
          {m.next && <p className="mem-next selectable"><b>Next step</b> {m.next}</p>}
          {!archived && isReview(m) && <ReviewLink m={m} />}
          <div className="mem-detail-actions">
            {archived ? (
              <>
                <button type="button" className="btn sm" data-tip="Bring it back to your memories" onClick={() => run('restore')}>
                  <Icon name="discard" />
                  Restore
                </button>
                <button type="button" className="btn sm ghost mem-danger" data-tip="Delete forever. Learning may pick it up again later." onClick={() => run('purge')}>
                  <Icon name="trash" />
                  Delete forever
                </button>
              </>
            ) : (
              <>
                {canPin(m) && (
                  <button type="button" className="btn sm" aria-pressed={m.pinned} data-tip={m.pinned ? undefined : 'Always give agents this'} onClick={() => run('pin')}>
                    <Icon name={m.pinned ? 'pinned' : 'pin'} />
                    {m.pinned ? 'Unpin' : 'Pin'}
                  </button>
                )}
                {canEdit(m) && (
                  <button type="button" className="btn sm" onClick={() => run('edit')}>
                    <Icon name="edit" />
                    Edit
                  </button>
                )}
                <button type="button" className="btn sm ghost mem-danger" onClick={() => run('delete')}>
                  <Icon name="trash" />
                  {rule ? 'Revoke rule' : 'Delete'}
                </button>
              </>
            )}
            <span className="grow" />
            <button type="button" className="icon-btn sm" data-tip="More" aria-label="More" onClick={more}>
              <Icon name="ellipsis" />
            </button>
          </div>
        </>
      )}
      <MemoryDetails m={m} now={now} />
    </div>
  );
}

/** A suggestion about a memory waits on the Review tab: say so, and go there. */
function ReviewLink({ m }: { m: MemoryDto }) {
  return (
    <button type="button" className="mem-flag mem-flag-link" data-tip="Decide on the Review tab" onClick={() => setMemoryTab('review')}>
      <Icon name="sparkle" />
      {reviewInfo(m).flag}
      <Icon name="chevron-right" />
    </button>
  );
}

// ------------------------------------------------------------------ toolbar parts

function FilterChips({ chips, value, counts, searching, onChange }: { chips: Chip[]; value: Filter; counts: Record<Filter, number>; searching: boolean; onChange: (f: Filter) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setFade((f) => (f.left === left && f.right === right ? f : { left, right }));
  }, []);

  useLayoutEffect(measure);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);

  // Keep the selected chip in view.
  useEffect(() => {
    const el = ref.current;
    const on = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !on) return;
    const pad = 24;
    if (on.offsetLeft - pad < el.scrollLeft) el.scrollTo({ left: on.offsetLeft - pad, behavior: 'smooth' });
    else if (on.offsetLeft + on.offsetWidth + pad > el.scrollLeft + el.clientWidth) el.scrollTo({ left: on.offsetLeft + on.offsetWidth + pad - el.clientWidth, behavior: 'smooth' });
  }, [value]);

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const i = chips.findIndex((c) => c.id === value);
    const last = chips.length - 1;
    const next = e.key === 'ArrowRight' ? (i + 1) % chips.length : e.key === 'ArrowLeft' ? (i - 1 + chips.length) % chips.length : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0 || !chips[next]) return;
    e.preventDefault();
    onChange(chips[next].id);
    ref.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  // A mouse wheel scrolls the row sideways.
  const wheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) el.scrollLeft += e.deltaY;
  };

  return (
    <div
      ref={ref}
      className={`mem-filters${fade.left ? ' mem-fade-l' : ''}${fade.right ? ' mem-fade-r' : ''}`}
      role="tablist"
      aria-label="Filter memories"
      onScroll={measure}
      onWheel={wheel}
      onKeyDown={keys}
    >
      {chips.map((c) => {
        const on = c.id === value;
        const n = counts[c.id];
        return (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            className={`mem-chip${on ? ' mem-on' : ''}${searching && n === 0 ? ' mem-none' : ''}`}
            data-tip={c.tip}
            onClick={() => onChange(c.id)}
          >
            {c.icon && <Icon name={c.icon} />}
            <span className="mem-chip-label">{c.label}</span>
            {n > 0 && (c.id === 'review' && !searching ? <span className="count">{n}</span> : searching && <span className="mem-chip-n">{n}</span>)}
          </button>
        );
      })}
    </div>
  );
}

function StatusLine({ mem, learnOn, now, onTurnOn }: { mem: MemoryStateDto; learnOn: boolean; now: number; onTurnOn: () => void }) {
  if (mem.learning > 0) {
    return (
      <div className="mem-status" role="status">
        <Icon name="sparkle" className="mem-status-live" />
        <Shimmer className="ellipsis" text={`Learning from ${plural(mem.learning, 'conversation')}…`} />
      </div>
    );
  }
  if (mem.tidying) {
    return (
      <div className="mem-status" role="status">
        <Icon name="wand" className="mem-status-live" />
        <Shimmer className="ellipsis" text="Tidying up: merging memories that say the same thing…" />
      </div>
    );
  }
  if (!learnOn) {
    return (
      <div className="mem-status">
        <Icon name="debug-pause" />
        <span className="ellipsis">Learning is off</span>
        <button type="button" className="link-btn" data-tip="Learn from conversations again" onClick={onTurnOn}>
          Turn on
        </button>
      </div>
    );
  }
  if (!mem.lastRun) return null;
  const [at, err] = mem.lastRun;
  if (err) {
    return (
      <div className="mem-status mem-warn" data-tip={`Learning failed ${agoLong(at, now)}: ${err}`}>
        <Icon name="warning" />
        <span className="ellipsis">Couldn't learn: {err}</span>
      </div>
    );
  }
  return (
    <div className="mem-status">
      <Icon name="check" />
      <span className="ellipsis">Last learned {agoLong(at, now)}</span>
    </div>
  );
}

/** Whether Graysense learns from the focused project, at the top of its view. */
function ProjectLearning({ project, on }: { project: Project; on: boolean }) {
  return (
    <label className={`mem-project-learn${on ? '' : ' mem-paused'}`}>
      <Icon name={on ? 'lightbulb-sparkle' : 'circle-slash'} />
      <span className="mem-set-text">
        <span className="mem-set-title">Learn from {project.name}</span>
        <span className="mem-set-desc">{on ? 'Conventions and how-tos from conversations here are saved.' : "Nothing said here is learned or saved. Agents here still get what's below."}</span>
      </span>
      <Toggle on={on} label={`Learn from ${project.name}`} onChange={(v) => void setProjectLearning(project.key, v)} />
    </label>
  );
}

function OffCard({ onTurnOn }: { onTurnOn: () => void }) {
  return (
    <div className="mem-off" role="status">
      <span className="mem-off-icon">
        <Icon name="circle-slash" />
      </span>
      <div className="mem-off-body">
        <h3>Memory is off</h3>
        <p>Agents won't learn from your conversations or remember anything. Everything here is kept for when you turn it back on.</p>
        <button type="button" className="btn sm primary" onClick={onTurnOn}>
          Turn memory on
        </button>
      </div>
    </div>
  );
}

function EmptyState({
  view,
  project,
  query,
  elsewhere,
  counts,
  onPick,
  onAdd,
}: {
  view: Filter;
  project: Project | null;
  query: string;
  elsewhere: Chip[];
  counts: Record<Filter, number>;
  onPick: (f: Filter) => void;
  onAdd: () => void;
}) {
  if (query.trim()) {
    return (
      <div className="empty mem-empty">
        <Icon name="search" />
        <h4>No matches</h4>
        <p>Nothing here matches “{query.trim()}”.</p>
        {elsewhere.length > 0 && (
          <div className="mem-elsewhere">
            <span className="faint">Found in</span>
            {elsewhere.map((c) => (
              <button key={c.id} type="button" className="mem-chip" onClick={() => onPick(c.id)}>
                {c.icon && <Icon name={c.icon} />}
                <span className="mem-chip-label">{c.label}</span>
                <span className="mem-chip-n">{counts[c.id]}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  const e = EMPTY[view](project);
  return (
    <div className="empty mem-empty">
      <Icon name={e.icon} />
      <h4>{e.title}</h4>
      <p>{e.body}</p>
      {(view === 'all' || view === 'you' || view === 'project') && (
        <button type="button" className="btn sm" onClick={onAdd}>
          <Icon name="add" />
          Add a memory
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ editor

function MemoryEditor({
  draft,
  memory,
  project,
  focusTick,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  memory: MemoryDto | null;
  project: Project | null;
  focusTick: number;
  onChange: (patch: Partial<Draft>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutosize(ref, draft.text, 240);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusTick]);

  const editing = draft.id != null;
  // Session summaries keep their kind and project; only their wording changes.
  const fixed = !KINDS.some((k) => k.value === draft.kind);
  // An edit keeps the memory's own project; a memory about you can move to the focused project.
  const scopeProject = memory?.project ? { key: memory.project, name: memory.projectName ?? baseName(memory.project) } : project;
  const len = draft.text.trim().length;

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      onSave();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const pickKind = (kind: MemoryKind) => {
    // Preferences are about you; facts and how-tos are usually about the project you're in.
    const follow = !editing && !draft.scopeTouched && project != null;
    onChange(follow ? { kind, scope: kind === 'preference' ? null : project.key } : { kind });
  };

  const title = !editing ? 'New memory' : memory && isReview(memory) ? 'Edit suggestion' : 'Edit memory';

  return (
    <div className={`mem-editor${draft.error ? ' mem-invalid' : ''}`} onKeyDown={keys}>
      <div className="mem-editor-head">
        <Icon name={KIND_ICON[draft.kind]} />
        <span>{title}</span>
      </div>
      <textarea
        ref={ref}
        className="mem-input"
        rows={2}
        value={draft.text}
        placeholder={PLACEHOLDER[draft.kind] ?? 'What should agents remember?'}
        aria-label={title}
        readOnly={draft.saving}
        onChange={(e) => onChange({ text: e.target.value, error: null })}
      />
      {!fixed && (
        <div className="mem-editor-opts">
          <Seg value={draft.kind} options={KINDS} onChange={pickKind} />
          <Seg
            value={draft.scope ?? ''}
            options={[
              { value: '', label: 'Everywhere', tip: 'Shared with every agent' },
              ...(scopeProject ? [{ value: scopeProject.key, label: <span className="mem-seg-label">{scopeProject.name}</span>, tip: `Only for agents working in ${scopeProject.name}` }] : []),
            ]}
            onChange={(v) => onChange({ scope: v || null, scopeTouched: true })}
          />
        </div>
      )}
      {draft.error && (
        <div className="mem-error" role="alert">
          <Icon name="error" />
          <span>{draft.error}</span>
        </div>
      )}
      <div className="mem-editor-foot">
        {len > MAX_LEN - 40 && (
          <span className={`mem-len${len > MAX_LEN ? ' mem-over' : ''}`} data-tip={len > MAX_LEN ? `Memories are cut to ${MAX_LEN} characters` : undefined}>
            {len}/{MAX_LEN}
          </span>
        )}
        <span className="grow" />
        <button type="button" className="btn sm ghost" data-tip="Cancel" data-keys="Esc" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn sm primary" data-tip="Save" data-keys="Ctrl+Enter" disabled={!draft.text.trim() || draft.saving} onClick={onSave}>
          <Icon name="check" />
          {draft.saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cards

/**
 * A memory in a list. Beside its details (`picked` given), choosing it shows it there and the
 * keyboard picks as it moves; otherwise it opens in place.
 */
const MemoryCard = memo(function MemoryCard({
  m,
  expanded,
  picked,
  decide = true,
  flash,
  now,
  onAction,
}: {
  m: MemoryDto;
  expanded: boolean;
  picked?: boolean;
  /** Offer the decision on a suggestion (Review); elsewhere it only says one is waiting there. */
  decide?: boolean;
  flash: number;
  now: number;
  onAction: (m: MemoryDto, a: CardAction) => void;
}) {
  const toggleRef = useRef<HTMLDivElement>(null);
  const beside = picked !== undefined;
  const archived = m.state === 'archived';
  const suggested = !archived && isReview(m);
  const review = suggested && decide;
  const info = review ? reviewInfo(m) : null;
  const rule = m.kind === 'rule';
  const update = review && !!m.proposal;
  const quote = review || (rule && !archived) ? lastQuote(m) : null;
  const clamp = expanded ? '' : ' mem-clamp';
  const run = (a: CardAction) => onAction(m, a);

  const click = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.detail > 1) return;
    // Selecting text in an open memory shouldn't close it.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
    run('toggle');
  };

  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = e.currentTarget;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'Enter' || key === ' ') run('toggle');
    else if (key === 'ArrowDown') neighbor(el, 1)?.focus();
    else if (key === 'ArrowUp') (neighbor(el, -1) ?? el.closest('.mem-learned')?.querySelector<HTMLElement>('.mem-search'))?.focus();
    else if ((key === 'Delete' && !archived) || (key === 'r' && archived)) {
      (neighbor(el, 1) ?? neighbor(el, -1))?.focus();
      run(archived ? 'restore' : 'delete');
    } else if (key === 'e' && canEdit(m)) run('edit');
    else if (key === 'p' && canPin(m)) run('pin');
    else return;
    e.preventDefault();
  };

  const menu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const sel = window.getSelection();
    const selection = sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode) ? sel.toString().trim() : '';
    // The menu's key hints work on the focused card.
    toggleRef.current?.focus({ preventScroll: true });
    showMenu(e, cardMenu(m, expanded, selection, run, !beside));
  };

  const episodeFrom = m.kind === 'episode' ? m.sources[m.sources.length - 1]?.title?.trim() : null;
  const cls = ['mem-card', review && 'mem-review', archived && 'mem-archived', m.pinned && !archived && 'mem-pinned', expanded && 'mem-open', picked && 'sel', flash > 0 && `mem-flash-${flash % 2}`]
    .filter(Boolean)
    .join(' ');

  return (
    <div role="listitem" className={cls} data-mem-id={m.id} onContextMenu={menu}>
      <span className="mem-kind" data-tip={m.kindLabel}>
        <Icon name={KIND_ICON[m.kind]} />
      </span>
      <div className="mem-main">
        {info && (
          <div className={`mem-flag${info.warn ? ' mem-warn' : ''}`}>
            <Icon name={info.icon} />
            {info.flag}
          </div>
        )}
        {suggested && !decide && <ReviewLink m={m} />}
        <div
          ref={toggleRef}
          className="mem-toggle"
          role="button"
          tabIndex={0}
          aria-expanded={beside ? undefined : expanded}
          aria-pressed={beside ? picked : undefined}
          data-mem-toggle=""
          onClick={click}
          onKeyDown={keys}
          onFocus={beside && !picked ? () => run('toggle') : undefined}
        >
          {update && <p className={`mem-text mem-old${clamp}`}>{m.text}</p>}
          <p className={`mem-text${clamp}`}>{update ? m.proposal : m.text}</p>
          {m.next && <p className="mem-next"><b>Next step</b> {m.next}</p>}
        </div>
        {quote && <blockquote className="mem-quote">{quote}</blockquote>}

        <div className="mem-meta">
          <span className="mem-meta-info">
            {archived ? (
              <>
                <span className="mem-shrink">{m.archivedReason ?? 'Deleted'}</span>
                <Sep />
                <span className="mem-shrink">{m.projectName ?? 'Everywhere'}</span>
              </>
            ) : (
              <>
                {m.pinned && (
                  <span className="mem-pin" data-tip="Pinned: always given to agents">
                    <Icon name="pinned" />
                  </span>
                )}
                <span className="mem-shrink" data-tip={m.project ? `Only for agents in ${m.projectName ?? baseName(m.project)}` : 'Shared with every agent'}>
                  {m.projectName ?? 'Everywhere'}
                </span>
                {m.kind === 'episode' ? (
                  episodeFrom && (
                    <>
                      <Sep />
                      <span className="mem-shrink">{episodeFrom}</span>
                    </>
                  )
                ) : rule ? (
                  m.commands.length > 0 && (
                    <>
                      <Sep />
                      <span>{plural(m.commands.length, 'command')}</span>
                    </>
                  )
                ) : (
                  <>
                    <Sep />
                    <span data-tip={originText(m)}>{ORIGIN[m.origin].label}</span>
                  </>
                )}
                {m.uses > 0 && (
                  <>
                    <Sep />
                    <span data-tip={m.lastUsed != null ? `Last given to an agent ${agoLong(m.lastUsed, now)}` : undefined}>{plural(m.uses, 'use')}</span>
                  </>
                )}
                {m.stale && !m.pinned && m.state === 'active' && (
                  <span className="badge warn mem-stale" data-tip="Not confirmed in a while, so new agents don't get it unless you pin it">
                    Stale
                  </span>
                )}
              </>
            )}
          </span>
          <span className="mem-time" data-tip={fullDate(m.updated)}>
            {ago(m.updated, now)}
          </span>
          {!review && (
            <span className="mem-actions">
              {archived ? (
                <>
                  <button type="button" className="btn sm ghost" data-tip="Bring it back to your memories" onClick={() => run('restore')}>
                    <Icon name="discard" />
                    Restore
                  </button>
                  <button type="button" className="icon-btn sm mem-danger" data-tip="Delete forever. Learning may pick it up again later." aria-label="Delete forever" onClick={() => run('purge')}>
                    <Icon name="trash" />
                  </button>
                </>
              ) : (
                <>
                  {canPin(m) && (
                    <button
                      type="button"
                      className={`icon-btn sm${m.pinned ? ' active' : ''}`}
                      data-tip={m.pinned ? 'Unpin' : 'Pin: always give agents this'}
                      aria-label={m.pinned ? 'Unpin' : 'Pin'}
                      aria-pressed={m.pinned}
                      onClick={() => run('pin')}
                    >
                      <Icon name={m.pinned ? 'pinned' : 'pin'} />
                    </button>
                  )}
                  {canEdit(m) && (
                    <button type="button" className="icon-btn sm" data-tip="Edit" aria-label="Edit" onClick={() => run('edit')}>
                      <Icon name="edit" />
                    </button>
                  )}
                  <button type="button" className="icon-btn sm mem-danger" data-tip={rule ? 'Revoke rule' : 'Delete'} aria-label={rule ? 'Revoke rule' : 'Delete'} onClick={() => run('delete')}>
                    <Icon name="trash" />
                  </button>
                </>
              )}
            </span>
          )}
        </div>

        {expanded && <MemoryDetails m={m} now={now} />}

        {info && (
          <div className="mem-decide">
            <button type="button" className={`btn sm ${info.yesDanger ? 'danger' : 'primary'}`} data-tip={info.yesTip} onClick={() => run('accept')}>
              <Icon name={info.yesDanger ? 'trash' : 'check'} />
              {info.yes}
            </button>
            {canEdit(m) && (
              <button type="button" className="btn sm" data-tip="Change the wording, then save" onClick={() => run('edit')}>
                Edit
              </button>
            )}
            <button type="button" className="btn sm ghost" data-tip={info.noTip} onClick={() => run('dismiss')}>
              {info.no}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

function MemoryDetails({ m, now }: { m: MemoryDto; now: number }) {
  const pct = Math.round(Math.min(1, Math.max(0, m.confidence)) * 100);
  const sources = m.sources.slice().reverse();
  const history = m.history.slice().reverse();
  return (
    <div className="mem-details">
      <dl className="mem-facts">
        <dt>Kind</dt>
        <dd>{m.kindLabel}</dd>
        <dt>Origin</dt>
        <dd>{originText(m)}</dd>
        <dt>Added</dt>
        <dd>{when(m.created, now)}</dd>
        <dt>Last used</dt>
        <dd>{m.lastUsed != null ? when(m.lastUsed, now) : 'Not yet'}</dd>
        {m.reinforced > 0 && (
          <>
            <dt>Seen again</dt>
            <dd>{plural(m.reinforced, 'time')}</dd>
          </>
        )}
        {m.origin !== 'user' && (
          <>
            <dt>Confidence</dt>
            <dd>
              <span className="mem-meter" aria-hidden>
                <i style={{ width: `${pct}%` }} />
              </span>
              {pct}%
            </dd>
          </>
        )}
      </dl>
      {m.commands.length > 0 && (
        <div className="mem-sec">
          <div className="section-label">{m.kind === 'rule' ? 'Allowed commands' : 'Commands'}</div>
          <div className="mem-cmds">
            {m.commands.map((c) => (
              <code key={c}>{c}</code>
            ))}
          </div>
        </div>
      )}
      {sources.length > 0 && (
        <div className="mem-sec">
          <div className="section-label">{sources.length === 1 ? 'Source' : 'Sources'}</div>
          {sources.map((s, i) => (
            <SourceRow key={`${s.at}-${i}`} s={s} now={now} />
          ))}
        </div>
      )}
      {history.length > 0 && (
        <div className="mem-sec">
          <div className="section-label">History</div>
          {history.map((r, i) => (
            <div key={`${r.at}-${i}`} className="mem-rev">
              <div className="mem-rev-head">
                <span className="mem-shrink">{whyLabel(r.why)}</span>
                <span className="mem-rev-time" data-tip={fullDate(r.at)}>
                  {ago(r.at, now)}
                </span>
              </div>
              {r.text !== m.text && <p className="mem-rev-text">{r.text}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SourceRow({ s, now }: { s: Source; now: number }) {
  const title = s.title?.trim() || (s.session ? 'A conversation' : 'Added directly');
  const quote = cleanQuote(s.quote);
  const session = s.session;
  return (
    <div className="mem-src">
      <div className="mem-src-head">
        {session ? (
          <button type="button" className="mem-src-title mem-link" data-tip="Open this conversation" onClick={() => void openSession(session)}>
            <Icon name="comment-discussion" />
            <span className="ellipsis">{title}</span>
          </button>
        ) : (
          <span className="mem-src-title">
            <Icon name="comment" />
            <span className="ellipsis">{title}</span>
          </span>
        )}
        <span className="mem-src-time" data-tip={fullDate(s.at)}>
          {ago(s.at, now)}
        </span>
      </div>
      {quote && <blockquote className="mem-quote">{quote}</blockquote>}
    </div>
  );
}
