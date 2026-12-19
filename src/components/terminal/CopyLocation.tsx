import { openWorktreeTerminal } from '../../lib/api';
import { inFolder } from '../../lib/format';
import { useUi } from '../../lib/store';
import type { BayDto } from '../../lib/types';
import { Icon } from '../ui';

export function CopyLocation({ bay }: { bay: BayDto }) {
  const owner = bay.owner;
  const copy = useUi((s) => owner == null ? null : s.bays.find((b) => b.id === owner)?.agent?.worktree);
  if (owner != null && copy && !copy.pending && !inFolder(bay.cwd, copy.path)) {
    return (
      <button
        type="button"
        className="terminal-copy outside"
        data-tip={`Outside this session’s separate copy (${copy.path}). Keep this terminal open separately and start a new one in the copy.`}
        aria-label="Outside this session’s copy. Open terminal in copy"
        disabled={!!copy.busy}
        onClick={() => void openWorktreeTerminal(owner, bay.id)}
      >
        <Icon name="warning" /> <span className="ellipsis">Outside copy · Open in copy</span>
      </button>
    );
  }
  const branch = copy?.branch || bay.copyBranch;
  if (!branch) return null;
  return (
    <span className="terminal-copy" data-tip={`Separate copy · ${branch}\nLast known folder: ${bay.cwd}`}>
      <Icon name="git-branch" /> <span className="ellipsis">Separate copy · {branch}</span>
    </span>
  );
}
