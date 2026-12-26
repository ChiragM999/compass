import type { Reducer, AnyAction, Action } from 'redux';
import type { ThunkAction } from 'redux-thunk';
import { ObjectId } from 'bson';
import AppRegistry from '@mongodb-js/compass-app-registry';
import toNS from '@mongodb-js/mongodb-ns';
import type {
  WorkspaceTab,
  WorkspaceTabProps,
  CollectionSubtab,
  CollectionTabInfo,
  DatabaseTabInfo,
  Workspace,
} from '@mongodb-js/workspace-info';
import { isEqual } from 'lodash';
import { type ConnectionInfo } from '@mongodb-js/compass-connections/provider';
import {
  openToast,
  showConfirmation,
  type WorkspaceTabSplitAction,
} from '@mongodb-js/compass-components';
import { cleanupTabState } from '../components/workspace-tab-state-provider';
import {
  cleanupTabDestroyHandler,
  canCloseTab,
  canReplaceTab,
} from '../components/workspace-close-handler';
import type { WorkspacesServices } from '..';

const LocalAppRegistryMap = new Map<string, AppRegistry>();

type WorkspacesThunkAction<R, A extends AnyAction = AnyAction> = ThunkAction<
  R,
  WorkspacesState,
  WorkspacesServices,
  A
>;

export const getLocalAppRegistryForTab = (tabId: string) => {
  let appRegistry = LocalAppRegistryMap.get(tabId);
  if (appRegistry) {
    return appRegistry;
  }
  appRegistry = new AppRegistry();
  LocalAppRegistryMap.set(tabId, appRegistry);
  return appRegistry;
};

const cleanupLocalAppRegistryForTab = (tabId: string): boolean => {
  const appRegistry = LocalAppRegistryMap.get(tabId);
  appRegistry?.deactivate();
  return LocalAppRegistryMap.delete(tabId);
};

export const cleanupLocalAppRegistries = () => {
  for (const appRegistry of LocalAppRegistryMap.values()) {
    appRegistry.deactivate();
  }
  LocalAppRegistryMap.clear();
};

export const WorkspacesActions = {
  OpenWorkspace: 'compass-workspaces/OpenWorkspace',
  OpenFallbackWorkspace: 'compass-workspace/OpenFallbackWorkspace',
  SelectTab: 'compass-workspaces/SelectTab',
  SelectPreviousTab: 'compass-workspaces/SelectPreviousTab',
  SelectNextTab: 'compass-workspaces/SelectNextTab',
  MoveTab: 'compass-workspaces/MoveTab',
  OpenTabFromCurrentActive: 'compass-workspaces/OpenTabFromCurrentActive',
  RestoreWorkspaces: 'compass-workspaces/RestoreWorkspaces',
  DuplicateTab: 'compass-workspaces/DuplicateTab',
  ReopenTab: 'compass-workspaces/ReopenTab',
  CloseTabs: 'compass-workspaces/CloseTabs',
  CollectionRenamed: 'compass-workspaces/CollectionRenamed',
  CollectionRemoved: 'compass-workspaces/CollectionRemoved',
  DatabaseRemoved: 'compass-workspaces/DatabaseRemoved',
  ConnectionDisconnected: 'compass-workspaces/ConnectionDisconnected',
  ConnectionTargetChanged: 'compass-workspaces/ConnectionTargetChanged',
  FetchCollectionTabInfo: 'compass-workspaces/FetchCollectionTabInfo',
  FetchDatabaseTabInfo: 'compass-workspaces/FetchDatabaseTabInfo',
  CollectionSubtabSelected: 'compass-workspaces/CollectionSubtabSelected',
  OpenEmptySplit: 'compass-workspaces/OpenEmptySplit',
  SplitTab: 'compass-workspaces/SplitTab',
  EndSplit: 'compass-workspaces/EndSplit',
  SwapSides: 'compass-workspaces/SwapSides',
  SetSplitRatio: 'compass-workspaces/SetSplitRatio',
} as const;

function isAction<A extends AnyAction>(
  action: AnyAction,
  type: A['type']
): action is A {
  return action.type === type;
}

export type SplitSide = 'left' | 'right';

export type Group = 0 | 1;
type GroupTab = WorkspaceTab & { group: Group };
type Selection = [string | null, string | null];
export type WorkspacesSplit = { ratio: number; emptyGroup?: Group };

export function visibleSplit(state: WorkspacesState) {
  const { split, activeGroup, activeTabIdByGroup } = state;
  const otherTabId = activeTabIdByGroup[activeGroup === 0 ? 1 : 0];
  const activeSide: SplitSide = activeGroup === 0 ? 'left' : 'right';
  return split ? { ...split, activeSide, otherTabId } : null;
}

export type WorkspacesState = {
  /**
   * All currently open tabs
   */
  tabs: GroupTab[];
  /**
   * Currrent active tab id
   */
  activeTabId: string | null;
  activeGroup: Group;
  activeTabIdByGroup: Selection;
  /**
   * The tab that was active before the current one. Might be closed by now
   */
  previousActiveTabId: string | null;
  /**
   * Set while two tabs are visible side by side
   */
  split: WorkspacesSplit | null;
  /**
   * Extra info for the collection tab namespace (required for breadcrumb and
   * icon)
   */
  collectionInfo: Record<string, CollectionTabInfo>;
  /**
   * Extra info for the collections tab namespace (where we show collections
   * of a database)
   */
  databaseInfo: Record<string, DatabaseTabInfo>;
  /**
   * Tabs the user closed, newest last
   */
  closedTabs: ClosedTab[];
};

type ClosedTab = { tab: WorkspaceTab; index: number };

const MAX_CLOSED_TABS = 10;

const getTabId = () => {
  return new ObjectId().toString();
};

const filterTabs = ({
  tabs,
  isToBeClosed,
}: {
  tabs: GroupTab[];
  isToBeClosed: (tab: WorkspaceTab, index: number) => boolean;
}): {
  newTabs: GroupTab[];
  removedIndexes: number[];
} => {
  const newTabs: GroupTab[] = [];
  const removedIndexes: number[] = [];
  tabs.forEach((tab, index) => {
    if (isToBeClosed(tab, index)) {
      removedIndexes.push(index);
    } else {
      newTabs.push(tab);
    }
  });
  return { newTabs, removedIndexes };
};

