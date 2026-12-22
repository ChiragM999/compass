import React, { createContext, useContext, useState } from 'react';
import type {
  MapStateToProps,
  ReactReduxContextValue,
  TypedUseSelectorHook,
} from 'react-redux';
import {
  connect as reduxConnect,
  createStoreHook,
  createDispatchHook,
  createSelectorHook,
} from 'react-redux';
import type { Store } from 'redux';
import {
  getConnectionTitle,
  type ConnectionInfo,
} from '@mongodb-js/connection-info';
import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import { isEqual, memoize } from 'lodash';
import type {
  Folder,
  ImportConnectionOptions,
} from '@mongodb-js/connection-storage/provider';
import { useInitialValue } from '@mongodb-js/compass-components';
import {
  addUnexpectedCloseHandler,
  cancelEditConnection,
  connect as connectionsConnect,
  connectInNewWindow,
  saveAndConnect,
  connectionsEventEmitter,
  createFolder,
  createNewConnection,
  deleteFolder,
  disconnect,
  duplicateConnection,
  editConnection,
  getDataServiceForConnection,
  moveConnectionsToFolder,
  moveConnectionsToNewFolder,
  removeAllRecentConnections,
  removeConnection,
  renameFolder,
  setFolderColor,
  saveEditedConnectionInfo,
  showNonGenuineMongoDBWarningModal,
  toggleConnectionFavoritedStatus,
  importConnections,
  refreshConnections,
} from './connections-store-redux';
import type {
  configureStore,
  ConnectionId,
  ConnectionState,
  State,
} from './connections-store-redux';

type ConnectionsStore =
  ReturnType<typeof configureStore> extends Store<infer S, infer A> & {
    dispatch: infer D;
  }
    ? { state: S; actions: A; dispatch: D }
    : never;

export const ConnectionsStoreContext = React.createContext<
  ReactReduxContextValue<ConnectionsStore['state']>
  // @ts-expect-error not possible to correctly pass default value here
>(null);

/**
 * @internal should not be directly exported from this package
 */
export const useStore = createStoreHook(
  ConnectionsStoreContext
) as () => ReturnType<typeof configureStore>;

/**
 * @internal should not be directly exported from this package
 */
export const useDispatch = createDispatchHook(
  ConnectionsStoreContext
) as () => ConnectionsStore['dispatch'];

/**
 * @internal should not be directly exported from this package
 */
export const useSelector: TypedUseSelectorHook<ConnectionsStore['state']> =
  createSelectorHook(ConnectionsStoreContext);

export const connect = ((
  mapState: MapStateToProps<unknown, unknown, unknown>,
  mapDispatch = null,
  mergeProps = null
) => {
  return reduxConnect(mapState, mapDispatch, mergeProps, {
    context: ConnectionsStoreContext,
  });
}) as typeof reduxConnect;

type BeforeDisconnectHandler = (
  connectionId: ConnectionId
) => boolean | Promise<boolean>;
const beforeDisconnectHandlers = new Set<BeforeDisconnectHandler>();

function addBeforeDisconnectHandler(handler: BeforeDisconnectHandler) {
  beforeDisconnectHandlers.add(handler);
  return () => {
    beforeDisconnectHandlers.delete(handler);
  };
}

/** Asks about running work and unsaved changes, if there are any */
async function canDisconnect(connectionId: ConnectionId): Promise<boolean> {
  for (const handler of beforeDisconnectHandlers) {
    const result = handler(connectionId);
    if (typeof result === 'boolean' ? !result : !(await result)) {
      return false;
    }
  }
  return true;
}

