import { useEffect } from 'react';
import { useUi } from '../../lib/store';
import { dismissTip, pickTip, showingTip, useTips } from '../../lib/tips';
import { Icon, Kbd } from '../ui';

/** Now and then, a tip about something you haven't used yet (Settings › Appearance › Tips). */
export function TipLine() {
  const on = useUi((s) => s.settings?.show_tips ?? true);
  const agents = useUi((s) => s.bays.filter((b) => b.kind === 'agent').length);
  const tips = useTips();
  const today = new Date().toDateString();
  const pick = on ? pickTip(tips, agents, today) : null;
  const fresh = pick?.fresh ? pick.tip.id : null;
  useEffect(() => {
    if (fresh) showingTip(fresh, today);
  }, [fresh, today]);
  if (!pick) return null;
  const { tip } = pick;
  return (
    <div className="tip-line" role="note">
      <Icon name="lightbulb" />
      <span className="grow">
        {tip.keys && <Kbd keys={tip.keys} />} {tip.text}
      </span>
      <button type="button" className="icon-btn sm" aria-label="Dismiss tip" data-tip="Don't show this tip again" onClick={() => dismissTip(tip.id)}>
        <Icon name="close" />
      </button>
    </div>
  );
}
