import { native } from './platform';
import { useUi } from './store';
import type { AtStake } from './types';

/** What closing Graysense stops, in words. Agents carry on the next time; commands don't. */
export function stopsText({ agents, commands }: AtStake): string {
  const out: string[] = [];
  if (agents === 1) out.push("An agent hasn't finished. It picks up where it left off when Graysense is back.");
  else if (agents) out.push(`${agents} agents haven't finished. They pick up where they left off when Graysense is back.`);
  if (commands === 1) out.push('A terminal is still running a command, which stops for good.');
  else if (commands) out.push(`${commands} terminals are still running commands, which stop for good.`);
  return out.join(' ');
}

/** The window asks here before it closes, when that would stop something. */
export function installClosing() {
  if (!native) return;
  void native.listen<AtStake>('close-asked', ({ payload }) => {
    // A file with unsaved edits holds the window open itself, and asks about those first.
    if (window.dispatchEvent(new Event('beforeunload', { cancelable: true }))) useUi.setState({ closing: payload });
  });
}
