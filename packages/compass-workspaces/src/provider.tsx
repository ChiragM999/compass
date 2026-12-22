import React, { useContext, useMemo, useSyncExternalStore } from 'react';
import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import type {
  CollectionSubtab,
  WorkspaceTab,
} from '@mongodb-js/workspace-info';
import { useInitialValue } from '@mongodb-js/compass-components';
import { shallowEqual } from 'react-redux';
import { useStore } from './stores/context';
import type { TabOptions, OpenWorkspaceOptions } from './stores/workspaces';
import {
  collectionSubtabSelected,
  getActiveTab,
  openWorkspace as openWorkspaceAction,
} from './stores/workspaces';
import type { WorkspaceDestroyHandler } from './components/workspace-close-handler';
import { useRegisterTabDestroyHandler } from './components/workspace-close-handler';

function useWorkspacesStore() {
  try {
    return useStore();
  } catch {
    throw new Error(
      "Can't find Workspaces store in React context. Make sure you are using workspaces service and hooks inside Workspaces scope"
    );
  }
}

export type WorkspacesService = {
  /** Notify consumers when an injected service replaces its active tab. */
  subscribe?: (callback: () => void) => () => void;
  /**
   * Injected getters may return fresh, shallow-equal copies of the active tab.
   */
  getActiveWorkspace(this: void): WorkspaceTab | null;
  /**
   * Open "My Queries" workspace showing a list of aggregations and queries
   * saved by the user
   */
  openMyQueriesWorkspace(this: void, tabOptions?: TabOptions): void;

  /**
   * Open "Data Modeling" workspace
   */
  openDataModelingWorkspace(this: void, options?: TabOptions): void;

  /**
   * Open "Shell" workspace
   */
  openShellWorkspace(
    this: void,
    connectionId: string,
    options?: TabOptions &
      Pick<
        Extract<OpenWorkspaceOptions, { type: 'Shell' }>,
        'initialInput' | 'initialEvaluate'
      >
  ): void;
  /**
   * Open "Databases" workspace showing list of all databases in the cluster
   */
  openDatabasesWorkspace(
    this: void,
    connectionId: string,
    tabOptions?: TabOptions
  ): void;
  /**
   * Open "Performance" workspace showing charts of various cluster performance
   * metrics
   */
  openPerformanceWorkspace(
    this: void,
    connectionId: string,
    tabOptions?: TabOptions
  ): void;
  /**
   * Open "Collections" workspace showing list of collections for a certain
   * database namespace
   */
  openCollectionsWorkspace(
    this: void,
    connectionId: string,
    namespace: string,
    tabOptions?: TabOptions
  ): void;
  /**
   * Open "Collection" workspace showing various features to interact with a
   * collection for a certain namespace
   */
  openCollectionWorkspace(
    this: void,
    connectionId: string,
    namespace: string,
    options?: TabOptions &
      Omit<
        Extract<OpenWorkspaceOptions, { type: 'Collection' }>,
        'type' | 'namespace' | 'editViewName' | 'connectionId'
      >
  ): void;
  /**
   * Open subTab in "Collection" workspace
   */
  openCollectionWorkspaceSubtab(
    this: void,
    tabId: string,
    subtab: CollectionSubtab
  ): void;
  /**
   * Open "Collection" workspace for a view namespace in a specially handled
   * "Editing view" state
   */
  openEditViewWorkspace(
    this: void,
    connectionId: string,
    viewNamespace: string,
    options: { sourceName: string; sourcePipeline: unknown[] } & TabOptions
  ): void;
  /**
   * A method that registers a tab close handler. Before closing the tab, this
   * handler will be called and can return either `true` to allow the tab to be
   * closed, or `false`, preventing tab to be closed before user confirms the
   * tab closure.
   *
   * Multiple handlers can be registered for one tab, they will be called in
   * order of registration and any one of them returning `false` will prevent
   * the tab from closing.
   *
   * Method might be undefined when using workspace service outside of workspace
   * tab context.
   *
   * @returns A clean-up method that will un-register the handler
   *
   * @example
   * function activatePlugin(
   *   initialProps,
   *   { workspaces },
   *   { addCleanup, cleanup }
   * ) {
   *   const store = createStore();
   *
   *   addCleanup(workspaces.onTabClose?.(() => {
   *     return store.getState().modified === false;
   *   }));
   *
   *   return { store, deactivate: cleanup }
   * }
   */
  onTabClose?: (handler: WorkspaceDestroyHandler) => () => void;
  /**
   *
   * A method that registers a tab replace handler. By default when opening a new
   * workspace, it will be opened in the same tab, destroying the content of the
   * current workspace. In that case, the registered handler can return either
   * `true` to allow the workspace to be destroyed, or `false` to prevent the
   * tab from being destroyed and forcing the new workspace to open in the new
   * tab.
   *
   * Multiple handlers can be registered for one tab, they will be called in
   * order of registration and any one of them returning `false` will prevent
   * the tab from being replaced.
   *
   * Method might be undefined when using workspace service outside of workspace
   * tab context.
   *
   * @returns A clean-up method that will un-register the handler
   *
   * @example
   * function activatePlugin(
   *   initialProps,
   *   { workspaces },
   *   { addCleanup, cleanup }
   * ) {
   *   const store = createStore();
   *
   *   addCleanup(workspaces.onTabReplace?.(() => {
   *     return store.getState().modified === false;
   *   }));
   *
   *   return { store, deactivate: cleanup }
   * }
   */
  onTabReplace?: (handler: WorkspaceDestroyHandler) => () => void;
};