const getNewActiveTabId = ({
  state,
  newTabs,
  removedIndexes,
}: {
  state: WorkspacesState;
  newTabs: GroupTab[];
  removedIndexes: number[];
}) => {
  // We follow standard browser behavior with tabs on how we handle
  // which tab gets activated if we close the active tab. We
  // activate the next tab that isn't being closed. If there is no next tab, we activate the last one.
  let newActiveTabId = state.activeTabId;
  let activeTabIndex = getActiveTabIndex(state);
  while (removedIndexes.includes(activeTabIndex)) {
    activeTabIndex++;
  }
  if (!newTabs.length) {
    // no tabs left open
    newActiveTabId = null;
  } else if (activeTabIndex >= state.tabs.length) {
    // the active tab and everything after it was closed
    newActiveTabId = newTabs[newTabs.length - 1]?.id;
  } else {
    newActiveTabId = state.tabs[activeTabIndex]?.id;
  }
  return newActiveTabId;
};

const hasTab = (tabs: WorkspaceTab[], tabId: string | null) => {
  return tabs.some((tab) => tab.id === tabId);
};

/**
 * only exported for tests
 */
export const _bulkTabsClose = ({
  state,
  isToBeClosed,
}: {
  state: WorkspacesState;
  isToBeClosed: (tab: WorkspaceTab, index: number) => boolean;
}) => {
  const { newTabs, removedIndexes } = filterTabs({
    tabs: state.tabs,
    isToBeClosed,
  });

  if (newTabs.length === state.tabs.length) {
    return state;
  }

  if (state.split) {
    // A focused empty group keeps focus, so the next open still lands in it.
    if (
      state.split.emptyGroup === state.activeGroup &&
      state.activeTabId === null
    ) {
      return { ...state, tabs: newTabs, activeTabId: null };
    }
    const remaining = newTabs.filter((tab) => tab.group === state.activeGroup);
    const old = state.tabs.filter((tab) => tab.group === state.activeGroup);
    const index = old.findIndex((tab) => tab.id === state.activeTabId);
    const survivor = state.activeTabIdByGroup[state.activeGroup === 0 ? 1 : 0];
    const next =
      remaining.find((tab) => tab.id === state.activeTabId) ??
      remaining[index] ??
      remaining.at(-1) ??
      newTabs.find((tab) => tab.id === survivor) ??
      newTabs[0];
    return { ...state, tabs: newTabs, activeTabId: next?.id ?? null };
  }

  const newActiveTabId = getNewActiveTabId({
    state,
    removedIndexes,
    newTabs,
  });

  return {
    ...state,
    activeTabId: newActiveTabId,
    tabs: newTabs,
  };
};

export const getInitialTabState = (
  workspace: OpenWorkspaceOptions,
  group: Group = 0
): GroupTab => {
  const tabId = getTabId();
  if (workspace.type === 'Collection') {
    const { initialSubtab, ...rest } = workspace;

    const isAggregationsSubtab = Boolean(
      rest.initialAggregation ||
      rest.initialPipeline ||
      rest.initialPipelineText ||
      rest.editViewName
    );

    const subTab =
      initialSubtab ?? (isAggregationsSubtab ? 'Aggregations' : 'Documents');

    return {
      id: tabId,
      subTab,
      ...rest,
      group,
    };
  }
  return { id: tabId, ...workspace, group };
};

const getInitialState = (): WorkspacesState => {
  return {
    tabs: [],
    activeGroup: 0,
    activeTabIdByGroup: [null, null],
    activeTabId: null,
    previousActiveTabId: null,
    split: null,
    collectionInfo: {},
    databaseInfo: {},
    closedTabs: [] as ClosedTab[],
  };
};

/**
 * Compares two workspaces, ignoring their ids and subtabs (in case of
 * Collection workspace)
 */
const isWorkspaceEqual = (
  t1: WorkspaceTabProps & Partial<{ id: string; subTab: string; group: Group }>,
  t2: WorkspaceTabProps & Partial<{ id: string; subTab: string; group: Group }>
) => {
  const { id: _id1, subTab: _st1, group: _g1, ...ws1 } = t1;
  const { id: _id2, subTab: _st2, group: _g2, ...ws2 } = t2;
  return isEqual(ws1, ws2);
};

const getRemovedTabsIndexes = (
  oldTabs: WorkspaceTab[],
  newTabs: GroupTab[]
) => {
  const newTabsIds = new Set(
    newTabs.map((tab) => {
      return tab.id;
    })
  );
  return new Set(
    oldTabs
      .map((tab) => {
        return tab.id;
      })
      .filter((id) => {
        return !newTabsIds.has(id);
      })
  );
};

const cleanupRemovedTabs = (oldTabs: WorkspaceTab[], newTabs: GroupTab[]) => {
  for (const tabId of getRemovedTabsIndexes(oldTabs, newTabs)) {
    cleanupLocalAppRegistryForTab(tabId);
    cleanupTabState(tabId);
    cleanupTabDestroyHandler('close', tabId);
    cleanupTabDestroyHandler('replace', tabId);
  }
};

const insertTabAfter = (
  tabs: GroupTab[],
  afterIndex: number,
  newTab: GroupTab
) => {
  const newTabs = [...tabs];
  newTabs.splice(afterIndex + 1, 0, newTab);
  return newTabs;
};

const DEFAULT_SPLIT_RATIO = 0.5;

/**
 * Shows a tab on one side and makes it active. If there is no split yet, the
 * partner tab is shown on the opposite side.
 */
const showTabOnSide = (
  state: WorkspacesState,
  tabId: string,
  side: SplitSide,
  partnerTabId: string
): WorkspacesState => {
  const group = side === 'left' ? 0 : 1;
  const opposite = group === 0 ? 1 : 0;
  const ids: Selection = [...state.activeTabIdByGroup];
  if (!state.split) ids[opposite] = partnerTabId;
  ids[group] = tabId;
  const tabs = state.tabs.map((tab): GroupTab => {
    const target =
      tab.id === tabId ? group : state.split ? tab.group : opposite;
    return tab.group === target ? tab : { ...tab, group: target };
  });
  return {
    ...state,
    tabs,
    activeTabId: tabId,
    activeTabIdByGroup: ids,
    split: state.split ?? { ratio: DEFAULT_SPLIT_RATIO },
  };
};

/**
 * The tab to show beside the active one: the one that was active before, or the
 * next one in the strip
 */
const getSplitPartner = (state: WorkspacesState): WorkspaceTab | undefined => {
  const { tabs, activeTabId, previousActiveTabId } = state;
  const activeTabIndex = getActiveTabIndex(state);
  return (
    tabs.find((tab) => {
      return tab.id === previousActiveTabId && tab.id !== activeTabId;
    }) ??
    tabs[activeTabIndex + 1] ??
    tabs[activeTabIndex - 1]
  );
};

const isPerformancePair = (
  tabs: WorkspaceTab[],
  ...tabIds: (string | null)[]
) => {
  return tabIds.every((id) => {
    return tabs.find((tab) => tab.id === id)?.type === 'Performance';
  });
};

