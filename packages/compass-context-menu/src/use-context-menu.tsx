import type { RefCallback } from 'react';
import { useContext, useMemo, useRef } from 'react';
import { ContextMenuContext } from './context-menu-provider';
import { appendContextMenuContent } from './context-menu-content';
import type { ContextMenuItem, ContextMenuItemGroup } from './types';

type MenuGroups<T extends ContextMenuItem> =
  | ContextMenuItemGroup<T>[]
  | ((event: MouseEvent) => ContextMenuItemGroup<T>[]);

export type ContextMenuMethods<T extends ContextMenuItem> = {
  /**
   * Close the context menu.
   */
  close(): void;
  /**
   * Register the menu item group for the context menu.
   * @returns a callback ref to be passed onto the element responsible for triggering the menu.
   */
  registerItemGroups(groups: MenuGroups<T>): RefCallback<HTMLElement>;
};

export function createContextMenuRef<T extends ContextMenuItem>(
  groups: MenuGroups<T>
): RefCallback<HTMLElement> {
  let previous: HTMLElement | null = null;
  function listener(event: MouseEvent): void {
    appendContextMenuContent(
      event,
      ...(typeof groups === 'function' ? groups(event) : groups)
    );
  }
  return (trigger) => {
    previous?.removeEventListener('contextmenu', listener);
    trigger?.addEventListener('contextmenu', listener);
    previous = trigger;
  };
}

export function useContextMenu<
  T extends ContextMenuItem = ContextMenuItem,
>(): ContextMenuMethods<T> {
  const context = useContext(ContextMenuContext);
  const previous = useRef<RefCallback<HTMLElement> | null>(null);

  return useMemo(() => {
    if (!context) {
      throw new Error('useContextMenu called outside of the provider');
    }

    return {
      close: context.close.bind(context),
      /**
       * @returns a callback ref, passed onto the element responsible for triggering the menu.
       */
      registerItemGroups(groups: MenuGroups<T>) {
        const ref = createContextMenuRef(groups);
        return (trigger) => {
          if (trigger) {
            previous.current?.(null);
            previous.current = ref;
          } else if (previous.current === ref) {
            previous.current = null;
          }
          ref(trigger);
        };
      },
    };
  }, [context]);
}
