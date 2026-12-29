import { showSettings } from './api';
import type { BayId } from './types';

/** Open Settings at GitHub sync. */
export function showSyncSettings() {
  return showSettings('sync');
}

/** Scroll session `bay`'s conversation to the message you sent before or after the one in view. */
export const goThroughMessages = (bay: BayId, by: 1 | -1) => window.dispatchEvent(new CustomEvent('gs-chat-message', { detail: { bay, by } }));
