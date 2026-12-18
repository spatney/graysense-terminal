import { useState } from 'react';
import { act, signInToCopilot } from '../../lib/api';
import type { SetupDto } from '../../lib/types';
import { Icon } from '../ui';

const SAY: Record<SetupDto['kind'], { icon: string; title: string; body: string }> = {
  missing: {
    icon: 'warning',
    title: "Graysense couldn't load the Copilot runtime",
    body: 'The runtime comes with Graysense. Try again, or check the details below. If the problem continues, reinstall the latest version of Graysense.',
  },
  signedOut: {
    icon: 'account',
    title: 'Sign in to GitHub Copilot',
    body: 'Graysense will open a terminal to guide you through signing in with your GitHub account.',
  },
  failed: {
    icon: 'error',
    title: "Copilot couldn't start",
    body: 'Something went wrong starting the Copilot runtime. Try again, or look at the details.',
  },
};

/** What stands between you and Copilot, and what to do about it. */
export function SetupCard({ setup }: { setup: SetupDto }) {
  const [details, setDetails] = useState(false);
  const say = SAY[setup.kind];
  const signedOut = setup.kind === 'signedOut';
  return (
    <section className="setup-card" aria-labelledby="setup-title">
      <div className="setup-head">
        <Icon name={say.icon} />
        <h2 id="setup-title">{say.title}</h2>
      </div>
      <p>{say.body}</p>
      <div className="setup-actions">
        {signedOut && (
          <button type="button" className="btn primary" onClick={() => void signInToCopilot()}>
            <Icon name="sign-in" /> Sign in
          </button>
        )}
        <button type="button" className={`btn ${signedOut ? '' : 'primary'}`} disabled={setup.checking} onClick={() => void act({ type: 'clientRetry' })}>
          {setup.checking ? (
            <>
              <span className="spinner sm" /> Checking…
            </>
          ) : (
            <>
              <Icon name="refresh" /> Try again
            </>
          )}
        </button>
        {setup.detail && (
          <button type="button" className="link-btn" aria-expanded={details} onClick={() => setDetails(!details)}>
            {details ? 'Hide details' : 'Details'}
          </button>
        )}
      </div>
      {details && <pre className="setup-detail selectable">{setup.detail}</pre>}
    </section>
  );
}
