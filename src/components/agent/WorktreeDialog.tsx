import { useEffect, useState } from 'react';
import { act, hasWork, worktreeReview, workSummary } from '../../lib/api';
import { inFolder, plural, shortPath } from '../../lib/format';
import { useUi } from '../../lib/store';
import type { BayId, WorktreeReview } from '../../lib/types';
import { Icon, Modal, Toggle } from '../ui';
import { DiffView, Stats } from './DiffView';

/** A session's worktree: what its branch changes, and merging it, opening a pull request from it, or deleting it. */
export function WorktreeDialog({ bay, onClose }: { bay: BayId; onClose: () => void }) {
  const b = useUi((s) => s.bays.find((x) => x.id === bay) ?? null);
  const home = useUi((s) => s.app?.home);
  const w = b?.agent?.worktree ?? null;
  const [target] = useState(w);
  const path = w && !w.pending && w.path === target?.path && w.id === target.id ? w.path : null;
  const [review, setReview] = useState<WorktreeReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [message, setMessage] = useState('');
  const [remove, setRemove] = useState<boolean | null>(null);
  const [deleting, setDeleting] = useState(false);
  const agentBusy = useUi((s) => !!path && s.bays.some((x) => x.agent && inFolder(x.cwd, path) && (x.agent.status.busy || x.agent.status.attention)));
  const shared = useUi((s) => !!path && s.bays.some((x) => x.id !== bay && x.owner !== bay && inFolder(x.cwd, path)));

  useEffect(() => {
    if (!path) return;
    let live = true;
    setError(null);
    setReview(null);
    worktreeReview(path, true).then(
      (r) => live && setReview(r),
      (e) => live && setError(String(e)),
    );
    return () => {
      live = false;
    };
  }, [path, nonce, agentBusy, w?.busy]);

  // The session closed, or no longer works in a worktree of its own.
  useEffect(() => {
    if (!path) onClose();
  }, [path, onClose]);
  if (!b?.agent || !w || !path) return null;

  const busy = w.busy;
  const loading = !review && !error;
  const work = review ? hasWork(review) : false;
  const base = review ? review.base : w.base;
  const wait = busy ? `${busy} Wait for it to finish.` : agentBusy ? 'Wait for the agent to finish (or stop it) first: it may still be changing files.' : null;
  const close = !shared && (remove ?? !review?.ignored);

  const merge = () => {
    void act({ type: 'worktreeMerge', bay, message, close });
    onClose();
  };
  const publish = () => {
    void act({ type: 'worktreePublish', bay, message });
    onClose();
  };
  const discard = () => {
    void act({ type: 'closeBay', bay, worktree: 'discard' });
    onClose();
  };
  const keep = () => {
    void act({ type: 'closeBay', bay, worktree: 'keep' });
    onClose();
  };

  if (deleting) {
    return (
      <Modal onClose={() => setDeleting(false)} width={460} labelledBy="worktree-title">
        <div className="modal-body worktree">
          <h3 id="worktree-title">Discard this separate copy?</h3>
          <p>
            This closes the session and permanently deletes {shortPath(w.path, home)} and its local branch {w.branch}
            {review && work ? `, including unmerged work (${workSummary(review)})` : ''}. Local settings and other ignored files in this copy are deleted too. The project folder stays as it is.
          </p>
          {(wait || shared || error) && <p role="alert">{wait || error || 'Another session or terminal is using this copy.'}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" autoFocus onClick={() => setDeleting(false)}>
            Keep it
          </button>
          <button type="button" className="btn danger" disabled={!!wait || shared || !review} onClick={discard}>
            Delete copy and branch
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} width={800} labelledBy="worktree-title">
      <div className="modal-body worktree">
        <div className="worktree-head">
          <h3 id="worktree-title">
            <Icon name="git-branch" /> Review separate copy
          </h3>
          <span className="grow" />
          <button type="button" className="icon-btn sm" data-tip="Look again" aria-label="Look again" disabled={loading} onClick={() => setNonce((n) => n + 1)}>
            <Icon name="refresh" />
          </button>
        </div>
        <div className="copy-paths">
          <span>Original project</span>
          <button type="button" data-tip="Reveal project folder" onClick={() => void act({ type: 'revealPath', path: w.repo })}>{shortPath(w.repo, home)}</button>
          <span>Separate copy</span>
          <button type="button" data-tip="Reveal copy folder" onClick={() => void act({ type: 'revealPath', path: w.path })}>{shortPath(w.path, home)}</button>
          <span>Local merge</span>
          <b>{w.branch} → {base ?? 'No target branch'}</b>
        </div>
        {loading ? (
          <div className="rewind-note faint">
            <span className="spinner sm" /> Looking at what changed…
          </div>
        ) : error ? (
          <div className="rewind-note worktree-error">
            <Icon name="warning" /> {error}
          </div>
        ) : review && !work ? (
          <div className="rewind-note faint">Nothing to merge yet. This copy has no changes to apply.</div>
        ) : review ? (
          <>
            <div className="worktree-summary">
              <span>{workSummary(review)}</span>
              <Stats added={review.added} removed={review.removed} />
              {review.dirty && <span className="worktree-tag" data-tip="Merging or opening a pull request commits them first">Not committed yet</span>}
              {review.behind > 0 && base && (
                <span className="worktree-tag warn" data-tip="Merging may need conflicts fixed">
                  {base} has {plural(review.behind, 'new commit')}
                </span>
              )}
            </div>
            {review.overlap.length > 0 && (
              <div className="copy-conflicts" role="status">
                <b><Icon name="warning" /> Possible conflicts</b>
                <div>Changed in both places: {review.overlap.slice(0, 5).join(', ')}{review.overlap.length > 5 && ` and ${review.overlap.length - 5} more`}. If Git can’t merge them, the target branch stays unchanged.</div>
              </div>
            )}
            {review.diff ? <DiffView diff={review.diff} cwd={w.path} truncated={review.truncated} /> : null}
          </>
        ) : null}
        {review?.dirty && (
          <label className="worktree-field">
            <span>Commit message · Applying or sharing commits all edits and new files in the copy, except files ignored by Git.</span>
            <input className="input" value={message} placeholder={b.title} spellCheck autoComplete="off" onChange={(e) => setMessage(e.target.value)} />
          </label>
        )}
        {work && (
          <p>
            {base ? <>Applying merges into <b>{base}</b> on this computer without pushing. </> : 'There is no local target branch. '}
            Opening a pull request pushes <b>{w.branch}</b> for review instead.
          </p>
        )}
        {shared ? (
          <p>Another session or terminal is using this copy, so it won’t be removed.</p>
        ) : work && base && (
          <label className="worktree-close">
            <Toggle on={close} onChange={setRemove} label="Close the session and remove the copy after merging" />
            <span>After applying, close this session and delete the copy and its local branch{review?.ignored ? ', including files ignored by Git' : ''}.</span>
          </label>
        )}
        {review?.ignored && !close && <p>Local files ignored by Git stay in the copy. They won’t be merged or pushed.</p>}
        {wait && (
          <div className="rewind-note faint">
            {busy && <span className="spinner sm" />} {wait}
          </div>
        )}
      </div>
      <div className="modal-foot worktree-actions">
        <button type="button" className="btn ghost worktree-delete" disabled={!!wait || shared || !review} onClick={() => setDeleting(true)}>
          <Icon name="trash" /> Discard copy…
        </button>
        <button type="button" className="btn ghost" disabled={!!wait} data-tip="Close this session. Reopen the copy later from Project copies." onClick={keep}>
          Keep for later
        </button>
        <span className="grow" />
        <button type="button" className="btn ghost" disabled={!!wait || !work} data-tip={review && !work ? 'Nothing to open a pull request for yet' : 'Commit what isn’t committed, push the branch and open a pull request'} onClick={publish}>
          <Icon name="git-pull-request" /> Open pull request
        </button>
        <button
          type="button"
          className="btn primary"
          autoFocus
          disabled={!!wait || !work || !base}
          data-tip={!base ? 'No local target branch. Open a pull request instead.' : `Merge into ${base} on this computer`}
          onClick={merge}
        >
          <Icon name="git-merge" /> <span className="ellipsis">{base ? `Apply changes to ${base}` : 'Apply changes'}</span>
        </button>
      </div>
    </Modal>
  );
}
