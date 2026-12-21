import { useSyncExternalStore } from 'react';

import { useAppState } from '../app-state.js';

/** From this width the sessions list and the detail sit side by side (05 Rec-10). */
export const WIDE_LAYOUT_QUERY = '(min-width: 900px)';

const NEVER = () => () => undefined;
const NARROW = () => false;

/** Whether the screen is wide enough for two panes; narrow where the platform cannot tell. */
export function useWideLayout(): boolean {
  const query = useAppState().platform.wideLayout;
  return useSyncExternalStore(query?.subscribe ?? NEVER, query?.matches ?? NARROW, NARROW);
}