const throwIfNotTestEnv = () => {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error(
      "Can't find Workspaces service in React context. Make sure you are using workspaces service and hooks inside Workspaces scope"
    );
  }
};

const noopWorkspacesService = {
  getActiveWorkspace() {
    throwIfNotTestEnv();
    return null;
  },
  openMyQueriesWorkspace: throwIfNotTestEnv,
  openDataModelingWorkspace: throwIfNotTestEnv,
  openShellWorkspace: throwIfNotTestEnv,
  openDatabasesWorkspace: throwIfNotTestEnv,
  openPerformanceWorkspace: throwIfNotTestEnv,
  openCollectionsWorkspace: throwIfNotTestEnv,
  openCollectionWorkspaceSubtab: throwIfNotTestEnv,
  openCollectionWorkspace: throwIfNotTestEnv,
  openEditViewWorkspace: throwIfNotTestEnv,
};

type WorkspaceSubscriptions = {
  subscribe: (callback: () => void) => () => void;
  getActiveWorkspace: () => WorkspaceTab | null;
  getVisibleTabsKey: () => string | undefined;
};

const WorkspacesServiceContext = React.createContext<WorkspacesService>(
  noopWorkspacesService
);
const WorkspaceSubscriptionsContext =
  React.createContext<WorkspaceSubscriptions | null>(null);

function createWorkspacesService(
  store: ReturnType<typeof useStore>
): WorkspacesService {
  return {
    getActiveWorkspace: () => {
      return getActiveTab(store.getState());
    },
    openMyQueriesWorkspace: (tabOptions) => {
      return void store.dispatch(
        openWorkspaceAction({ type: 'My Queries' }, tabOptions)
      );
    },
    openDataModelingWorkspace: (options = {}) => {
      return void store.dispatch(
        openWorkspaceAction(
          { type: 'Data Modeling' },
          {
            // Data Modeling tab is a special case, we want to open it
            // in a new tab by default to make it easier for users to create / open new
            // diagrams
            newTab: options.newTab ?? true,
          }
        )
      );
    },
    openShellWorkspace(connectionId, options = {}) {
      const { newTab, ...workspaceOptions } = options;
      return void store.dispatch(
        openWorkspaceAction(
          { type: 'Shell', connectionId, ...workspaceOptions },
          { newTab }
        )
      );
    },
    openDatabasesWorkspace: (connectionId, tabOptions) => {
      return void store.dispatch(
        openWorkspaceAction({ type: 'Databases', connectionId }, tabOptions)
      );
    },
    openPerformanceWorkspace: (connectionId, tabOptions) => {
      return void store.dispatch(
        openWorkspaceAction({ type: 'Performance', connectionId }, tabOptions)
      );
    },
    openCollectionsWorkspace: (connectionId, namespace, tabOptions) => {
      return void store.dispatch(
        openWorkspaceAction(
          { type: 'Collections', connectionId, namespace },
          tabOptions
        )
      );
    },
    openCollectionWorkspace: (connectionId, namespace, options) => {
      const { newTab, splitView, ...collectionOptions } = options ?? {};
      return void store.dispatch(
        openWorkspaceAction(
          {
            type: 'Collection',
            connectionId,
            namespace,
            ...collectionOptions,
          },
          { newTab, splitView }
        )
      );
    },
    openCollectionWorkspaceSubtab(tabId, subtab) {
      store.dispatch(collectionSubtabSelected(tabId, subtab));
    },
    openEditViewWorkspace: (connectionId, viewNamespace, options) => {
      const { newTab, sourceName, sourcePipeline } = options ?? {};
      return void store.dispatch(
        openWorkspaceAction(
          {
            type: 'Collection',
            connectionId,
            namespace: sourceName,
            initialPipeline: sourcePipeline,
            editViewName: viewNamespace,
          },
          { newTab }
        )
      );
    },
  };
}