function keepSplitValid(
  prev: WorkspacesState,
  state: WorkspacesState
): WorkspacesState {
  if (prev === state) return state;
  const { activeTabId, tabs, activeTabIdByGroup: ids } = state;
  if (!state.split && !prev.split && ids[0] === activeTabId) return state;
  const activeGroup =
    tabs.find((tab) => tab.id === activeTabId)?.group ?? state.activeGroup;
  const selected = (group: Group) => {
    if (activeGroup === group && activeTabId) return activeTabId;
    const current = tabs.find(
      (tab) => tab.group === group && tab.id === ids[group]
    );
    return current?.id ?? tabs.find((tab) => tab.group === group)?.id ?? null;
  };
  const left = selected(0),
    right = selected(1);
  const empty = state.split?.emptyGroup;
  // Only a deliberately opened blank pane can survive without a selection.
  if (empty !== undefined && (empty === 0 ? !left && right : left && !right)) {
    return { ...state, activeGroup, activeTabIdByGroup: [left, right] };
  }
  if (state.split && left && right && !isPerformancePair(tabs, left, right)) {
    return {
      ...state,
      split: { ratio: state.split.ratio },
      activeGroup,
      activeTabIdByGroup: [left, right],
    };
  }
  const survivor = activeTabId ?? left ?? right;
  const merged =
    state.split || prev.split
      ? [
          ...tabs.filter((tab) => tab.group === 0),
          ...tabs
            .filter((tab) => tab.group === 1)
            .map((tab): GroupTab => ({ ...tab, group: 0 })),
        ]
      : tabs;
  return {
    ...state,
    tabs: merged,
    split: null,
    activeGroup: 0,
    activeTabId: survivor,
    activeTabIdByGroup: [survivor, null],
  };
}

const reducer: Reducer<WorkspacesState, Action> = (
  prevState = getInitialState(),
  action
) => {
  const state = tabsReducer(prevState, action);
  if (state.activeTabId === prevState.activeTabId) {
    return keepSplitValid(prevState, state);
  }
  return keepSplitValid(prevState, {
    ...state,
    previousActiveTabId: prevState.activeTabId,
  });
};

