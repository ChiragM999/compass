import React, { useCallback, useMemo } from 'react';
import {
  cx,
  css,
  Badge,
  BadgeVariant,
  palette,
  ItemActionControls,
  useDarkMode,
  useContextMenuGroups,
  type ItemAction,
  type ContextMenuItemGroup,
} from '@mongodb-js/compass-components';
import {
  ConnectionStatus,
  useProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { PlaceholderItem } from './placeholder';
import StyledNavigationItem from './styled-navigation-item';
import { NavigationBaseItem } from './base-navigation-item';
import type { NavigationItemActions } from './item-actions';
import type { SidebarTreeItem, SidebarActionableItem } from './tree-data';
import { getTreeItemStyles } from './utils';
import type { ActionPayload, Actions, OnItemAction } from './constants';
import { NavigationItemIcon } from './navigation-item-icon';
import { itemActionsToContextMenuGroups } from './context-menus';
import {
  productionProtectionActions,
  runProductionAction,
} from './production-protection-actions';

const productionBadgeStyles = css({ flexShrink: 0 });

const nonGenuineBtnStyles = css({
  color: palette.yellow.dark2,
  background: palette.yellow.light3,
  border: `1px solid ${palette.yellow.light2}`,
  '&:focus': {
    color: palette.yellow.dark2,
  },
  '&:focus::before': {
    background: palette.yellow.light3,
  },
  '&:hover': {
    color: palette.yellow.dark2,
  },
  '&:hover::before': {
    background: palette.yellow.light3,
  },
});

const nonGenuineBtnStylesDarkMode = css({
  color: palette.yellow.light2,
  background: palette.yellow.dark3,
  border: `1px solid ${palette.yellow.dark2}`,
  '&:focus': {
    color: palette.yellow.light2,
  },
  '&:focus::before': {
    background: palette.yellow.dark3,
  },
  '&:hover': {
    color: palette.yellow.light2,
  },
  '&:hover::before': {
    background: palette.yellow.dark3,
  },
});

const csfleBtnStyles = css({
  color: palette.gray.dark1,
  background: palette.gray.light3,
  border: `1px solid ${palette.gray.light2}`,
  '&:focus': {
    color: palette.gray.dark1,
  },
  '&:focus::before': {
    background: palette.gray.light3,
  },
  '&:hover': {
    color: palette.gray.dark1,
  },
  '&:hover::before': {
    background: palette.gray.light3,
  },
});

const csfleBtnStylesDarkMode = css({
  color: palette.gray.light3,
  background: palette.gray.dark1,
  border: `1px solid ${palette.gray.base}`,
  '&:focus': {
    color: palette.gray.light3,
  },
  '&:focus::before': {
    background: palette.gray.dark1,
  },
  '&:hover': {
    color: palette.gray.light3,
  },
  '&:hover::before': {
    background: palette.gray.dark1,
  },
});

type NavigationItemProps = {
  item: SidebarTreeItem;
  isActive: boolean;
  isFocused: boolean;
  getItemActions: (item: SidebarTreeItem) => {
    actions: NavigationItemActions;
    config?: {
      collapseAfter: number;
    };
  };
  onItemAction: OnItemAction;
  onItemExpand(item: SidebarActionableItem, isExpanded: boolean): void;
  getContextMenuGroups(item: SidebarTreeItem): ContextMenuItemGroup[];
};

export function NavigationItem({
  item,
  isActive,
  isFocused,
  onItemAction,
  onItemExpand,
  getItemActions,
  getContextMenuGroups,
}: NavigationItemProps) {
  const isDarkMode = useDarkMode();
  const enableProductionProtection = usePreference(
    'enableProductionProtection'
  );
  const productionConnectionId =
    enableProductionProtection && item.type === 'connection'
      ? item.connectionInfo.id
      : undefined;
  const protection = useProductionProtection(productionConnectionId);
  const productionActions = useMemo(() => {
    if (!productionConnectionId || item.type !== 'connection') return [];
    return productionProtectionActions(
      protection,
      item.connectionStatus === 'connected'
    );
  }, [item, productionConnectionId, protection]);

  const onAction = useCallback(
    (action: Actions, actionPayload?: unknown) => {
      switch (action) {
        case 'mark-as-production':
        case 'unlock-production':
        case 'lock-production':
        case 'remove-production-protection':
          if (productionConnectionId && item.type === 'connection') {
            void runProductionAction(item, action);
          }
          return;
      }
      if (item.type !== 'placeholder') {
        onItemAction(item, action, actionPayload as ActionPayload | undefined);
      }
    },
    [item, onItemAction, productionConnectionId]
  );

  const style = useMemo(() => getTreeItemStyles(item), [item]);

  const actionProps = useMemo(() => {
    const { actions, config: actionsConfig } = getItemActions(item);
    const combinedActions: NavigationItemActions = productionActions.length
      ? [...actions]
      : actions;
    if (productionActions.length) {
      if (actions.length) combinedActions.push({ separator: true });
      combinedActions.push(...productionActions);
    }

    return {
      actions: combinedActions,
      onAction: onAction,
      ...(typeof actionsConfig?.collapseAfter === 'number' && {
        collapseAfter: actionsConfig?.collapseAfter,
      }),
      ...(item.type === 'database' && {
        collapseToMenuThreshold: 3,
      }),
    };
  }, [getItemActions, item, onAction, productionActions]);

  const contextMenuTriggerRef: React.RefCallback<HTMLDivElement> =
    useContextMenuGroups(() => {
      const groups = getContextMenuGroups(item);
      if (item.type === 'connection' && productionActions.length) {
        groups.push(
          ...itemActionsToContextMenuGroups(
            'Connection Tree Item',
            item,
            (_item, action) => onAction(action),
            productionActions
          )
        );
      }
      return groups;
    }, [item, getContextMenuGroups, onAction, productionActions]);

  const itemDataProps = useMemo(() => {
    if (item.type === 'placeholder') {
      return {};
    }
    if (item.type === 'folder') {
      return {
        'data-folder-id': item.folderId,
        'data-folder-name': item.name,
      };
    }
    if (item.type === 'connection') {
      return {
        'data-is-active': isActive.toString(),
        'data-connection-id': item.connectionInfo.id,
        'data-connection-name': item.name,
        'data-is-connected': (item.connectionStatus === 'connected').toString(),
      };
    }
    if (item.type === 'database') {
      return {
        'data-is-active': isActive.toString(),
        'data-connection-id': item.connectionId,
        'data-database-name': item.dbName,
      };
    }
    return {
      'data-is-active': isActive.toString(),
      'data-connection-id': item.connectionId,
      'data-namespace': item.namespace,
    };
  }, [item, isActive]);

  const connectionStaticActions = useMemo(() => {
    if (
      item.type !== 'connection' ||
      item.connectionStatus !== ConnectionStatus.Connected
    ) {
      return [];
    }

    const actions: ItemAction<Actions>[] = [];
    if (!item.isGenuineMongoDB) {
      actions.push({
        action: 'open-non-genuine-mongodb-modal',
        label: 'Non-Genuine MongoDB',
        tooltip: 'Non-Genuine MongoDB detected',
        icon: 'Warning',
        className: cx(nonGenuineBtnStyles, {
          [nonGenuineBtnStylesDarkMode]: isDarkMode,
        }),
      });
    }

    if (item.csfleMode && item.csfleMode !== 'unavailable') {
      actions.push({
        action: 'open-csfle-modal',
        label: 'In-Use Encryption',
        tooltip: 'Configure In-Use Encryption',
        icon: item.csfleMode === 'enabled' ? 'Lock' : 'Unlock',
        className: cx(csfleBtnStyles, {
          [csfleBtnStylesDarkMode]: isDarkMode,
        }),
      });
    }

    return actions;
  }, [item, isDarkMode]);

  const toggleExpand = useCallback(() => {
    if (item.type !== 'placeholder') {
      onItemExpand(item, !item.isExpanded);
    }
  }, [onItemExpand, item]);

  return (
    <StyledNavigationItem item={item}>
      {item.type === 'placeholder' ? (
        <PlaceholderItem level={item.level} />
      ) : (
        <NavigationBaseItem
          ref={contextMenuTriggerRef}
          item={item}
          isActive={isActive}
          isFocused={isFocused}
          isExpanded={!!item.isExpanded}
          hasDefaultAction={
            item.type !== 'connection' || item.connectionStatus === 'connected'
          }
          icon={<NavigationItemIcon item={item} />}
          labelBadge={
            productionConnectionId && protection !== 'off' ? (
              <Badge
                className={productionBadgeStyles}
                variant={BadgeVariant.Red}
                data-testid="sidebar-production-badge"
                data-protection-state={
                  protection === 'locked' ? 'locked' : 'unlocked'
                }
                title={
                  protection === 'locked'
                    ? 'Production writes locked'
                    : `Production writes unlocked until ${new Date(protection).toLocaleTimeString()}`
                }
              >
                Production
              </Badge>
            ) : undefined
          }
          name={item.name}
          style={style}
          dataAttributes={itemDataProps}
          isExpandVisible={item.isExpandable}
          isExpandDisabled={
            item.type === 'connection' && item.connectionStatus !== 'connected'
          }
          toggleExpand={toggleExpand}
          actionProps={actionProps}
        >
          {!!connectionStaticActions.length && (
            <ItemActionControls<Actions>
              iconSize="xsmall"
              actions={connectionStaticActions}
              onAction={onAction}
              // these are static buttons that we want visible always on the
              // sidebar, not as menu item but as action group
              collapseAfter={connectionStaticActions.length}
            />
          )}
        </NavigationBaseItem>
      )}
    </StyledNavigationItem>
  );
}
