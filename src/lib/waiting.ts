import { focusBay, goTo } from './api';
import { pageOf } from './bays';
import { revealPrompt, toast, useUi } from './store';
import { used } from './tips';
import type { BayDto, BayId, ItemDto } from './types';

export interface Waiting {
  bay: BayId;
  index: number;
}

const PROMPTS = new Set<ItemDto['type']>(['permission', 'ask', 'elicit', 'plan', 'switch']);

/** Every prompt waiting for an answer, in tab order and then in the order they came. */
export function waitingPrompts(bays: BayDto[], transcripts: Record<BayId, (ItemDto | undefined)[]>): Waiting[] {
  const out: Waiting[] = [];
  for (const b of bays) {
    if (b.kind !== 'agent') continue;
    (transcripts[b.id] ?? []).forEach((it, index) => {
      if (it && PROMPTS.has(it.type) && (it as { pending?: boolean }).pending) out.push({ bay: b.id, index });
    });
  }
  return out;
}

/** The prompt that has the keyboard, as `bay:index`. */
const promptInFocus = () => document.activeElement?.closest<HTMLElement>('[data-prompt]')?.dataset.prompt;

/** Go to the first question still waiting in the chosen session, even from another page. */
export function goToRequest(bay: BayId) {
  const s = useUi.getState();
  const b = s.bays.find((b) => b.id === bay);
  if (!b) return toast('info', 'That session is closed.');
  const request = waitingPrompts([b], s.transcripts)[0];
  if (!request) return goTo(bay);
  void focusBay(bay);
  revealPrompt(bay, request.index);
}

/**
 * Go to the next prompt waiting for you: the one after the prompt you're in, or the first from
 * the tab you're in onwards. Returns whether there was one.
 */
export function nextWaiting(): boolean {
  const s = useUi.getState();
  const list = waitingPrompts(s.bays, s.transcripts);
  if (!list.length) return false;
  const here = promptInFocus();
  const at = here ? list.findIndex((w) => `${w.bay}:${w.index}` === here) : -1;
  let next: Waiting;
  if (at >= 0) next = list[(at + 1) % list.length];
  else {
    const order = s.bays.map((b) => b.id);
    const from = Math.max(0, order.indexOf(s.app?.focused ?? -1));
    next = list.find((w) => order.indexOf(w.bay) >= from) ?? list[0];
  }
  if (s.app?.focused !== next.bay || pageOf(s.settings?.side_panel)) void focusBay(next.bay);
  revealPrompt(next.bay, next.index);
  return true;
}

/** Ctrl+Shift+A: the next prompt waiting for you, or a word that there's none. */
export function goToWaiting() {
  used('jump');
  if (!nextWaiting()) toast('info', 'Nothing needs you right now.');
}