const tabsReducer = (
  state: WorkspacesState,
  action: Action
): WorkspacesState => {
  if (isAction<OpenWorkspaceAction>(action, WorkspacesActions.OpenWorkspace)) {
    const currentActiveTab = getActiveTab(state);
    const newTab = getInitialTabState(action.workspace, state.activeGroup);

    if (action.splitView && currentActiveTab) {
      const side = state.split
        ? state.activeGroup === 0
          ? 'right'
          : 'left'
        : 'right';
      const existingTab = action.newTab
        ? undefined
        : state.tabs.find((tab) => {
            return tab !== currentActiveTab && isWorkspaceEqual(tab, newTab);
          });
      if (existingTab) {
        return showTabOnSide(state, existingTab.id, side, currentActiveTab.id);
      }
      const tabs = insertTabAfter(state.tabs, getActiveTabIndex(state), newTab);
      if (action.newTab && side === 'left') {
        // Following a link always goes from left to right, so the current tab
        // moves over
        const source = showTabOnSide(
          { ...state, tabs },
          currentActiveTab.id,
          'left',
          newTab.id
        );
        return showTabOnSide(source, newTab.id, 'right', currentActiveTab.id);
      }
      return showTabOnSide(
        { ...state, tabs },
        newTab.id,
        side,
        currentActiveTab.id
      );
    }

    let forceNewTab = false;

    // If we are not requesting for the workspace to be opened in the new tab ...
    if (!action.newTab) {
      const existingWorkspace =
        // If there is an active tab, give it priority when looking for a tab to
        // select when opening a tab, it might be that we don't need to update
        // the state at all
        (
          currentActiveTab ? [currentActiveTab, ...state.tabs] : state.tabs
        ).find((tab) => {
          return (
            tab.group === state.activeGroup && isWorkspaceEqual(tab, newTab)
          );
        });

      // ... first check if similar workspace already exists, and if it does,
      // just switch the current active tab
      if (existingWorkspace) {
        return existingWorkspace.id !== state.activeTabId
          ? {
              ...state,
              activeTabId: existingWorkspace.id,
            }
          : state;
      }

      if (currentActiveTab) {
        // if both the new workspace and the existing one are connection scoped,
        // make sure we do not replace tabs between different connections
        if (
          'connectionId' in action.workspace &&
          'connectionId' in currentActiveTab
        ) {
          forceNewTab =
            action.workspace.connectionId !== currentActiveTab.connectionId;
        }

        // ... check if we can replace the current tab based on its
        // replace handlers and force new tab opening if we can't
        if (!forceNewTab) {
          forceNewTab = canReplaceTab(currentActiveTab) === false;
        }
      }
    }

    if (!currentActiveTab || forceNewTab || action.newTab) {
      // Always insert new tab after the active one
      return {
        ...state,
        tabs: insertTabAfter(state.tabs, getActiveTabIndex(state), newTab),
        activeTabId: newTab.id,
      };
    }

    const toReplaceIndex = getActiveTabIndex(state);
    const newTabs = [...state.tabs];
    newTabs.splice(toReplaceIndex, 1, newTab);
    return {
      ...state,
      tabs: newTabs,
      activeTabId: newTab.id,
    };
  }

  if (
    isAction<RestoreWorkspacesAction>(
      action,
      WorkspacesActions.RestoreWorkspaces
    )
  ) {
    return {
      ...state,
      tabs: [
        ...state.tabs,
        ...action.tabs.map((tab) => getInitialTabState(tab)),
      ],
    };
  }

  if (
    isAction<OpenTabFromCurrentActiveAction>(
      action,
      WorkspacesActions.OpenTabFromCurrentActive
    )
  ) {
    const currentActiveTab = getActiveTab(state);
    let newTab: GroupTab;
    if (!currentActiveTab) {
      newTab = getInitialTabState(action.defaultTab, state.activeGroup);
    } else {
      const { id: _id, ...tabProps } = currentActiveTab;
      newTab = getInitialTabState(tabProps, state.activeGroup);
    }
    return {
      ...state,
      tabs: [...state.tabs, newTab],
      activeTabId: newTab.id,
    };
  }

  if (
    isAction<OpenFallbackWorkspaceAction>(
      action,
      WorkspacesActions.OpenFallbackWorkspace
    )
  ) {
    const toReplaceIndex = state.tabs.findIndex((tab) => {
      return tab.id === action.toReplace.id;
    });
    // The tab was closed before the server answered
    if (toReplaceIndex === -1) {
      return state;
    }
    const {
      collection,
      database,
      ns: namespace,
    } = toNS(action.fallbackNamespace ?? '');
    const fallbackWorkspaceOptions = {
      ...(collection
        ? { type: 'Collection' as const, namespace }
        : database
          ? { type: 'Collections' as const, namespace }
          : { type: 'Databases' as const }),
      connectionId: action.toReplace.connectionId,
    };
    const newTab = getInitialTabState(
      fallbackWorkspaceOptions,
      state.tabs[toReplaceIndex].group
    );
    const newTabs = [...state.tabs];
    newTabs.splice(toReplaceIndex, 1, newTab);
    return replaceVisibleTabIds({ ...state, tabs: newTabs }, (tabId) =>
      tabId === action.toReplace.id ? newTab.id : tabId
    );
  }

  if (isAction<DuplicateTabAction>(action, WorkspacesActions.DuplicateTab)) {
    const targetTab = state.tabs[action.atIndex];
    const { id: _id, ...tabProps } = targetTab;
    const newTab = getInitialTabState(tabProps, state.activeGroup);
    const newState = {
      ...state,
      tabs: insertTabAfter(state.tabs, action.atIndex, newTab),
    };
    return action.side
      ? showTabOnSide(newState, newTab.id, action.side, targetTab.id)
      : { ...newState, activeTabId: newTab.id };
  }

  if (isAction<SplitTabAction>(action, WorkspacesActions.SplitTab)) {
    const activeTab = getActiveTab(state);
    if (!activeTab && state.split && hasTab(state.tabs, action.tabId)) {
      return showTabOnSide(state, action.tabId, action.side, action.tabId);
    }
    if (!activeTab || !hasTab(state.tabs, action.tabId)) {
      return state;
    }
    if (state.split || action.tabId !== activeTab.id) {
      return showTabOnSide(state, action.tabId, action.side, activeTab.id);
    }
    const partner = getSplitPartner(state);
    if (partner) {
      return showTabOnSide(state, activeTab.id, action.side, partner.id);
    }
    const { id: _id, ...tabProps } = activeTab;
    const newTab = getInitialTabState(tabProps, state.activeGroup);
    return showTabOnSide(
      { ...state, tabs: [...state.tabs, newTab] },
      activeTab.id,
      action.side,
      newTab.id
    );
  }

  if (
    action.type === WorkspacesActions.OpenEmptySplit &&
    state.tabs.length === 1 &&
    !state.split
  ) {
    return {
      ...state,
      split: { ratio: DEFAULT_SPLIT_RATIO, emptyGroup: 1 },
      activeGroup: 1,
      activeTabId: null,
    };
  }

  if (isAction<EndSplitAction>(action, WorkspacesActions.EndSplit)) {
    return state.split ? { ...state, split: null } : state;
  }

  if (isAction<SwapSidesAction>(action, WorkspacesActions.SwapSides)) {
    const { split } = state;
    return split
      ? {
          ...state,
          activeGroup: state.activeGroup === 0 ? 1 : 0,
          split:
            split.emptyGroup === undefined
              ? split
              : { ...split, emptyGroup: split.emptyGroup === 0 ? 1 : 0 },
          tabs: state.tabs.map((tab): GroupTab => ({
            ...tab,
            group: tab.group === 0 ? 1 : 0,
          })),
          activeTabIdByGroup: [
            state.activeTabIdByGroup[1],
            state.activeTabIdByGroup[0],
          ],
        }
      : state;
  }

  if (isAction<SetSplitRatioAction>(action, WorkspacesActions.SetSplitRatio)) {
    const { split } = state;
    return split && split.ratio !== action.ratio
      ? { ...state, split: { ...split, ratio: action.ratio } }
      : state;
  }

  if (isAction<SelectTabAction>(action, WorkspacesActions.SelectTab)) {
    if (action.atIndex === -1 && state.split?.emptyGroup !== undefined) {
      return {
        ...state,
        activeGroup: state.split.emptyGroup,
        activeTabId: null,
      };
    }
    if (state.tabs[action.atIndex]?.id === state.activeTabId) {
      return state;
    }
    return {
      ...state,
      activeTabId: state.tabs[action.atIndex]?.id ?? null,
    };
  }

  if (isAction<SelectNextTabAction>(action, WorkspacesActions.SelectNextTab)) {
    const newActiveTab = getNeighbourTab(state, 1);
    if (newActiveTab?.id === state.activeTabId) {
      return state;
    }
    return {
      ...state,
      activeTabId: newActiveTab?.id ?? state.activeTabId,
    };
  }

  if (
    isAction<SelectPreviousTabAction>(
      action,
      WorkspacesActions.SelectPreviousTab
    )
  ) {
    const newActiveTab = getNeighbourTab(state, -1);
    if (newActiveTab?.id === state.activeTabId) {
      return state;
    }
    return {
      ...state,
      activeTabId: newActiveTab?.id ?? state.activeTabId,
    };
  }

  if (isAction<MoveTabAction>(action, WorkspacesActions.MoveTab)) {
    if (
      action.fromIndex === action.toIndex ||
      // A tab that was closed while it was dragged
      !state.tabs[action.fromIndex] ||
      !state.tabs[action.toIndex]
    ) {
      return state;
    }
    const newTabs = [...state.tabs];
    newTabs.splice(action.toIndex, 0, newTabs.splice(action.fromIndex, 1)[0]);
    return {
      ...state,
      tabs: newTabs,
    };
  }

  if (isAction<CloseTabsAction>(action, WorkspacesActions.CloseTabs)) {
    const newState = _bulkTabsClose({
      state,
      isToBeClosed: (tab) => {
        return action.tabIds.includes(tab.id);
      },
    });
    const closedTabs = state.tabs.flatMap((tab, index) =>
      action.tabIds.includes(tab.id) && tab.type !== 'Welcome'
        ? [{ tab, index }]
        : []
    );
    return {
      ...newState,
      closedTabs: [...state.closedTabs, ...closedTabs].slice(-MAX_CLOSED_TABS),
      // Add the updated active tab if needed. It can be gone, as closing other
      // tabs may wait for a confirmation
      activeTabId:
        action.activeTabId && hasTab(newState.tabs, action.activeTabId)
          ? action.activeTabId
          : newState.activeTabId,
    };
  }

  if (isAction<ReopenTabAction>(action, WorkspacesActions.ReopenTab)) {
    const { closedTab } = action;
    const newTab = {
      ...closedTab.tab,
      group: state.activeGroup,
      id: getTabId(),
    };
    const newTabs = [...state.tabs];
    newTabs.splice(closedTab.index, 0, newTab);
    return {
      ...state,
      tabs: newTabs,
      activeTabId: newTab.id,
      closedTabs: state.closedTabs.filter((item) => item !== closedTab),
    };
  }

  if (
    isAction<ConnectionTargetChangedAction>(
      action,
      WorkspacesActions.ConnectionTargetChanged
    )
  ) {
    return {
      ...state,
      closedTabs: state.closedTabs.filter(
        ({ tab }) =>
          !('connectionId' in tab) || tab.connectionId !== action.connectionId
      ),
    };
  }

  if (
    isAction<CollectionRemovedAction>(
      action,
      WorkspacesActions.CollectionRemoved
    )
  ) {
    const isToBeClosed = (tab: WorkspaceTab) =>
      tab.type === 'Collection' &&
      tab.connectionId === action.connectionId &&
      tab.namespace === action.namespace;

    return _bulkTabsClose({
      state,
      isToBeClosed,
    });
  }

  if (
    isAction<DatabaseRemovedAction>(action, WorkspacesActions.DatabaseRemoved)
  ) {
    const isToBeClosed = (tab: WorkspaceTab) =>
      'connectionId' in tab &&
      tab.connectionId === action.connectionId &&
      ((tab.type === 'Collections' && tab.namespace === action.namespace) ||
        (tab.type === 'Collection' &&
          toNS(tab.namespace).database === action.namespace));

    return _bulkTabsClose({
      state,
      isToBeClosed,
    });
  }

  if (
    isAction<ConnectionDisconnectedAction>(
      action,
      WorkspacesActions.ConnectionDisconnected
    )
  ) {
    const isToBeClosed = (tab: WorkspaceTab) => {
      return 'connectionId' in tab && tab.connectionId === action.connectionId;
    };

    return _bulkTabsClose({
      state,
      isToBeClosed,
    });
  }

  if (
    isAction<CollectionRenamedAction>(
      action,
      WorkspacesActions.CollectionRenamed
    )
  ) {
    const newTabIds = new Map<string, string>();
    const newTabs = state.tabs.map((tab) => {
      if (
        tab.type === 'Collection' &&
        tab.connectionId === action.connectionId &&
        tab.namespace === action.from
      ) {
        const { id, ...workspace } = tab;
        const newTab = getInitialTabState(
          {
            ...workspace,
            namespace: action.to,
          },
          tab.group
        );
        newTabIds.set(id, newTab.id);
        return newTab;
      }
      return tab;
    });
    if (newTabIds.size === 0) {
      return state;
    }
    return replaceVisibleTabIds(
      { ...state, tabs: newTabs },
      (tabId) => newTabIds.get(tabId) ?? tabId
    );
  }

  if (
    isAction<FetchCollectionInfoAction>(
      action,
      WorkspacesActions.FetchCollectionTabInfo
    )
  ) {
    return {
      ...state,
      collectionInfo: {
        ...state.collectionInfo,
        [action.namespaceId]: action.info,
      },
    };
  }

  if (
    isAction<FetchDatabaseInfoAction>(
      action,
      WorkspacesActions.FetchDatabaseTabInfo
    )
  ) {
    return {
      ...state,
      databaseInfo: {
        ...state.databaseInfo,
        [action.namespaceId]: action.info,
      },
    };
  }

  if (
    isAction<CollectionSubtabSelectedAction>(
      action,
      WorkspacesActions.CollectionSubtabSelected
    )
  ) {
    const tab = state.tabs.find((tab) => tab.id === action.tabId);
    if (!tab || (tab.type === 'Collection' && tab.subTab === action.subTab)) {
      return state;
    }
    return {
      ...state,
      tabs: state.tabs.map((tab) => {
        if (tab.id === action.tabId) {
          return {
            ...tab,
            subTab: action.subTab,
          };
        }
        return tab;
      }),
    };
  }

  return state;
};

