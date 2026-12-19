import { memo, useLayoutEffect, useRef, useState } from 'react';
import '../../styles/app.css';
import '../../styles/panels/mcp.css';
import '../../styles/panels/memory.css';
import '../../styles/panels/missions.css';
import '../../styles/panels/notes.css';
import '../../styles/panels/plugins.css';
import '../../styles/panels/customize.css';
import '../../styles/panels/settings.css';
import '../../styles/panels/sync.css';
import '../../styles/pages.css';
import './desktop.css';
import { App } from '../../App';
import { closeMenu } from '../../components/ui';
import { installKeyClock } from '../../lib/focus';
import { installBackend } from '../../lib/platform';
import type { Client } from '../relay';
import { browserBackend } from './client';
import type { SharedUi } from './protocol';

// Let the same store subscriptions as on desktop drive rendering, not every relay packet.
const MirroredApp = memo(App);

/** The desktop UI runs unchanged. Only its backend and the initial state differ. */
export default function Desktop({ state, epoch, client, disconnect }: {
  state: SharedUi; epoch: string; client: Client; disconnect: () => void;
}) {
  const bridge = useRef<ReturnType<typeof browserBackend> | null>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const theme = document.documentElement.dataset.theme;
    const link = browserBackend(client, epoch, disconnect);
    const remove = installBackend(link.backend);
    bridge.current = link;
    installKeyClock();
    const context = (e: MouseEvent) => {
      if (!(e.target as Element).closest('input, textarea, .selectable, .xterm')) e.preventDefault();
    };
    window.addEventListener('contextmenu', context);
    setReady(true);
    return () => {
      window.removeEventListener('contextmenu', context);
      bridge.current = null;
      closeMenu();
      remove();
      link.close();
      document.documentElement.dataset.theme = theme;
    };
  }, [client, epoch, disconnect]);
  useLayoutEffect(() => bridge.current?.update(state), [state]);
  return ready ? <MirroredApp /> : null;
}
