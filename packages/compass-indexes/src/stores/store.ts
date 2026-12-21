import type { Store } from 'redux';
import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import { isSearchIndexesSupportedChanged } from '../modules/is-search-indexes-supported';
import type { IndexesThunkAction } from '../modules';
import { applyMiddleware, createStore } from 'redux';
import thunk from 'redux-thunk';
import type { DataService } from '@mongodb-js/mongodb-data-service';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type {
  Collection,
  MongoDBInstance,
} from '@mongodb-js/compass-app-stores/provider';
import type { Logger } from '@mongodb-js/compass-logging';
import type { TrackFunction } from '@mongodb-js/compass-telemetry';
import type { ConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import type { AtlasService } from '@mongodb-js/atlas-service/provider';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import type { WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import type { IndexesThunkDispatch, RootState } from '../modules';
import reducer from '../modules';
import { writeStateChanged } from '../modules/is-writable';
import { getDescription } from '../modules/description';
import { COLL_INITIAL_STATE, VIEW_INITIAL_STATE } from '../modules/index-view';

import { createIndexOpened } from '../modules/create-index';
import {
  fetchRegularIndexes,
  stopPollingRegularIndexes,
} from '../modules/regular-indexes';
import {
  createSearchIndexOpened,
  fetchSearchIndexes,
  stopPollingSearchIndexes,
} from '../modules/search-indexes';
import {
  collectionStatsFetched,
  extractCollectionStats,
} from '../modules/collection-stats';
import { RollingIndexesService } from '../modules/rolling-indexes-service';
import {
  openCreateSearchIndexDrawerView,
  openEditSearchIndexDrawerView,
  openIndexesListDrawerView,
} from '../modules/indexes-drawer';
import type { SearchIndexType } from '../modules/indexes-drawer';

export type IndexesDataServiceProps =
  | 'indexes'
  | 'isConnected'
  | 'updateCollection'
  | 'createIndex'
  | 'dropIndex'
  | 'getSearchIndexes'
  | 'createSearchIndex'
  | 'updateSearchIndex'
  | 'dropSearchIndex'
  | 'sample'
  // Required for collection model (fetching stats)
  | 'collectionStats'
  | 'collectionInfo'
  | 'listCollections'
  | 'isListSearchIndexesSupported';
export type IndexesDataService = Pick<DataService, IndexesDataServiceProps>;

export type IndexesPluginServices = {
  dataService: IndexesDataService;
  connectionInfoRef: ConnectionInfoRef;
  instance: MongoDBInstance;
  localAppRegistry: Pick<AppRegistry, 'on' | 'emit' | 'removeListener'>;
  globalAppRegistry: Pick<AppRegistry, 'on' | 'emit' | 'removeListener'>;
  logger: Logger;
  collection: Collection;
  track: TrackFunction;
  atlasService: AtlasService;
  preferences: PreferencesAccess;
  workspaces: WorkspacesService;
};

export type IndexesPluginOptions = {
  namespace: string;
  serverVersion: string;
  isReadonly: boolean;
  isSearchIndexesSupported: boolean;
};

export type IndexesStore = Store<RootState> & {
  dispatch: IndexesThunkDispatch;
};

export const loadIndexes: IndexesThunkAction<Promise<void>, never> = (
  _dispatch,
  _getState,
  services
) => services.loadIndexes();

export function useLoadIndexes() {
  const dispatch = useDispatch<IndexesThunkDispatch>();
  useEffect(() => {
    void dispatch(loadIndexes);
  }, [dispatch]);
}

export function activateIndexesPlugin(
  options: IndexesPluginOptions,
  {
    connectionInfoRef,
    instance,
    localAppRegistry,
    globalAppRegistry,
    logger,
    track,
    dataService,
    collection: collectionModel,
    atlasService,
    preferences,
    workspaces,
  }: IndexesPluginServices,
  { on, cleanup, addCleanup }: ActivateHelpers
) {
  const pollingIntervalRef = {
    regularIndexes: null,
    searchIndexes: null,
  };

  let initialLoad: Promise<void> | undefined;
  async function fetchIndexes() {
    const { isSearchIndexesSupported, isReadonlyView } = store.getState();
    await Promise.all([
      store.dispatch(fetchRegularIndexes()),
      (isSearchIndexesSupported || isReadonlyView) &&
        store.dispatch(fetchSearchIndexes()),
    ]);
  }
  function ensureLoaded() {
    return (initialLoad ??= fetchIndexes());
  }

  const store: IndexesStore = createStore(
    reducer,
    {
      isWritable: instance.isWritable,
      description: instance.description,
      namespace: options.namespace,
      serverVersion: options.serverVersion,
      isReadonlyView: options.isReadonly,
      isSearchIndexesSupported:
        options.isSearchIndexesSupported ||
        (!collectionModel.isView && !!instance.isSearchIndexesSupported),
      indexView: options.isReadonly ? VIEW_INITIAL_STATE : COLL_INITIAL_STATE,
      collectionStats: extractCollectionStats(collectionModel),
    },
    applyMiddleware(
      thunk.withExtraArgument({
        loadIndexes: ensureLoaded,
        localAppRegistry,
        globalAppRegistry,
        logger,
        track,
        connectionInfoRef,
        dataService,
        collection: collectionModel,
        rollingIndexesService: new RollingIndexesService(
          atlasService,
          connectionInfoRef
        ),
        pollingIntervalRef,
        preferences,
      })
    )
  );

  on(
    localAppRegistry,
    'open-create-index-modal',
    (openCreateModalRequest?: { query: Document }) => {
      void store.dispatch(createIndexOpened(openCreateModalRequest?.query));
    }
  );

  on(localAppRegistry, 'open-create-search-index-modal', () => {
    store.dispatch(createSearchIndexOpened());
  });

  on(
    localAppRegistry,
    'open-indexes-list-drawer-view',
    (indexName?: string) => {
      void ensureLoaded().then(() =>
        store.dispatch(openIndexesListDrawerView(indexName))
      );
    }
  );

  on(
    localAppRegistry,
    'open-edit-search-index-drawer-view',
    (indexName: string) => {
      void ensureLoaded().then(() =>
        store.dispatch(openEditSearchIndexDrawerView(indexName))
      );
    }
  );

  on(
    localAppRegistry,
    'open-create-search-index-drawer-view',
    (indexType: SearchIndexType) => {
      void store.dispatch(openCreateSearchIndexDrawerView(indexType));
    }
  );

  on(globalAppRegistry, 'refresh-data', () => {
    if (initialLoad) void fetchIndexes();
  });

  on(instance, 'change:isSearchIndexesSupported', () => {
    if (collectionModel.isView) return;
    const supported = !!instance.isSearchIndexesSupported;
    store.dispatch(isSearchIndexesSupportedChanged(supported));
    if (initialLoad && supported && !options.isReadonly) {
      void store.dispatch(fetchSearchIndexes());
    }
  });

  // these can change later
  on(instance, 'change:isWritable', () => {
    store.dispatch(writeStateChanged(instance.isWritable));
  });
  on(instance, 'change:description', () => {
    store.dispatch(getDescription(instance.description));
  });

  on(collectionModel, 'change:status', (model: Collection, status: string) => {
    if (status === 'ready') {
      store.dispatch(collectionStatsFetched(model));
    }
  });

  addCleanup(() => {
    store.dispatch(stopPollingRegularIndexes());
    store.dispatch(stopPollingSearchIndexes());
  });

  const onCloseOrReplace = () => {
    return !store.getState().indexesDrawer.isDirty;
  };

  addCleanup(workspaces.onTabReplace?.(onCloseOrReplace));

  addCleanup(workspaces.onTabClose?.(onCloseOrReplace));

  return { store, deactivate: () => cleanup() };
}