export const getActiveTabIndex = (state: WorkspacesState) => {
  const { activeTabId, tabs } = state;
  return tabs.findIndex((tab) => tab.id === activeTabId);
};

export const getActiveTab = (state: WorkspacesState): GroupTab | null => {
  return state.tabs[getActiveTabIndex(state)] ?? null;
};

const getNeighbourTab = (state: WorkspacesState, step: 1 | -1) => {
  const tabs = state.tabs.filter((tab) => tab.group === state.activeGroup);
  const i = tabs.findIndex((tab) => tab.id === state.activeTabId);
  return tabs[(i + step + tabs.length) % tabs.length];
};

/**
 * For tabs that are replaced with a new one in place
 */
const replaceVisibleTabIds = (
  state: WorkspacesState,
  getNewId: (tabId: string) => string
): WorkspacesState => {
  const {
    activeTabId,
    activeTabIdByGroup: [a, b],
  } = state;
  return {
    ...state,
    activeTabId: activeTabId && getNewId(activeTabId),
    activeTabIdByGroup: [a && getNewId(a), b && getNewId(b)],
  };
};

type OpenWorkspaceAction = {
  type: typeof WorkspacesActions.OpenWorkspace;
  workspace: OpenWorkspaceOptions;
  newTab?: boolean;
  splitView?: boolean;
};

type FetchCollectionInfoAction = {
  type: typeof WorkspacesActions.FetchCollectionTabInfo;
  // This uniquely identifies the collection tab for a given connection
  namespaceId: string;
  info: CollectionTabInfo;
};

type FetchDatabaseInfoAction = {
  type: typeof WorkspacesActions.FetchDatabaseTabInfo;
  // This uniquely identifies the database tab for a given connection
  namespaceId: string;
  info: DatabaseTabInfo;
};

export type TabOptions = {
  /**
   * Optional. If set to `true`, always opens workspace in a new tab, otherwise
   * will resolve whether or not current active tab can be replaced based on the
   * replace handlers
   */
  newTab?: boolean;
  /**
   * Optional. If set to `true`, shows the workspace beside the current active
   * tab. Never replaces a tab
   */
  splitView?: boolean;
};

export type OpenWorkspaceOptions =
  | Pick<Workspace<'Welcome'>, 'type'>
  | Pick<Workspace<'My Queries'>, 'type'>
  | Pick<Workspace<'Data Modeling'>, 'type'>
  | Pick<
      Workspace<'Shell'>,
      'type' | 'connectionId' | 'initialEvaluate' | 'initialInput'
    >
  | Pick<Workspace<'Databases'>, 'type' | 'connectionId'>
  | Pick<Workspace<'Performance'>, 'type' | 'connectionId'>
  | Pick<Workspace<'Collections'>, 'type' | 'connectionId' | 'namespace'>
  | (Pick<Workspace<'Collection'>, 'type' | 'connectionId' | 'namespace'> &
      Partial<
        Pick<
          Workspace<'Collection'>,
          | 'initialQuery'
          | 'applyInitialQuery'
          | 'initialAggregation'
          | 'initialPipeline'
          | 'initialPipelineText'
          | 'editViewName'
        >
      > & { initialSubtab?: CollectionSubtab });

