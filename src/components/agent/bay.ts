import { createContext } from 'react';
import type { BayId } from '../../lib/types';

/** The session a part of the window belongs to (diffs and previews in it can attach lines to its message). */
export const InBay = createContext<BayId | null>(null);