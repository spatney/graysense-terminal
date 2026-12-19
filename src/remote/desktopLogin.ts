import { beforeAuthStateChanged, GoogleAuthProvider, signInWithCredential, type Auth } from 'firebase/auth';
import { native } from '../lib/platform';
import { toast } from '../lib/store';

// Only imported by the desktop sharing dialog, never by the mirrored app.
export async function desktopLogin(auth: Auth, signal: AbortSignal) {
  const bridge = native;
  if (!bridge) throw new Error('Desktop sign-in requires Graysense.');
  const { apiKey, projectId, appId } = auth.app.options;
  const request = crypto.randomUUID();
  const cancel = () => void bridge.invoke('cancel_google_sign_in', { request }).catch(() => {
    toast('warn', 'Close the sign-in tab in your browser. This request will expire automatically.');
  });
  signal.addEventListener('abort', cancel);
  // The dialog can also close while Firebase is validating the returned credential.
  const off = beforeAuthStateChanged(auth, (user) => { if (user) signal.throwIfAborted(); });
  try {
    const id = await bridge.invoke<string>('remote_google_sign_in', { request, config: { apiKey, projectId, appId } });
    signal.throwIfAborted();
    await signInWithCredential(auth, GoogleAuthProvider.credential(id));
  } finally {
    off();
    signal.removeEventListener('abort', cancel);
  }
}
