import { useMemo } from 'react';
import { goTo, openSession, revealMission, showMemory } from '../lib/api';
import { baseName, plural } from '../lib/format';
import { needsReview } from '../lib/notes';
import { openOverlay, useUi } from '../lib/store';
import type { ItemDto } from '../lib/types';
import { goToRequest } from '../lib/waiting';
import { Icon } from './ui';

export interface NextItem {
  key: string;
  session?: string | null;
  icon: string;
  title: string;
  detail: string;
  action: 'Reply' | 'Review' | 'Resume';
  open: () => void;
}

function requestDetail(items: ItemDto[] = []) {
  for (const item of items) {
    if (!item || !('pending' in item) || !item.pending) continue;
    switch (item.type) {
      case 'permission': return item.headline || item.what;
      case 'ask': return item.question;
      case 'elicit': return item.message;
      case 'plan': return item.summary;
      case 'switch': return item.text;
    }
  }
}

/** Home and Ctrl+K share a queue. Entries only navigate; they never answer or send. */
export function useNextUp(): NextItem[] {
  const bays = useUi((s) => s.bays);
  const missions = useUi((s) => s.missions);
  const sessions = useUi((s) => s.sessions.items);
  const focused = useUi((s) => s.app?.focused);
  const privateSession = bays.find((b) => b.id === focused)?.agent?.incognito;
  const memories = useUi((s) => s.settings?.['memory.enabled'] && !privateSession ? s.memory.memories : null);
  const drafts = useUi((s) => s.drafts);
  const savedDrafts = useUi((s) => s.savedDraftSessions);
  const waiting = bays.some((b) => b.agent?.status.attention && !b.agent.incognito);
  const transcripts = useUi((s) => waiting ? s.transcripts : null);
  const past = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const review = useMemo(() => memories?.filter(needsReview).length ?? 0, [memories]);
  const steps = useMemo(() => {
    const active = (memories ?? []).flatMap((m) => {
      if (m.kind !== 'episode' || m.state !== 'active' || !m.next || m.stale) return [];
      const source = m.sources.at(-1);
      if (!source?.session) return [];
      return [{ id: m.id, session: source.session, at: source.at, detail: m.next, project: m.project }];
    });
    return active.sort((a, b) => b.at - a.at || b.id - a.id);
  }, [memories]);

  return useMemo(() => {
    const items: NextItem[] = [];
    const live = new Map(bays.flatMap((b) => b.agent?.sessionId ? [[b.agent.sessionId, b] as const] : []));
    const covered = new Set<string>();
    for (const b of bays) {
      const agent = b.agent;
      if (!agent?.status.attention) continue;
      items.push({
        key: `request:${b.id}`, session: agent.sessionId, icon: 'bell-dot', action: 'Reply',
        title: agent.incognito ? 'Incognito session' : b.title,
        detail: agent.incognito ? 'Waiting for your reply' : requestDetail(transcripts?.[b.id]) || agent.status.label,
        open: () => goToRequest(b.id),
      });
    }

    for (const m of missions) {
      if (m.status !== 'review') continue;
      const bay = m.bay != null ? bays.find((b) => b.id === m.bay) : m.sessionId ? live.get(m.sessionId) : undefined;
      const session = bay?.agent?.sessionId ?? m.sessionId;
      if (session) covered.add(session);
      if (bay?.agent?.status.attention || bay?.agent?.status.busy) continue;
      const folder = m.dir ? baseName(m.dir) : bay?.folder;
      items.push({
        key: `mission:${m.id}`, session, icon: 'rocket', action: 'Review', title: m.title,
        detail: folder ? `Mission ready for review · ${folder}` : 'Mission ready for review',
        open: () => {
          if (bay) goTo(bay.id);
          else if (session && past.has(session)) void openSession(session);
          else revealMission(m.id);
        },
      });
    }

    if (review) {
      items.push({
        key: 'memory', icon: 'lightbulb-sparkle', action: 'Review', title: 'Memory suggestions',
        detail: `${plural(review, 'suggestion')} to review`, open: () => void showMemory('review'),
      });
    }

    if (privateSession) return items;
    for (const b of bays) {
      const a = b.agent;
      if (!a || b.id === focused || a.incognito || a.status.attention || !drafts[b.id]?.trim()) continue;
      if (a.sessionId && covered.has(a.sessionId)) continue;
      if (a.sessionId) covered.add(a.sessionId);
      items.push({
        key: `draft:${b.id}`, session: a.sessionId, icon: 'edit', action: 'Resume', title: b.title, detail: 'Unsent draft',
        open: () => goTo(b.id),
      });
    }
    for (const session of savedDrafts) {
      const info = past.get(session);
      if (!info || live.has(session) || covered.has(session)) continue;
      covered.add(session);
      items.push({
        key: `draft-session:${session}`, session, icon: 'edit', action: 'Resume', title: info.title, detail: 'Unsent draft',
        open: () => void openSession(session),
      });
    }

    for (const m of missions) if (m.status === 'done' && m.sessionId) covered.add(m.sessionId);
    for (const { session, project, detail } of steps) {
      if (covered.has(session)) continue;
      const bay = live.get(session);
      const agent = bay?.agent;
      if (agent && (agent.incognito || agent.status.busy || agent.status.attention || (project && agent.projectKey !== project))) continue;
      // A summary can outlive the session or arrive from a different PC.
      const title = bay?.title ?? past.get(session)?.title;
      if (!title) continue;
      items.push({
        key: `resume:${session}`, session, icon: 'history', action: 'Resume', title, detail,
        open: () => void openSession(session, true),
      });
    }
    return items;
  }, [bays, missions, past, review, steps, focused, privateSession, drafts, savedDrafts, transcripts]);
}

export function NextItemLabel({ item }: { item: NextItem }) {
  return (
    <>
      <Icon name={item.icon} />
      <span className="finder-item-main">
        <span className="finder-item-title">{item.title}</span>
        <span className="finder-item-sub" data-tip={item.detail.slice(0, 320)}>{item.detail}</span>
      </span>
      <span className="next-action">{item.action}<Icon name="arrow-right" /></span>
    </>
  );
}

export function NextUp() {
  const items = useNextUp();
  if (!items.length) return null;
  return (
    <section className="hero-next" aria-label="Next up">
      <header>
        <h2>Next up</h2>
        <button type="button" className="link-btn" data-tip="Next up in search" data-keys="Ctrl+K" onClick={() => openOverlay({ kind: 'search', query: '! ' })}>
          {items.length > 3 ? `See all ${items.length}` : 'Open in search'}
        </button>
      </header>
      {items.slice(0, 3).map((item) => (
        <button key={item.key} type="button" className="finder-item next-item" onClick={item.open}>
          <NextItemLabel item={item} />
        </button>
      ))}
    </section>
  );
}