function getConnectionsActions(dispatch: ConnectionsStore['dispatch']) {
  return {
    connect: (connectionInfo: ConnectionInfo) => {
      return dispatch(connectionsConnect(connectionInfo));
    },
    connectInNewWindow: (connectionInfo: ConnectionInfo) => {
      return dispatch(connectInNewWindow(connectionInfo));
    },
    saveAndConnect: (connectionInfo: ConnectionInfo) => {
      return dispatch(saveAndConnect(connectionInfo));
    },
    disconnect: async (connectionId: ConnectionId) => {
      const getConnection = () =>
        dispatch(
          (_dispatch, getState) => getState().connections.byId[connectionId]
        );
      const connection = getConnection();
      if (
        (await canDisconnect(connectionId)) &&
        getConnection() === connection
      ) {
        dispatch(disconnect(connectionId));
      }
    },
    createNewConnection: () => {
      return dispatch(createNewConnection());
    },
    editConnection: (connectionId: ConnectionId) => {
      return dispatch(editConnection(connectionId));
    },
    duplicateConnection: (
      connectionId: ConnectionId,
      options?: {
        autoDuplicate: boolean;
      }
    ) => {
      return dispatch(duplicateConnection(connectionId, options));
    },
    saveEditedConnection: (connectionInfo: ConnectionInfo) => {
      return dispatch(saveEditedConnectionInfo(connectionInfo));
    },
    cancelEditConnection: (connectionId: ConnectionId) => {
      dispatch(cancelEditConnection(connectionId));
    },
    toggleFavoritedConnectionStatus: (connectionId: ConnectionId) => {
      return dispatch(toggleConnectionFavoritedStatus(connectionId));
    },
    removeConnection: async (connectionId: ConnectionId) => {
      if (await canDisconnect(connectionId)) {
        await dispatch(removeConnection(connectionId));
      }
    },
    removeAllRecentConnections: () => {
      return dispatch(removeAllRecentConnections());
    },
    showNonGenuineMongoDBWarningModal: (connectionId: ConnectionId) => {
      return dispatch(showNonGenuineMongoDBWarningModal(connectionId));
    },
    importConnections: (options: {
      content: string;
      options?: ImportConnectionOptions;
      signal?: AbortSignal;
    }) => {
      return dispatch(importConnections(options));
    },
    refreshConnections: () => {
      return dispatch(refreshConnections());
    },
    createFolder: (
      name: string,
      source: Parameters<typeof createFolder>[1]
    ) => {
      return dispatch(createFolder(name, source));
    },
    renameFolder: (folderId: string, name: string) => {
      return dispatch(renameFolder(folderId, name));
    },
    setFolderColor: (
      folderId: string,
      color: string | undefined,
      applyToConnections: boolean
    ) => {
      return dispatch(setFolderColor(folderId, color, applyToConnections));
    },
    deleteFolder: (folderId: string) => {
      return dispatch(deleteFolder(folderId));
    },
    moveConnectionsToFolder: (
      connectionIds: ConnectionId[],
      folderId: string | null,
      source: Parameters<typeof moveConnectionsToFolder>[2]
    ) => {
      return dispatch(moveConnectionsToFolder(connectionIds, folderId, source));
    },
    moveConnectionsToNewFolder: (
      connectionIds: ConnectionId[],
      name: string,
      source: Parameters<typeof moveConnectionsToNewFolder>[2]
    ) => {
      return dispatch(moveConnectionsToNewFolder(connectionIds, name, source));
    },
  };
}

const ConnectionActionsContext = createContext<ReturnType<
  typeof getConnectionsActions
> | null>(null);

/**
 * @internal We're using a provider here so that in test environment we can make
 * sure we're using the same object reference in all renders and so can safely
 * spy on the actions if test requires it. Should not be exported from this
 * package
 */
export const ConnectionActionsProvider: React.FunctionComponent<{
  children?: React.ReactNode;
}> = ({ children }) => {
  const dispatch = useDispatch();
  const [actions] = useState(() => {
    return getConnectionsActions(dispatch);
  });
  return (
    <ConnectionActionsContext.Provider value={actions}>
      {children}
    </ConnectionActionsContext.Provider>
  );
};

export function useConnectionActions() {
  const actions = useContext(ConnectionActionsContext);
  if (!actions) {
    throw new Error(
      "Can't find connection actions in context. Are you using useConnectionActions hook in correct environment?"
    );
  }
  return actions;
}

function createConnectionsListRef(store: ReturnType<typeof useStore>) {
  return {
    getConnectionById(connectionId: string) {
      const conn = store.getState().connections.byId[connectionId];
      if (conn) {
        return { ...conn, title: getConnectionTitle(conn.info) };
      }
      return undefined;
    },
    get current(): readonly (ConnectionState & { title: string })[] {
      return Object.values(store.getState().connections.byId).map((conn) => ({
        ...conn,
        title: getConnectionTitle(conn.info),
      }));
    },
  };
}

export function useConnectionsListRef() {
  const store = useStore();
  const [ref] = useState(() => createConnectionsListRef(store));
  return ref;
}

function createConnectionsService(
  actions: ReturnType<typeof useConnectionActions>,
  connectionsListRef: ReturnType<typeof useConnectionsListRef>
) {
  return {
    ...actions,
    get current() {
      return connectionsListRef.current;
    },
    getConnectionById: connectionsListRef.getConnectionById,
    getDataServiceForConnection,
    addBeforeDisconnectHandler,
    addUnexpectedCloseHandler,
    on: connectionsEventEmitter.on,
    off: connectionsEventEmitter.off,
    removeListener: connectionsEventEmitter.removeListener,
  };
}

function useConnections() {
  const actions = useConnectionActions();
  const connectionsListRef = useConnectionsListRef();
  return useInitialValue(() =>
    createConnectionsService(actions, connectionsListRef)
  );
}

export type ConnectionsService = ReturnType<typeof useConnections>;

