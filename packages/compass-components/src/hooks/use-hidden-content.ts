import { createContext, useContext } from 'react';

export const HiddenContentContext = createContext(false);

/**
 * Returns `true` in content that stays mounted while it is not shown, like a
 * visited tab. Anything that renders outside of that content (dialogs, portals)
 * has to close, because hiding the content doesn't hide it. An open modal dialog
 * would even block the whole window without being visible.
 */
export function useIsHiddenContent(): boolean {
  return useContext(HiddenContentContext);
}