function StoreWorkspacesServiceProvider({
  children,
}: {
  children?: React.ReactNode;
}) {
  const store = useWorkspacesStore();
  const service = useMemo(() => createWorkspacesService(store), [store]);
  const subscriptions = useMemo<WorkspaceSubscriptions>(
    () => ({
      subscribe: store.subscribe,
      getActiveWorkspace: service.getActiveWorkspace,
      getVisibleTabsKey() {
        const { activeTabId, split, activeTabIdByGroup } = store.getState();
        return split
          ? [...activeTabIdByGroup].sort().join()
          : (activeTabId ?? undefined);
      },
    }),
    [store, service]
  );
  return (
    <WorkspaceSubscriptionsContext.Provider value={subscriptions}>
      <WorkspacesServiceContext.Provider value={service}>
        {children}
      </WorkspacesServiceContext.Provider>
    </WorkspaceSubscriptionsContext.Provider>
  );
}

export const WorkspacesServiceProvider: React.FunctionComponent<{
  value?: WorkspacesService;
  children?: React.ReactNode;
}> = ({ value, children }) => {
  if (value) {
    return (
      <WorkspaceSubscriptionsContext.Provider value={null}>
        <WorkspacesServiceContext.Provider value={value}>
          {children}
        </WorkspacesServiceContext.Provider>
      </WorkspaceSubscriptionsContext.Provider>
    );
  }
  return (
    <StoreWorkspacesServiceProvider>{children}</StoreWorkspacesServiceProvider>
  );
};

function useWorkspacesService() {
  const service = useContext(WorkspacesServiceContext);
  if (!service) {
    throw new Error(
      "Can't find Workspaces service in React context. Make sure you are using workspaces service and hooks inside Workspaces scope"
    );
  }
  const handlers = useRegisterTabDestroyHandler();
  return { ...service, ...handlers };
}

export function useOpenWorkspace() {
  const {
    openShellWorkspace,
    openCollectionWorkspace,
    openCollectionsWorkspace,
    openDatabasesWorkspace,
    openMyQueriesWorkspace,
    openDataModelingWorkspace,
    openPerformanceWorkspace,
    openEditViewWorkspace,
  } = useWorkspacesService();

  const openFns = useInitialValue({
    openShellWorkspace,
    openCollectionWorkspace,
    openCollectionsWorkspace,
    openDatabasesWorkspace,
    openMyQueriesWorkspace,
    openDataModelingWorkspace,
    openPerformanceWorkspace,
    openEditViewWorkspace,
  });

  return openFns;
}

function subscribeToNoStore() {
  return () => {};
}

function getEmptyVisibleTabsKey() {
  return undefined;
}

export function useActiveWorkspace() {
  const service = useContext(WorkspacesServiceContext);
  const subscriptions = useContext(WorkspaceSubscriptionsContext);
  const getSnapshot = useMemo(() => {
    if (subscriptions) return subscriptions.getActiveWorkspace;
    let cached: WorkspaceTab | null = null;
    return () => {
      const next = service.getActiveWorkspace();
      if (!shallowEqual(next, cached)) cached = next;
      return cached;
    };
  }, [subscriptions, service]);
  return useSyncExternalStore(
    subscriptions?.subscribe ?? service.subscribe ?? subscribeToNoStore,
    getSnapshot,
    getSnapshot
  );
}

/**
 * Returns a key that changes when other tabs become visible, but not when only
 * the other side of a split becomes active. Undefined if there are no tabs.
 */
export function useVisibleWorkspaceTabsKey(): string | undefined {
  const subscriptions = useContext(WorkspaceSubscriptionsContext);
  const getSnapshot =
    subscriptions?.getVisibleTabsKey ?? getEmptyVisibleTabsKey;
  return useSyncExternalStore(
    subscriptions?.subscribe ?? subscribeToNoStore,
    getSnapshot,
    getSnapshot
  );
}

export const workspacesServiceLocator: () => WorkspacesService =
  createServiceLocator(useWorkspacesService, 'workspacesServiceLocator');

export {
  IsActiveWorkspaceTabContext,
  IsVisibleWorkspaceTabContext,
  useIsActiveWorkspaceTab,
  useIsVisibleWorkspaceTab,
} from './components/active-tab-context';
export {
  getCollectionPinLocation,
  getCollectionPins,
  sameCollection,
  toggleCollectionPin,
} from './stores/collection-navigation';
export { useWorkspacePlugins } from './components/workspaces-provider';
export {
  useWorkspaceTabId,
  useTabState,
} from './components/workspace-tab-state-provider';
export {
  useOnTabClose,
  useOnTabReplace,
} from './components/workspace-close-handler';

export type { DocumentCommands } from './components/collection-commands';
