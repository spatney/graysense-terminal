import { native } from './platform';

/** Enough to find out what went wrong, without filling the log. */
const MOST = 50;
const told = new Set<string>();

/** Put something that went wrong in the page in Graysense's log: nobody has its console open. */
export function report(where: string, error: unknown) {
  // `stack` starts with the message in Chromium.
  const text = `${where}: ${error instanceof Error ? (error.stack ?? String(error)) : String(error)}`;
  if (!native || told.size >= MOST || told.has(text)) return;
  told.add(text);
  void native.invoke('page_error', { text }).catch(() => {});
}

export function installErrorLog() {
  window.addEventListener('error', (e) => {
    // The browser puts off some measuring to the next frame: nothing went wrong.
    if (!e.message.startsWith('ResizeObserver loop')) report('Uncaught', e.error ?? e.message);
  });
  window.addEventListener('unhandledrejection', (e) => report('Unhandled', e.reason));
  document.addEventListener('securitypolicyviolation', (e) => report('Blocked', `${e.effectiveDirective} ${e.blockedURI}`));
}