export const updateCollectionInfo = (
  namespaceId: string,
  info: CollectionTabInfo
): FetchCollectionInfoAction => ({
  type: WorkspacesActions.FetchCollectionTabInfo,
  namespaceId,
  info,
});

const fetchCollectionInfo = (
  workspaceOptions: Extract<OpenWorkspaceOptions, { type: 'Collection' }>
): WorkspacesThunkAction<Promise<void>, FetchCollectionInfoAction> => {
  return async (
    dispatch,
    getState,
    { connections, instancesManager, logger }
  ) => {
    const namespaceId = `${workspaceOptions.connectionId}.${workspaceOptions.namespace}`;
    if (getState().collectionInfo[namespaceId]) {
      return;
    }

    const { database, collection } = toNS(workspaceOptions.namespace);

    try {
      const dataService = connections.getDataServiceForConnection(
        workspaceOptions.connectionId
      );

      const instance = instancesManager.getMongoDBInstanceForConnection(
        workspaceOptions.connectionId
      );

      const coll = await instance.getNamespace({
        dataService,
        database,
        collection,
      });

      if (coll) {
        await coll.fetch({ dataService });
        const info = {
          isTimeSeries: coll.isTimeSeries,
          isReadonly: coll.readonly ?? coll.isView,
          sourceName: coll.sourceName,
          inferredFromPrivileges: coll.inferred_from_privileges,
        };
        dispatch(updateCollectionInfo(namespaceId, info));
      }
    } catch (err) {
      logger.debug(
        'Collection Metadata',
        logger.mongoLogId(1_001_000_306),
        'Error fetching collection metadata for tab',
        { namespace: workspaceOptions.namespace },
        err
      );
    }
  };
};

export const updateDatabaseInfo = (
  namespaceId: string,
  info: DatabaseTabInfo
): FetchDatabaseInfoAction => ({
  type: WorkspacesActions.FetchDatabaseTabInfo,
  namespaceId,
  info,
});

const fetchDatabaseInfo = (
  workspaceOptions: Extract<OpenWorkspaceOptions, { type: 'Collections' }>
): WorkspacesThunkAction<Promise<void>, FetchDatabaseInfoAction> => {
  return async (
    dispatch,
    getState,
    { connections, instancesManager, logger }
  ) => {
    const { databaseInfo } = getState();
    const namespaceId = `${workspaceOptions.connectionId}.${workspaceOptions.namespace}`;
    if (databaseInfo[namespaceId]) {
      return;
    }

    try {
      const dataService = connections.getDataServiceForConnection(
        workspaceOptions.connectionId
      );

      const instance = instancesManager.getMongoDBInstanceForConnection(
        workspaceOptions.connectionId
      );

      const db = instance.databases.get(workspaceOptions.namespace);
      if (db) {
        await db.fetch({ dataService });
        const info = {
          inferredFromPrivileges: db.inferred_from_privileges,
        };
        dispatch(updateDatabaseInfo(namespaceId, info));
      }
    } catch (err) {
      logger.debug(
        'Database Metadata',
        logger.mongoLogId(1_001_000_339),
        'Error fetching database metadata for tab',
        { namespace: workspaceOptions.namespace },
        err
      );
    }
  };
};

