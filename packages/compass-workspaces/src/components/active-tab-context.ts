import { createContext, useContext } from 'react';

// Everything outside of the tab contents counts as active
export const IsActiveWorkspaceTabContext = createContext(true);

/**
 * Returns `false` in the contents of a tab that is in the background or is
 * shown on the other side of a split. Only the active tab should react to
 * shortcuts and fill things that exist once in the window, like menus.
 */
export function useIsActiveWorkspaceTab(): boolean {
  return useContext(IsActiveWorkspaceTabContext);
}

export const IsVisibleWorkspaceTabContext = createContext(true);

/**
 * Returns `false` only in the contents of a tab that is in the background. Those
 * stay mounted, so anything that asks the server again and again has to stop.
 */
export function useIsVisibleWorkspaceTab(): boolean {
  return useContext(IsVisibleWorkspaceTabContext);
}
