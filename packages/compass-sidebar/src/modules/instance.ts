import type { MongoDBInstance } from '@mongodb-js/mongodb-instance-model';
import { type ConnectionInfo } from '@mongodb-js/connection-info';
import throttle from 'lodash/throttle';
import type { MongoServerError } from 'mongodb';
import {
  type Database,
  type InstanceDatabase,
  changeDatabases,
} from './databases';
import { changeConnectionOptions } from './connection-options';
import { setIsPerformanceTabSupported } from './is-performance-tab-supported';
import type { RootAction, SidebarThunkAction } from '.';

/**
 * Instance action.
 */
export const SETUP_INSTANCE = 'sidebar/instance/SETUP_INSTANCE' as const;
export interface SetupInstanceAction {
  type: typeof SETUP_INSTANCE;
  connectionId: ConnectionInfo['id'];
  instance: SingleInstanceState;
}

/**
 * Instance action.
 */
export const CLOSE_INSTANCE = 'sidebar/instance/CLOSE_INSTANCE' as const;
export interface CloseInstanceAction {
  type: typeof CLOSE_INSTANCE;
  connectionId: ConnectionInfo['id'];
}

/**
 * The initial state of the sidebar instance.
 */
export const INITIAL_STATE: InstanceState = {};
export type InstanceState = Record<ConnectionInfo['id'], SingleInstanceState>;
export type SingleInstanceState = null | Pick<
  MongoDBInstance,
  | 'status'
  | 'refreshingStatus'
  | 'databasesStatus'
  | 'csfleMode'
  | 'build'
  | 'dataLake'
  | 'genuineMongoDB'
  | 'topologyDescription'
  | 'isWritable'
  | 'env'
  | 'isAtlas'
  | 'isLocalAtlas'
>;
export type InstanceAction = SetupInstanceAction | CloseInstanceAction;

/**
 * Reducer function for handle state changes to sidebar instance.
 *
 * @param {String} state - The sidebar instance state.
 * @param {Object} action - The action.
 *
 * @returns {String} The new state.
 */
export default function reducer(
  state: InstanceState = INITIAL_STATE,
  action: RootAction
): InstanceState {
  if (action.type === SETUP_INSTANCE) {
    return {
      ...state,
      [action.connectionId]: action.instance,
    };
  } else if (action.type === CLOSE_INSTANCE && action.connectionId in state) {
    const result = { ...state };
    delete result[action.connectionId];
    return result;
  }
  return state;
}

const instanceCleanups = new WeakMap<() => unknown, Map<string, () => void>>();