export const connectionsLocator = createServiceLocator(
  useConnections,
  'connectionsLocator'
);

function isShallowEqual(
  a: Record<string, unknown> | null,
  b: Record<string, unknown> | null
) {
  if (a === null || b === null) {
    return a === b;
  }
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  for (const key of keys) {
    if (a[key] !== b[key]) {
      return false;
    }
  }
  return true;
}

/**
 * Returns (optionally filtered) list of connection ids. If you need to render a
 * list of connections in the app, this hook allows us to subscribe to a list of
 * connection items without subscribing to the actual state of those
 * connections (subscription to those is usually required on a deeper level of
 * the rendering)
 */
export function useConnectionIds(
  filter?: (connection: ConnectionState) => boolean
): ConnectionId[] {
  return useSelector<ConnectionId[]>(
    (state) => {
      return state.connections.ids.filter((id) => {
        return filter?.(state.connections.byId[id]) ?? true;
      });
    },
    (a, b) => {
      return isEqual(a, b);
    }
  );
}

/**
 * Returns (optionally filtered) list of connection state and subscribes to
 * changes of all the connection state
 *
 * @deprecated should be avoided unless your component depends on literally all
 * the state of all the connections in the list at once which is very rarely the
 * case
 */
export function useConnectionsList(
  filter?: (connection: ConnectionState) => boolean
) {
  return useSelector<(ConnectionState & { title: string })[]>(
    (state) => {
      return state.connections.ids
        .filter((id) => {
          return filter?.(state.connections.byId[id]) ?? true;
        })
        .map((id) => {
          const connection = state.connections.byId[id];
          return { ...connection, title: getConnectionTitle(connection.info) };
        });
    },
    (a, b) => {
      if (a.length !== b.length) {
        return false;
      }
      if (a.length === 0) {
        return true;
      }
      return a.every((connA, index) => {
        return isShallowEqual(connA, b[index]);
      });
    }
  );
}

/**
 * Returns single connection state for a certain connection id and subscribes to
 * changes
 */
export function useConnectionForId(
  connectionId: ConnectionId
): (ConnectionState & { title: string }) | null {
  return useSelector(
    (state) => {
      const connection = state.connections.byId[connectionId];
      return connection
        ? { ...connection, title: getConnectionTitle(connection.info) }
        : null;
    },
    (a, b) => {
      return isShallowEqual(a, b);
    }
  );
}

/**
 * Returns only connection info state and a title and subscribes to changes
 */
export function useConnectionInfoForId(
  connectionId?: ConnectionId
): (ConnectionInfo & { title: string }) | null {
  return useSelector(
    (state) => {
      if (!connectionId) {
        return null;
      }
      const connection = state.connections.byId[connectionId];
      return connection
        ? { ...connection.info, title: getConnectionTitle(connection.info) }
        : null;
    },
    (a, b) => {
      return isShallowEqual(a, b);
    }
  );
}

function createConnectionInfoRef(
  store: ReturnType<typeof useStore>,
  connectionId: ConnectionId
) {
  return {
    get current(): (ConnectionInfo & { title: string }) | null {
      const connection = store.getState().connections.byId[connectionId];
      return connection
        ? { ...connection.info, title: getConnectionTitle(connection.info) }
        : null;
    },
  };
}

/**
 * Returns a stable reference for the connection info when you need to access
 * the value without triggering the render
 */
export function useConnectionInfoRefForId(connectionId: ConnectionId) {
  const store = useStore();
  const [ref] = useState(() => createConnectionInfoRef(store, connectionId));
  return ref;
}

export function useConnectionColorForId(connectionId?: ConnectionId) {
  return useSelector((state) =>
    connectionId === undefined
      ? undefined
      : state.connections.byId[connectionId]?.info.favorite?.color
  );
}

export function useConnectionsListLoadingStatus() {
  return useSelector((state) => {
    const status = state.connections.status;
    return {
      status,
      error: state.connections.error?.message ?? null,
      isInitialLoad: status === 'initial' || status === 'loading',
    };
  }, isEqual);
}

/**
 * Returns the folders and the connection-to-folder assignments. Callers that
 * render the sidebar tree need both: a connection is uncategorized when it has
 * no assignment, and an assignment pointing at a missing folder is treated the
 * same way, so resolving membership requires the folder list too.
 */
export function useFolders(): {
  folders: Folder[];
  folderAssignments: Record<ConnectionId, string>;
} {
  return useSelector((state) => {
    return {
      folders: state.folders.ids.map((id) => state.folders.byId[id]),
      folderAssignments: state.folderAssignments,
    };
  }, isEqual);
}

export const selectActiveConnections = memoize(
  (connectionsById: State['connections']['byId']) => {
    return Object.values(connectionsById).filter((connection) => {
      return connection.status === 'connected';
    });
  }
);