export const openWorkspace = (
  workspaceOptions: OpenWorkspaceOptions,
  tabOptions?: TabOptions
): WorkspacesThunkAction<void, OpenWorkspaceAction> => {
  return (dispatch, getState) => {
    const oldTabs = getState().tabs;

    if (workspaceOptions.type === 'Collection') {
      // Fetching extra metadata for collection should not block tab opening
      void dispatch(fetchCollectionInfo(workspaceOptions));
    }

    if (workspaceOptions.type === 'Collections') {
      // Fetching extra metadata for database should not block tab opening
      void dispatch(fetchDatabaseInfo(workspaceOptions));
    }

    dispatch({
      type: WorkspacesActions.OpenWorkspace,
      workspace: workspaceOptions,
      newTab: tabOptions?.newTab ?? false,
      splitView: tabOptions?.splitView ?? false,
    });

    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

type SelectTabAction = {
  type: typeof WorkspacesActions.SelectTab;
  atIndex: number;
};

export const selectTab = (atIndex: number): SelectTabAction => {
  return { type: WorkspacesActions.SelectTab, atIndex };
};

type MoveTabAction = {
  type: typeof WorkspacesActions.MoveTab;
  fromIndex: number;
  toIndex: number;
};

export const moveTab = (fromIndex: number, toIndex: number): MoveTabAction => {
  return { type: WorkspacesActions.MoveTab, fromIndex, toIndex };
};

type SelectPreviousTabAction = {
  type: typeof WorkspacesActions.SelectPreviousTab;
};

export const selectPrevTab = (): SelectPreviousTabAction => {
  return { type: WorkspacesActions.SelectPreviousTab };
};

type SelectNextTabAction = { type: typeof WorkspacesActions.SelectNextTab };

export const selectNextTab = (): SelectNextTabAction => {
  return { type: WorkspacesActions.SelectNextTab };
};

type OpenTabFromCurrentActiveAction = {
  type: typeof WorkspacesActions.OpenTabFromCurrentActive;
  defaultTab: OpenWorkspaceOptions;
};

type RestoreWorkspacesAction = {
  type: typeof WorkspacesActions.RestoreWorkspaces;
  tabs: OpenWorkspaceOptions[];
};

export const openTabFromCurrent = (
  defaultTab?: OpenWorkspaceOptions | null
): OpenTabFromCurrentActiveAction => {
  return {
    type: WorkspacesActions.OpenTabFromCurrentActive,
    defaultTab: defaultTab ?? { type: 'My Queries' },
  };
};

type DuplicateTabAction = {
  type: typeof WorkspacesActions.DuplicateTab;
  atIndex: number;
  side?: SplitSide;
};

export const duplicateTab = (atIndex: number): DuplicateTabAction => {
  return {
    type: WorkspacesActions.DuplicateTab,
    atIndex,
  };
};

type SplitTabAction = {
  type: typeof WorkspacesActions.SplitTab;
  tabId: string;
  side: SplitSide;
};

type EndSplitAction = { type: typeof WorkspacesActions.EndSplit };

type SwapSidesAction = { type: typeof WorkspacesActions.SwapSides };

type SetSplitRatioAction = {
  type: typeof WorkspacesActions.SetSplitRatio;
  ratio: number;
};

const showPerformancePairToast = () => {
  openToast('split-performance-tabs', {
    title: 'Two Performance tabs cannot be shown side by side',
    variant: 'note',
    timeout: 5_000,
  });
};

export const splitTab = (
  atIndex: number,
  side: SplitSide
): WorkspacesThunkAction<void, SplitTabAction> => {
  return (dispatch, getState) => {
    const state = getState();
    const { tabs, activeTabId } = state;
    const split = visibleSplit(state);
    const tab = tabs[atIndex];
    if (!tab) {
      return;
    }
    const partnerId = !split
      ? tab.id === activeTabId
        ? (getSplitPartner(state) ?? tab).id
        : activeTabId
      : side === split.activeSide
        ? split.otherTabId
        : activeTabId;
    if (isPerformancePair(tabs, tab.id, partnerId)) {
      showPerformancePairToast();
      return;
    }
    dispatch({ type: WorkspacesActions.SplitTab, tabId: tab.id, side });
  };
};

export const duplicateTabToSide = (
  atIndex: number,
  side: SplitSide
): WorkspacesThunkAction<void, DuplicateTabAction> => {
  return (dispatch, getState) => {
    const { tabs, activeTabId } = getState();
    const split = visibleSplit(getState());
    const partnerId = !split
      ? tabs[atIndex]?.id
      : side === split.activeSide
        ? split.otherTabId
        : activeTabId;
    if (isPerformancePair(tabs, tabs[atIndex]?.id, partnerId)) {
      showPerformancePairToast();
      return;
    }
    dispatch({ type: WorkspacesActions.DuplicateTab, atIndex, side });
  };
};

export const endSplit = (): EndSplitAction => {
  return { type: WorkspacesActions.EndSplit };
};

export const swapSides = (): SwapSidesAction => {
  return { type: WorkspacesActions.SwapSides };
};

export const setSplitRatio = (ratio: number): SetSplitRatioAction => {
  return { type: WorkspacesActions.SetSplitRatio, ratio };
};

/**
 * Shows the tab that was active before beside the current one, or ends the
 * split
 */
export const toggleSplit = (): WorkspacesThunkAction<void> => {
  return (dispatch, getState) => {
    const state = getState();
    if (state.split) {
      dispatch(endSplit());
      return;
    }
    if (state.tabs.length === 1) {
      dispatch({ type: WorkspacesActions.OpenEmptySplit });
      return;
    }
    dispatch(splitTab(getActiveTabIndex(state), 'right'));
  };
};

export const runSplitAction = (
  action: WorkspaceTabSplitAction,
  atIndex: number
): WorkspacesThunkAction<void> => {
  return (dispatch) => {
    switch (action) {
      case 'split-left':
        dispatch(splitTab(atIndex, 'left'));
        return;
      case 'split-right':
        dispatch(splitTab(atIndex, 'right'));
        return;
      case 'duplicate-left':
        dispatch(duplicateTabToSide(atIndex, 'left'));
        return;
      case 'duplicate-right':
        dispatch(duplicateTabToSide(atIndex, 'right'));
        return;
      case 'swap-sides':
        dispatch(swapSides());
        return;
      case 'end-split':
        dispatch(endSplit());
        return;
    }
  };
};

/**
 * Makes one side of the split active
 */
export const selectSide = (
  side: SplitSide
): WorkspacesThunkAction<void, SelectTabAction> => {
  return (dispatch, getState) => {
    const { tabs } = getState();
    const split = visibleSplit(getState());
    if (split && split.activeSide !== side) {
      dispatch(selectTab(tabs.findIndex((tab) => tab.id === split.otherTabId)));
    }
  };
};

type ReopenTabAction = {
  type: typeof WorkspacesActions.ReopenTab;
  closedTab: ClosedTab;
};

/**
 * The newest closed tab that can be opened again: tabs of a connection that is
 * not connected anymore have nothing to show
 */
export const getReopenableTab = (): WorkspacesThunkAction<
  ClosedTab | undefined
> => {
  return (_dispatch, getState, { instancesManager }) => {
    const instances = instancesManager.listMongoDBInstances();
    return getState().closedTabs.findLast(({ tab }) => {
      return !('connectionId' in tab) || instances.has(tab.connectionId);
    });
  };
};

export const reopenClosedTab = (): WorkspacesThunkAction<
  void,
  ReopenTabAction
> => {
  return (dispatch) => {
    const closedTab = dispatch(getReopenableTab());
    if (!closedTab) {
      return;
    }
    const { tab } = closedTab;
    if (tab.type === 'Collection') {
      void dispatch(fetchCollectionInfo(tab));
    } else if (tab.type === 'Collections') {
      void dispatch(fetchDatabaseInfo(tab));
    }
    dispatch({ type: WorkspacesActions.ReopenTab, closedTab });
  };
};

async function confirmClosingTab({ type }: WorkspaceTab) {
  return await showConfirmation({
    title: 'Are you sure you want to close the tab?',
    description:
      type === 'Data Modeling'
        ? 'A running analysis will stop and unsaved diagram changes will be lost.'
        : 'Unsaved changes or running commands in this tab will be lost.',
    buttonText: 'Close tab',
    variant: 'danger',
    'data-testid': 'confirm-tab-close',
  });
}

type CloseTabsAction = {
  type: typeof WorkspacesActions.CloseTabs;
  tabIds: string[];
  activeTabId?: string;
};

export const closeTab = (
  atIndex: number
): WorkspacesThunkAction<Promise<void>, CloseTabsAction> => {
  return async (dispatch, getState) => {
    const { tabs } = getState();
    const tab = tabs[atIndex];
    if (canCloseTab(tab) || (await confirmClosingTab(tab))) {
      dispatch({ type: WorkspacesActions.CloseTabs, tabIds: [tab.id] });
      cleanupRemovedTabs(tabs, getState().tabs);
    }
  };
};

export const closeAllOtherTabs = (
  atIndex: number
): WorkspacesThunkAction<Promise<void>, CloseTabsAction | SelectTabAction> => {
  return async (dispatch, getState) => {
    const { tabs } = getState();
    const remainingTab = tabs[atIndex];
    const tabsToClose = [];
    for (const [tabIndex, tab] of tabs.entries()) {
      if (tabIndex === atIndex) {
        continue; // Skip the tab which is not being closed
      }
      if (!canCloseTab(tab)) {
        // Select the closing tab - to show the confirmation dialog in context
        dispatch({ type: WorkspacesActions.SelectTab, atIndex: tabIndex });
        if (!(await confirmClosingTab(tab))) {
          continue; // Skip this tab
        }
      }
      tabsToClose.push(tab);
    }
    dispatch({
      type: WorkspacesActions.CloseTabs,
      tabIds: tabsToClose.map((tab) => tab.id),
      activeTabId: remainingTab.id,
    });
    cleanupRemovedTabs(tabs, getState().tabs);
  };
};

type CollectionRenamedAction = {
  type: typeof WorkspacesActions.CollectionRenamed;
  connectionId: ConnectionInfo['id'];
  from: string;
  to: string;
};

export const collectionRenamed = (
  connectionId: ConnectionInfo['id'],
  from: string,
  to: string
): WorkspacesThunkAction<void, CollectionRenamedAction> => {
  return (dispatch, getState) => {
    const oldTabs = getState().tabs;
    dispatch({
      type: WorkspacesActions.CollectionRenamed,
      connectionId,
      from,
      to,
    });
    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

type CollectionRemovedAction = {
  type: typeof WorkspacesActions.CollectionRemoved;
  connectionId: ConnectionInfo['id'];
  namespace: string;
};

export const collectionRemoved = (
  connectionId: ConnectionInfo['id'],
  namespace: string
): WorkspacesThunkAction<void, CollectionRemovedAction> => {
  return (dispatch, getState) => {
    const oldTabs = getState().tabs;
    dispatch({
      type: WorkspacesActions.CollectionRemoved,
      connectionId,
      namespace,
    });
    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

type DatabaseRemovedAction = {
  type: typeof WorkspacesActions.DatabaseRemoved;
  connectionId: ConnectionInfo['id'];
  namespace: string;
};

export const loadSavedWorkspaces = (): WorkspacesThunkAction<
  Promise<void>,
  RestoreWorkspacesAction
> => {
  return async (dispatch, getState, { connections, userData, preferences }) => {
    if (!preferences.getPreferences().enableRestoreWorkspaces) {
      return;
    }
    const savedState = await userData.readOne('saved-workspaces', {
      ignoreErrors: true,
    });
    if (savedState && savedState.tabs.length > 0) {
      const confirm = await showConfirmation({
        title: 'Reopen closed tabs?',
        description:
          'Your connection and tabs were closed, this action will reopen your previous session',
        buttonText: 'Reopen tabs',
      });

      if (confirm) {
        const workspacesToRestore: OpenWorkspaceOptions[] = [];
        for (const workspace of savedState.tabs) {
          // If the workspace is tied to a connection, check if the connection exists
          // and add it to the list of connections to restore if so.
          if ('connectionId' in workspace) {
            const connectionInfo = connections.getConnectionById(
              workspace.connectionId
            )?.info;

            if (!connectionInfo) {
              continue;
            }

            void connections.connect(connectionInfo);
          }

          workspacesToRestore.push(workspace);
        }

        if (workspacesToRestore.length > 0) {
          dispatch({
            type: WorkspacesActions.RestoreWorkspaces,
            tabs: workspacesToRestore,
          });
        }
      }
    }
  };
};

export const databaseRemoved = (
  connectionId: ConnectionInfo['id'],
  namespace: string
): WorkspacesThunkAction<void, DatabaseRemovedAction> => {
  return (dispatch, getState) => {
    const oldTabs = getState().tabs;
    dispatch({
      type: WorkspacesActions.DatabaseRemoved,
      connectionId,
      namespace,
    });
    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

type ConnectionDisconnectedAction = {
  type: typeof WorkspacesActions.ConnectionDisconnected;
  connectionId: ConnectionInfo['id'];
};

export const connectionDisconnected = (
  connectionId: ConnectionInfo['id']
): WorkspacesThunkAction<void, ConnectionDisconnectedAction> => {
  return (dispatch, getState) => {
    const oldTabs = getState().tabs;
    dispatch({
      type: WorkspacesActions.ConnectionDisconnected,
      connectionId,
    });
    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

type ConnectionTargetChangedAction = {
  type: typeof WorkspacesActions.ConnectionTargetChanged;
  connectionId: ConnectionInfo['id'];
};

/**
 * The closed tabs and their queries belong to the previous server
 */
export const connectionTargetChanged = (
  connectionId: ConnectionInfo['id']
): ConnectionTargetChangedAction => ({
  type: WorkspacesActions.ConnectionTargetChanged,
  connectionId,
});

/**
 * Closes the tabs of a connection that can't lose anything. Returns true if
 * tabs with unsaved work are left.
 */
export const closeTabsWithoutUnsavedWork = (
  connectionId: ConnectionInfo['id']
): WorkspacesThunkAction<boolean, CloseTabsAction> => {
  return (dispatch, getState) => {
    const { tabs } = getState();
    const connectionTabs = tabs.filter(
      (tab) => 'connectionId' in tab && tab.connectionId === connectionId
    );
    const tabsToClose = connectionTabs.filter((tab) => canCloseTab(tab));
    if (tabsToClose.length === connectionTabs.length) {
      return false;
    }
    dispatch({
      type: WorkspacesActions.CloseTabs,
      tabIds: tabsToClose.map((tab) => tab.id),
    });
    cleanupRemovedTabs(tabs, getState().tabs);
    return true;
  };
};

type CollectionSubtabSelectedAction = {
  type: typeof WorkspacesActions.CollectionSubtabSelected;
  tabId: string;
  subTab: CollectionSubtab;
};

export const collectionSubtabSelected = (
  tabId: string,
  subTab: CollectionSubtab
): CollectionSubtabSelectedAction => ({
  type: WorkspacesActions.CollectionSubtabSelected,
  tabId,
  subTab,
});

type OpenFallbackWorkspaceAction = {
  type: typeof WorkspacesActions.OpenFallbackWorkspace;
  toReplace: Extract<WorkspaceTab, { namespace: string }>;
  fallbackNamespace: string | null;
};

export const openFallbackWorkspace = (
  tab: WorkspaceTab,
  fallbackNamespace?: string | null
): WorkspacesThunkAction<void, OpenFallbackWorkspaceAction> => {
  return (dispatch, getState) => {
    if (tab.type !== 'Collection' && tab.type !== 'Collections') {
      throw new Error(
        'Fallback workspace can only be opened for workspaces with a namespace'
      );
    }
    const oldTabs = getState().tabs;
    dispatch({
      type: WorkspacesActions.OpenFallbackWorkspace,
      toReplace: tab,
      fallbackNamespace: fallbackNamespace ?? null,
    });
    cleanupRemovedTabs(oldTabs, getState().tabs);
  };
};

export const confirmDisconnecting = (
  connectionId: string
): WorkspacesThunkAction<boolean | Promise<boolean>> => {
  return (_dispatch, getState) => {
    if (
      getState().tabs.every(
        (tab) =>
          !('connectionId' in tab) ||
          tab.connectionId !== connectionId ||
          canCloseTab(tab)
      )
    ) {
      return true;
    }
    return showConfirmation({
      title: 'Disconnect from this connection?',
      description:
        'Unsaved changes and running commands in its tabs will be lost.',
      buttonText: 'Disconnect',
      variant: 'danger',
    });
  };
};

export const beforeUnloading = (): WorkspacesThunkAction<boolean> => {
  return (_dispatch, getState) => {
    return getState().tabs.every((tab) => {
      return canCloseTab(tab);
    });
  };
};

export default reducer;
