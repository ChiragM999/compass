import { openToast } from '@mongodb-js/compass-components';
import type { useConnectionActions } from '@mongodb-js/compass-connections/provider';
import type { useStore } from '../stores/context';
import {
  closeAllOtherTabs,
  closeTab,
  duplicateTab,
  getActiveTab,
  getLocalAppRegistryForTab,
  getReopenableTab,
  openTabFromCurrent,
  openWorkspace,
  reopenClosedTab,
  splitTab,
  selectTab,
  selectSide,
  swapSides,
  toggleSplit,
} from '../stores/workspaces';
import {
  getCollectionCommands,
  isCollectionWriteBlocked,
} from './collection-commands';

export const TOGGLE_SIDEBAR_EVENT = 'compass:toggle-sidebar';

const isMac = navigator.userAgent.includes('Mac');

export function isModKey(event: KeyboardEvent) {
  return (
    event.metaKey === isMac &&
    event.ctrlKey !== isMac &&
    !event.altKey &&
    !event.getModifierState('AltGraph')
  );
}

export type Command = {
  label: string;
  group: string;
  shortcut?: string;
  run(this: void): void;
};

type Store = ReturnType<typeof useStore>;

export function getDisconnectTarget(
  store: Store,
  focus: Element | null = document.activeElement
) {
  const tab = getActiveTab(store.getState());
  const connectionId =
    focus
      ?.closest('[role="treeitem"]')
      ?.querySelector('[data-connection-id]')
      ?.getAttribute('data-connection-id') ??
    (tab && 'connectionId' in tab ? tab.connectionId : undefined);
  const { instancesManager } = store.dispatch(
    (_dispatch, _getState, services) => services
  );
  return connectionId &&
    instancesManager.listMongoDBInstances().has(connectionId)
    ? connectionId
    : undefined;
}

export function getShellCommand(store: Store) {
  const tab = getActiveTab(store.getState());
  if (!tab || !('connectionId' in tab)) return;
  const { instancesManager, preferences } = store.dispatch(
    (_dispatch, _getState, services) => services
  );
  const { connectionId } = tab;
  if (
    !preferences.getPreferences().enableShell ||
    !instancesManager.listMongoDBInstances().has(connectionId)
  )
    return;
  return () => {
    const { tabs } = store.getState();
    const index = tabs.findIndex(
      (item) => item.type === 'Shell' && item.connectionId === connectionId
    );
    if (index >= 0) {
      store.dispatch(selectTab(index));
    } else {
      store.dispatch(
        openWorkspace({ type: 'Shell', connectionId }, { newTab: true })
      );
    }
  };
}

function getCloseOtherTabsCommand(store: Store) {
  const state = store.getState();
  if (state.tabs.length < 2 || !getActiveTab(state)) return;
  return {
    group: 'Tab',
    label: 'Close other tabs',
    key: 'W',
    run: () => {
      const state = store.getState();
      const index = state.tabs.findIndex(({ id }) => id === state.activeTabId);
      if (index >= 0) void store.dispatch(closeAllOtherTabs(index));
    },
  };
}

export function getLeaderCommands(store: Store) {
  const commands = getCollectionCommands(store);
  const closeOthers = getCloseOtherTabsCommand(store);
  if (closeOthers) commands.push(closeOthers);
  return commands;
}

