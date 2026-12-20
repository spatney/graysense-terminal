import { type ReactNode, useContext, useId, useState } from 'react';
import { web } from '../../lib/platform';
import { ComposerKeyboard, MOBILE } from '../../remote/viewport';
import { Icon, useMedia } from '../ui';

export function useMobileComposer() {
  return useMedia(web ? MOBILE : null);
}

export const mobileChatInput = {
  autoCorrect: 'off', autoComplete: 'off', autoCapitalize: 'none', spellCheck: false,
  writingsuggestions: 'false', enterKeyHint: 'send',
} as const;

function ToolsToggle({ controls, approving }: { controls: string; approving?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <button
      type="button"
      className="icon-btn composer-toggle"
      aria-label={expanded ? 'Hide message tools' : 'Show message tools'}
      aria-description={approving ? 'Approving all tool calls' : undefined}
      aria-controls={controls}
      aria-expanded={expanded}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => setExpanded(!expanded)}
    >
      {!expanded && approving && <Icon name="shield" className="mode-auto" />}
      <Icon name={expanded ? 'chevron-down' : 'chevron-up'} />
    </button>
  );
}

/** Keep the same controls mounted across keyboard resizes, but start each draft folded. */
export function ComposerTools({ children, approving }: { children: ReactNode; approving?: boolean }) {
  const typing = useContext(ComposerKeyboard);
  const id = useId();
  if (!web) return children;
  return (
    <>
      {typing && <ToolsToggle controls={id} approving={approving} />}
      <div className="composer-tools" id={id}>{children}</div>
    </>
  );
}
