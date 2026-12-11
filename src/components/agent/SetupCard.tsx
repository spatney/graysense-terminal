import { useState } from 'react';
import { act, newShell } from '../../lib/api';
import type { SetupDto } from '../../lib/types';
import { Icon } from '../ui';

const SAY: Record<SetupDto['kind'], { icon: string; title: string; body: string }> = {
  missing: {
    icon: 'cloud-download',
    title: "Copilot isn't on this PC yet",
    body: "Graysense runs agents with the GitHub Copilot runtime (copilot-runtime.exe), and couldn't find it. Building Graysense on this PC puts it in place, or set COPILOT_CLI_PATH to one. Then try again.",
  },
  signedOut: {
    icon: 'account',
    title: 'Sign in to GitHub Copilot',
    body: 'Copilot needs your GitHub account. Sign in once in a terminal; Graysense notices when you come back to it.',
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
          <button type="button" className="btn primary" onClick={() => void newShell(null, 'copilot login')}>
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
      {signedOut && (
        <p className="faint">
          Sign-in uses the GitHub Copilot CLI. Don't have it? <code>winget install GitHub.Copilot</code>
        </p>
      )}
    </section>
  );
}