/** Only what works for the current tab */
export function getCommands(
  store: ReturnType<typeof useStore>,
  connectionActions: ReturnType<typeof useConnectionActions>,
  focus?: Element | null
): Command[] {
  const { globalAppRegistry, preferences, instancesManager } = store.dispatch(
    (_dispatch, _getState, services) => services
  );
  const state = store.getState();
  const { tabs, split, collectionInfo } = state;
  const tab = getActiveTab(state);
  const tabIndex = tabs.findIndex(({ id }) => id === tab?.id);
  const { readOnly, compactDocuments, theme } = preferences.getPreferences();
  const commands: Command[] = [];
  const mod = isMac ? '\u2318' : 'Ctrl+';
  function save(changes: Parameters<typeof preferences.savePreferences>[0]) {
    preferences.savePreferences(changes).catch(() => {
      openToast('failed-to-save-settings', {
        title: 'Failed to save settings',
        variant: 'warning',
      });
    });
  }
  function add(
    group: string,
    label: string,
    run: Command['run'],
    shortcut?: string
  ) {
    commands.push({
      group,
      label,
      run,
      shortcut: shortcut && `${mod}${shortcut}`,
    });
  }

  if (tab?.type === 'Collection') {
    const { connectionId, namespace } = tab;
    const info = collectionInfo[`${connectionId}.${namespace}`];
    commands.push(...getCollectionCommands(store));
    const registry = getLocalAppRegistryForTab(tab.id);
    if (
      !readOnly &&
      info &&
      !info.isReadonly &&
      !isCollectionWriteBlocked(registry)
    ) {
      add('Collection', 'Create index', () => {
        if (!isCollectionWriteBlocked(registry)) {
          registry.emit('open-create-index-modal');
        }
      });
    }
  }

  add(
    'Connection',
    'New connection',
    connectionActions.createNewConnection,
    'Shift+N'
  );
  if (
    tab &&
    'connectionId' in tab &&
    instancesManager.listMongoDBInstances().has(tab.connectionId)
  ) {
    const { connectionId } = tab;
    add('Connection', 'Show databases', () => {
      store.dispatch(openWorkspace({ type: 'Databases', connectionId }));
    });
    add('Connection', 'Show performance', () => {
      store.dispatch(openWorkspace({ type: 'Performance', connectionId }));
    });
  }
  const shell = getShellCommand(store);
  if (shell) add('Connection', 'Open MongoDB shell', shell, '`');
  const disconnectTarget = getDisconnectTarget(store, focus);
  if (disconnectTarget) {
    add(
      'Connection',
      'Disconnect',
      () => {
        void connectionActions.disconnect(disconnectTarget);
      },
      'Shift+D'
    );
  }

  add('Tab', 'New tab', () => store.dispatch(openTabFromCurrent()), 'T');
  if (tab) {
    add('Tab', 'Duplicate tab', () => store.dispatch(duplicateTab(tabIndex)));
    add('Tab', 'Close tab', () => void store.dispatch(closeTab(tabIndex)), 'W');
  }
  if (store.dispatch(getReopenableTab())) {
    add(
      'Tab',
      'Reopen closed tab',
      () => store.dispatch(reopenClosedTab()),
      'Shift+T'
    );
  }
  const closeOthers = getCloseOtherTabsCommand(store);
  if (closeOthers) commands.push({ ...closeOthers, shortcut: `${mod}K W` });
  if (tabs.length) {
    add(
      'View',
      split ? 'End split view' : 'Split view',
      () => store.dispatch(toggleSplit()),
      '\\'
    );
  }
  if (tab) {
    commands.push(
      {
        group: 'Tab',
        label: 'Move tab to group 1',
        shortcut: 'Ctrl+Alt+Left',
        run: () => store.dispatch(splitTab(tabIndex, 'left')),
      },
      {
        group: 'Tab',
        label: 'Move tab to group 2',
        shortcut: 'Ctrl+Alt+Right',
        run: () => store.dispatch(splitTab(tabIndex, 'right')),
      }
    );
  }
  if (split) {
    add('View', 'Focus group 1', () => store.dispatch(selectSide('left')), '1');
    add(
      'View',
      'Focus group 2',
      () => store.dispatch(selectSide('right')),
      '2'
    );
    add('View', 'Swap sides', () => store.dispatch(swapSides()));
  }
  add(
    'View',
    'Show or hide the sidebar',
    () => void window.dispatchEvent(new Event(TOGGLE_SIDEBAR_EVENT)),
    'B'
  );
  add('View', 'Reload data', () => globalAppRegistry.emit('refresh-data'), 'R');
  add('View', `Turn compact layout ${compactDocuments ? 'off' : 'on'}`, () =>
    save({ compactDocuments: !compactDocuments })
  );
  for (const [value, label] of [
    ['LIGHT', 'Use light theme'],
    ['DARK', 'Use dark theme'],
    ['OS_THEME', 'Use the system theme'],
  ] as const) {
    if (value !== theme) {
      add('View', label, () => save({ theme: value }));
    }
  }
  add('Open', 'My Queries', () => {
    store.dispatch(openWorkspace({ type: 'My Queries' }));
  });
  add('Open', 'Data Modeling', () => {
    store.dispatch(openWorkspace({ type: 'Data Modeling' }, { newTab: true }));
  });
  add(
    'Open',
    'Settings',
    () => globalAppRegistry.emit('open-compass-settings'),
    ','
  );
  return commands;
}
