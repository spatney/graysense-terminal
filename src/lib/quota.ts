import { human } from './format';
import type { ModelDto, ModelUsage, QuotaDto } from './types';

/** Premium requests can be fractional (models cost 0.33×, 1×, 10×…), and allowances large (813,000). */
export function requestCount(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

const count = requestCount;

/** When the allowance starts again ("Resets Jan 1"), or '' when the runtime doesn't say. */
export function resetLabel(date: string | null): string {
  if (!date) return '';
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? '' : `Resets ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function resets(date: string | null): string {
  const r = resetLabel(date);
  return r ? ` ${r}.` : '';
}

/** The premium allowance in a few words (and a tooltip's worth), plus what the focused session has used. */
export function quotaStatus(q: QuotaDto, sessionCost?: number | null): { text: string; tip: string; low: boolean } {
  const session = sessionCost ? ` This session used ${count(sessionCost)}.` : '';
  if (q.unlimited) {
    return { text: 'Unlimited', tip: `Premium requests are unlimited.${session}`, low: false };
  }
  if (q.entitlement > 0) {
    const left = Math.max(0, q.entitlement - q.used);
    if (left === 0 && q.overage > 0) {
      return { text: `${count(q.overage)} over`, tip: `All ${q.entitlement} premium requests are used, and ${count(q.overage)} more were billed as extra.${resets(q.resetDate)}${session}`, low: true };
    }
    return {
      text: `${count(left)} left`,
      tip: `${count(left)} of ${q.entitlement} premium requests left.${resets(q.resetDate)}${session}`,
      low: left < q.entitlement * 0.1,
    };
  }
  const pct = Math.round(q.remainingPercent);
  return { text: `${pct}% left`, tip: `${pct}% of your premium allowance is left.${resets(q.resetDate)}${session}`, low: q.remainingPercent < 10 };
}

/** A session's tokens by model, for tooltips: "Tokens this session: GPT-5 1.5k · Claude Sonnet 4.5 500". */
export function usageLine(usage: ModelUsage[] | undefined, models: ModelDto[]): string {
  if (!usage?.length) return '';
  const name = (id: string) => models.find((m) => m.id === id)?.name || id;
  return `Tokens this session: ${usage.map((u) => `${name(u.model)} ${human(u.input + u.output)}`).join(' · ')}`;
}