import { setSide } from './api';

/** Open Settings at GitHub sync (once the panel has loaded and laid out). */
export async function showSyncSettings() {
  await setSide('settings');
  for (let tries = 0; tries < 60; tries++) {
    const section = document.getElementById('settings-sync');
    if (section) {
      section.scrollIntoView({ block: 'start' });
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}
