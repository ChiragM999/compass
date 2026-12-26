import React from 'react';
import {
  ConfirmationModalVariant,
  css,
  openToast,
  showConfirmation,
} from '@mongodb-js/compass-components';
import {
  lockProduction,
  prepareProductionRemoval,
  prepareProductionUnlock,
  setProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import type { ProductionAction } from './constants';
import type { NavigationItemActions } from './item-actions';
import type {
  ConnectedConnectionTreeItem,
  NotConnectedConnectionTreeItem,
} from './tree-data';

const connectionNameStyles = css({ overflowWrap: 'anywhere' });

export function productionProtectionActions(
  protection: 'off' | 'locked' | number,
  isConnected: boolean
): NavigationItemActions {
  if (protection === 'off') {
    return [
      {
        action: 'mark-as-production',
        label: 'Mark as Production',
        icon: 'Lock',
      },
    ];
  }
  const actions: NavigationItemActions = [];
  if (typeof protection === 'number') {
    actions.push({
      action: 'lock-production',
      label: 'Lock now',
      icon: 'Lock',
    });
  } else if (isConnected) {
    actions.push({
      action: 'unlock-production',
      label: 'Unlock for 15 minutes',
      icon: 'Unlock',
    });
  }
  actions.push({
    action: 'remove-production-protection',
    label: 'Remove Production protection',
    icon: 'Trash',
    variant: 'destructive',
  });
  return actions;
}

export async function runProductionAction(
  {
    connectionInfo: { id },
    name,
  }: ConnectedConnectionTreeItem | NotConnectedConnectionTreeItem,
  action: ProductionAction
): Promise<void> {
  try {
    switch (action) {
      case 'mark-as-production':
        setProductionProtection(id, true);
        break;
      case 'lock-production':
        lockProduction(id);
        break;
      case 'unlock-production':
      case 'remove-production-protection': {
        const unlocking = action === 'unlock-production';
        const accept = unlocking
          ? prepareProductionUnlock(id)
          : prepareProductionRemoval(id);
        const confirmed = await showConfirmation({
          'data-testid': unlocking
            ? 'production-unlock-confirmation'
            : 'production-remove-confirmation',
          title: unlocking
            ? 'Unlock Production'
            : 'Remove Production protection',
          variant: ConfirmationModalVariant.Danger,
          description: (
            <span className={connectionNameStyles}>
              {unlocking ? (
                <>
                  Allow writes to <strong>{name}</strong> for 15 minutes.
                </>
              ) : (
                <>
                  Remove the Production label and write protection from{' '}
                  <strong>{name}</strong>.
                </>
              )}
            </span>
          ),
          requiredInputText: name,
          buttonText: unlocking ? 'Unlock for 15 minutes' : 'Remove protection',
        });
        if (confirmed) {
          accept();
        }
        break;
      }
    }
  } catch {
    openToast('production-protection-action-failed', {
      title: 'Could not update Production protection',
      description: 'Try again from the connection menu.',
      variant: 'warning',
    });
  }
}