export const setupInstance =
  (
    connectionId: ConnectionInfo['id'],
    instance: MongoDBInstance
  ): SidebarThunkAction<void, RootAction> =>
  (dispatch, getState, { connections, logger: { log, mongoLogId } }) => {
    const { instance: instanceList } = getState();

    if (instanceList[connectionId]) {
      // We only need to track the initial set up of the instance here.
      // The reason is that any other change relevant to the instance will
      // be received through instance events.
      return;
    }

    let active = true;
    const cleanupByConnection =
      instanceCleanups.get(getState) ?? new Map<string, () => void>();
    instanceCleanups.set(getState, cleanupByConnection);

    const onInstanceChange = throttle(
      () => {
        if (!active) return;
        dispatch({
          type: SETUP_INSTANCE,
          connectionId,
          instance: {
            status: instance.status,
            refreshingStatus: instance.refreshingStatus,
            databasesStatus: instance.databasesStatus,
            csfleMode: instance.csfleMode,
            build: {
              isEnterprise: instance.build.isEnterprise,
              version: instance.build.version,
            },
            dataLake: {
              isDataLake: instance.dataLake.isDataLake,
              version: instance.dataLake.version,
            },
            genuineMongoDB: {
              serverName: instance.genuineMongoDB.serverName,
              isGenuine: instance.genuineMongoDB.isGenuine,
            },
            topologyDescription: {
              servers: instance.topologyDescription.servers,
              setName: instance.topologyDescription.setName,
              type: instance.topologyDescription.type,
            },
            isWritable: instance.isWritable,
            env: instance.env,
            isAtlas: instance.isAtlas,
            isLocalAtlas: instance.isLocalAtlas,
          },
        });
      },
      300,
      { leading: true, trailing: true }
    );

    function getDatabaseInfo(db: InstanceDatabase) {
      return {
        _id: db._id,
        name: db.name,
        collectionsStatus: db.collectionsStatus,
        collectionsLength: db.collectionsLength,
        inferredFromPrivileges: db.inferred_from_privileges,
      };
    }

    function getCollectionInfo(coll: InstanceDatabase['collections'][number]) {
      return {
        _id: coll._id,
        name: coll.name,
        type: coll.type,
        sourceName: coll.sourceName,
        pipeline: coll.pipeline,
        inferredFromPrivileges: coll.inferred_from_privileges,
      };
    }

    const dirtyCollections = new Set<string>();
    const databaseSnapshots = new WeakMap<InstanceDatabase, Database>();
    let previousDatabases: Database[] | undefined;
    const onDatabasesChange = throttle(
      () => {
        if (!active) return;
        const dbs = instance.databases.map((db) => {
          const previous = databaseSnapshots.get(db);
          const info = getDatabaseInfo(db);
          const collections =
            !previous || dirtyCollections.has(db._id)
              ? db.collections.map(getCollectionInfo)
              : previous.collections;
          if (
            previous &&
            previous.collections === collections &&
            previous._id === info._id &&
            previous.name === info.name &&
            previous.collectionsStatus === info.collectionsStatus &&
            previous.collectionsLength === info.collectionsLength &&
            previous.inferredFromPrivileges === info.inferredFromPrivileges
          ) {
            return previous;
          }
          const snapshot = { ...info, collections };
          databaseSnapshots.set(db, snapshot);
          return snapshot;
        });
        dirtyCollections.clear();

        if (
          previousDatabases?.length === dbs.length &&
          dbs.every((db, i) => db === previousDatabases?.[i])
        ) {
          return;
        }
        previousDatabases = dbs;
        dispatch(changeDatabases(connectionId, dbs));
      },
      300,
      { leading: true, trailing: true }
    );

    instance.on('change:status', onInstanceChange);
    instance.on('change:refreshingStatus', onInstanceChange);
    instance.on('change:databasesStatus', onInstanceChange);
    instance.on('change:csfleMode', onInstanceChange);
    instance.on('change:topologyDescription', onInstanceChange);
    instance.on('change:isWritable', onInstanceChange);
    instance.on('change:env', onInstanceChange);

    instance.on('change:databasesStatus', onDatabasesChange);
    instance.on('add:databases', onDatabasesChange);
    instance.on('remove:databases', onDatabasesChange);
    instance.on('change:databases.name', onDatabasesChange);
    instance.on('change:databases._id', onDatabasesChange);
    instance.on('change:databases.collection_count', onDatabasesChange);
    instance.on('change:databases.inferred_from_privileges', onDatabasesChange);
    instance.on('change:databases.collectionsStatus', onDatabasesChange);

    const onCollectionChange = (
      collection: InstanceDatabase['collections'][number]
    ) => {
      dirtyCollections.add(collection.database);
      onDatabasesChange();
    };
    instance.on('add:collections', onCollectionChange);
    instance.on('remove:collections', onCollectionChange);
    instance.on('change:collections._id', onCollectionChange);
    instance.on('change:collections.type', onCollectionChange);
    instance.on('change:collections.view_on', onCollectionChange);
    instance.on('change:collections.pipeline', onCollectionChange);
    instance.on(
      'change:collections.inferred_from_privileges',
      onCollectionChange
    );

    // Don't make the first list of databases wait for the throttle
    let hasDatabases = false;
    const onFirstDatabases = () => {
      if (hasDatabases || instance.databasesStatus !== 'ready') return;
      hasDatabases = true;
      onInstanceChange.flush();
      onDatabasesChange.flush();
    };
    instance.on('change:databasesStatus', onFirstDatabases);

    const dataService = connections.getDataServiceForConnection(connectionId);

    cleanupByConnection.set(connectionId, () => {
      active = false;
      previousDatabases = undefined;
      dirtyCollections.clear();
      onInstanceChange.cancel();
      onDatabasesChange.cancel();
    });

    const connectionOptions = dataService.getConnectionOptions();
    dispatch(changeConnectionOptions(connectionId, connectionOptions)); // stores ssh tunnel status

    // Let the initial listDatabases request go first. A large top reply can
    // otherwise hold up the database list on the same connection.
    setTimeout(() => {
      if (!active) return;
      const check =
        dataService.checkPerformanceTabSupport?.() ??
        Promise.all([dataService.currentOp(), dataService.top()]);
      void check.then(
        () => {
          if (!active) return;
          dispatch(setIsPerformanceTabSupported(connectionId, true));
        },
        (err) => {
          if (!active) return;
          log.info(
            mongoLogId(1_001_000_278),
            'Sidebar',
            'Performance tab required commands failed',
            { error: (err as Error).message }
          );
          // Only disable performance tab if encountered Atlas error
          const isSupported =
            (err as MongoServerError).codeName === 'AtlasError' ? false : true;
          dispatch(setIsPerformanceTabSupported(connectionId, isSupported));
        }
      );
    }, 0);

    onInstanceChange();
    onDatabasesChange();
  };

export const closeInstance =
  (connectionId: ConnectionInfo['id']): SidebarThunkAction<void, RootAction> =>
  (dispatch, getState) => {
    const cleanupByConnection = instanceCleanups.get(getState);
    cleanupByConnection?.get(connectionId)?.();
    cleanupByConnection?.delete(connectionId);

    dispatch({
      type: CLOSE_INSTANCE,
      connectionId,
    });
  };
