import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import { spacing } from '@leafygreen-ui/tokens';

import {
  ContextMenuProvider as ContextMenuProviderBase,
  useContextMenu,
  type ContextMenuItem,
  type ContextMenuItemGroup,
  type ContextMenuWrapperProps,
  contextMenuClassName,
} from '@mongodb-js/compass-context-menu';
import { thinScrollbarStyles } from '../hooks/thin-scrollbar-styles';
import { Menu, MenuItem, MenuSeparator, SubMenu } from './leafygreen';

export type {
  ContextMenuItem,
  ContextMenuItemGroup,
} from '@mongodb-js/compass-context-menu';

// TODO: Remove these once https://jira.mongodb.org/browse/LG-5013 is resolved

const menuStyles = css({
  paddingTop: spacing[150],
  paddingBottom: spacing[150],
  width: 'max-content',
  // LG default width for menu
  minWidth: 210,
});

const itemStyles = css({
  paddingTop: 0,
  paddingBottom: 0,
  fontSize: '.8em',
});

export function ContextMenuProvider({
  children,
  onContextMenuItemClick,
  onContextMenuOpen,
}: {
  children: React.ReactNode;
  onContextMenuOpen?: (itemGroups: ContextMenuItemGroup[]) => void;
  onContextMenuItemClick?: (
    itemGroup: ContextMenuItemGroup,
    item: ContextMenuItem
  ) => void;
}) {
  return (
    <ContextMenuProviderBase
      menuWrapper={(props) => (
        <ContextMenu
          {...props}
          onContextMenuItemClick={onContextMenuItemClick}
        />
      )}
      onContextMenuOpen={onContextMenuOpen}
    >
      {children}
    </ContextMenuProviderBase>
  );
}

export function ContextMenu({
  menu,
  onContextMenuItemClick,
}: ContextMenuWrapperProps & {
  onContextMenuItemClick?: (
    itemGroup: ContextMenuItemGroup,
    item: ContextMenuItem
  ) => void;
}) {
  const menuRef = useRef(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  const { position, itemGroups } = menu;

  // TODO: Remove when https://jira.mongodb.org/browse/LG-5342 is resolved
  useLayoutEffect(() => {
    if (anchorRef.current) {
      anchorRef.current.style.left = `${position.x}px`;
      anchorRef.current.style.top = `${position.y}px`;
    }
  }, [position]);

  return (
    <div data-testid="context-menu-container">
      <div
        data-testid="context-menu-anchor"
        ref={anchorRef}
        style={{
          position: 'fixed',
          left: position.x,
          top: position.y,
          // This is to ensure the menu gets positioned correctly as the left and top updates
          width: 1,
          height: 1,
          // The anchor stays where the last menu opened. Without this, the next
          // right-click on that spot lands on it instead of on the content.
          pointerEvents: 'none',
        }}
      />
      <Menu
        data-testid="context-menu"
        refEl={anchorRef}
        ref={menuRef}
        open={menu.isOpen}
        setOpen={menu.close}
        justify="start"
        maxHeight={Number.MAX_SAFE_INTEGER}
        className={cx(menuStyles, thinScrollbarStyles, contextMenuClassName)}
      >
        {itemGroups.map(
          (itemGroup: ContextMenuItemGroup, groupIndex: number) => {
            return (
              <div
                key={`menu-group-${groupIndex}`}
                data-testid={`menu-group-${groupIndex}`}
              >
                {itemGroup.items.map(
                  (item: ContextMenuItem, itemIndex: number) => {
                    const testId = `menu-group-${groupIndex}-item-${itemIndex}`;
                    const stopMouseDown = (evt: React.MouseEvent) => {
                      // Keep focus on the element that was right-clicked to open the menu.
                      evt.preventDefault();
                      evt.stopPropagation();
                    };
                    if (item.items) {
                      return (
                        <SubMenu
                          key={testId}
                          data-text={item.label}
                          data-testid={testId}
                          className={itemStyles}
                          title={item.label}
                          onMouseDown={stopMouseDown}
                        >
                          {item.items.map((subItem, subIndex) => (
                            <MenuItem
                              key={`${testId}-${subIndex}`}
                              data-text={subItem.label}
                              data-testid={`${testId}-${subIndex}`}
                              className={itemStyles}
                              onMouseDown={stopMouseDown}
                              onClick={(evt: React.MouseEvent) => {
                                subItem.onAction?.(evt);
                                onContextMenuItemClick?.(itemGroup, subItem);
                                menu.close();
                              }}
                            >
                              {subItem.label}
                            </MenuItem>
                          ))}
                        </SubMenu>
                      );
                    }
                    return (
                      <MenuItem
                        key={testId}
                        data-text={item.label}
                        data-testid={testId}
                        className={itemStyles}
                        onMouseDown={stopMouseDown}
                        onClick={(evt: React.MouseEvent) => {
                          item.onAction?.(evt);
                          onContextMenuItemClick?.(itemGroup, item);
                          menu.close();
                        }}
                      >
                        {item.label}
                      </MenuItem>
                    );
                  }
                )}
                {groupIndex < itemGroups.length - 1 && (
                  <div
                    key={`menu-group-${groupIndex}-separator`}
                    data-testid={`menu-group-${groupIndex}-separator`}
                  >
                    <MenuSeparator />
                  </div>
                )}
              </div>
            );
          }
        )}
      </Menu>
    </div>
  );
}

function useCommittedGroupReader<Groups>(
  read: (event: MouseEvent) => Groups
): (event: MouseEvent) => Groups {
  const latest = useRef(read);
  useLayoutEffect(() => {
    latest.current = read;
  }, [read]);
  return React.useCallback(
    (event: MouseEvent) => latest.current(event),
    [latest]
  );
}

/** Registers context menu groups - groups and items that are `undefined` will get filtered. */
export function useContextMenuGroups(
  getGroups: (event: MouseEvent) => (
    | (Omit<ContextMenuItemGroup, 'items'> & {
        items: undefined | (ContextMenuItem | undefined)[];
      })
    | undefined
  )[],
  _dependencies?: React.DependencyList
): React.RefCallback<HTMLElement> {
  const readGroupsCurrent = useCommittedGroupReader(getGroups);
  const contextMenu = useContextMenu();
  const readGroups = React.useCallback(
    (event: MouseEvent) => {
      const groups = readGroupsCurrent(event);
      // Cleanup all undefined fields across items and groups which is used
      // for conditional displaying of groups and items.
      return groups
        .filter(
          (group): group is ContextMenuItemGroup =>
            group !== undefined &&
            group.items !== undefined &&
            group.items.length > 0
        )
        .map(({ items, telemetryLabel }) => ({
          items: items?.filter((item) => item !== undefined),
          telemetryLabel,
        }));
    },
    [readGroupsCurrent]
  );
  return useMemo(
    () => contextMenu.registerItemGroups(readGroups),
    [contextMenu, readGroups]
  );
}

export { createContextMenuRef } from '@mongodb-js/compass-context-menu';
