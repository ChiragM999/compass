import type AppRegistry from '@mongodb-js/compass-app-registry';
import {
  createStore as _createStore,
  applyMiddleware,
  combineReducers,
} from 'redux';
import thunk from 'redux-thunk';
import type { AnyAction } from 'redux';
import type { ThunkAction, ThunkDispatch } from 'redux-thunk';
import type {
  ConnectionInfoRef,
  DataService,
} from '@mongodb-js/compass-connections/provider';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type { MongoDBInstance } from '@mongodb-js/mongodb-instance-model';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import type { AtlasAiService } from '@mongodb-js/compass-generative-ai/provider';
import type {
  FavoriteQueryStorageAccess,
  FavoriteQueryStorage,
  RecentQueryStorageAccess,
  RecentQueryStorage,
} from '@mongodb-js/my-queries-storage/provider';
import { createQueryHistory } from '@mongodb-js/my-queries-storage/provider';
import type { FieldStoreService } from '@mongodb-js/compass-field-store';
import type { TrackFunction } from '@mongodb-js/compass-telemetry';
import type { Document } from 'mongodb';
import type Collection from '@mongodb-js/mongodb-collection-model';
import {
  formatQueryValueForEditor,
  getDefaultFormFields,
  mapFormFieldsToQuery,
} from '../utils/query';
import { QUERY_PROPERTIES } from '../constants/query-properties';
import type { BaseQuery } from '../constants/query-properties';
import { formatQuery, getQueryAttributes } from '../utils';
import { QueryBarStoreContext } from './context';
import { aiQueryReducer } from './ai-query-reducer';
import {
  queryBarReducer,
  INITIAL_STATE as INITIAL_QUERY_BAR_STATE,
  QueryBarActions,
  fetchSavedQueries,
  removeRecents,
  setQuery,
} from './query-bar-reducer';

// Partial of DataService that mms shares with Compass.
type FetchCollectionMetadataDataServiceMethods =
  | 'collectionStats'
  | 'collectionInfo'
  | 'listCollections'
  | 'isListSearchIndexesSupported';
type QueryBarDataService = Pick<
  DataService,
  'sample' | 'getConnectionString' | FetchCollectionMetadataDataServiceMethods
>;

type QueryBarServices = {
  instance: MongoDBInstance;
  globalAppRegistry: AppRegistry;
  localAppRegistry: AppRegistry;
  dataService: QueryBarDataService;
  preferences: PreferencesAccess;
  logger: Logger;
  track: TrackFunction;
  connectionInfoRef: ConnectionInfoRef;
  atlasAiService: AtlasAiService;
  favoriteQueryStorageAccess?: FavoriteQueryStorageAccess;
  recentQueryStorageAccess?: RecentQueryStorageAccess;
  collection: Collection;
  fieldStore?: Pick<FieldStoreService, 'getSchemaFieldsForNamespace'>;
};

// TODO(COMPASS-7412): this doesn't have service injector
// implemented yet, so we're keeping it separate from the type above
type QueryBarExtraServices = {
  atlasAIService?: AtlasAiService;
  favoriteQueryStorage?: FavoriteQueryStorage;
  recentQueryStorage?: RecentQueryStorage;
};

export type QueryBarStoreOptions = CollectionTabPluginMetadata;

export const rootQueryBarReducer = combineReducers({
  queryBar: queryBarReducer,
  aiQuery: aiQueryReducer,
});

export type RootState = ReturnType<typeof rootQueryBarReducer>;

// A generation identifies one successful page of original BSON, with encryption known to the reader.
export type PageValueSource = {
  getGeneration(): string | number | undefined;
  read(
    field: string,
    signal: AbortSignal
  ): Promise<readonly (string | number | boolean)[]>;
};

export type QueryBarExtraArgs = {
  globalAppRegistry: AppRegistry;
  localAppRegistry: AppRegistry;
  dataService: Pick<
    QueryBarDataService,
    'sample' | FetchCollectionMetadataDataServiceMethods
  >;
  preferences: PreferencesAccess;
  favoriteQueryStorage?: FavoriteQueryStorage;
  recentQueryStorage?: RecentQueryStorage;
  logger: Logger;
  track: TrackFunction;
  connectionInfoRef: ConnectionInfoRef;
  atlasAiService: AtlasAiService;
  collection: Collection;
  fieldStore?: Pick<FieldStoreService, 'getSchemaFieldsForNamespace'>;
  queryHistory?: ReturnType<typeof createQueryHistory>;
  pageValueSource?: PageValueSource;
  getLoadedDocuments?: () => Document[];
};

export type QueryBarThunkDispatch<A extends AnyAction = AnyAction> =
  ThunkDispatch<RootState, QueryBarExtraArgs, A>;

export type QueryBarThunkAction<
  R,
  A extends AnyAction = AnyAction,
> = ThunkAction<R, RootState, QueryBarExtraArgs, A>;

export function configureStore(
  initialState: Partial<RootState['queryBar']> = {},
  services: QueryBarExtraArgs
) {
  return _createStore(
    rootQueryBarReducer,
    {
      queryBar: {
        ...INITIAL_QUERY_BAR_STATE,
        ...initialState,
      },
    },
    applyMiddleware(thunk.withExtraArgument(services))
  );
}

export function activatePlugin(
  options: QueryBarStoreOptions,
  services: QueryBarServices & QueryBarExtraServices,
  { on, cleanup, addCleanup }: ActivateHelpers
) {
  const { serverVersion, query, applyQuery, namespace } = options;

  const {
    localAppRegistry,
    globalAppRegistry,
    instance,
    dataService,
    preferences,
    logger,
    track,
    connectionInfoRef,
    atlasAiService,
    favoriteQueryStorageAccess,
    recentQueryStorageAccess,
    collection,
    fieldStore,
  } = services;

  const favoriteQueryStorage = favoriteQueryStorageAccess?.getStorage();
  const recentQueryStorage = recentQueryStorageAccess?.getStorage();

  const initialQuery: BaseQuery = getQueryAttributes(query ?? {});
  // Saved queries leave the time limit out, a query that runs at once keeps it
  if (
    applyQuery &&
    typeof query === 'object' &&
    query &&
    'maxTimeMS' in query &&
    typeof query.maxTimeMS === 'number'
  ) {
    initialQuery.maxTimeMS = query.maxTimeMS;
  }
  const fields = getDefaultFormFields();
  // The documents load right after activation, before setQuery has validated
  // the query, so a query that should run has to be applied from the start.
  // A saved update opens its dialog for the applied query: without this it
  // would update every document
  const lastAppliedQuery =
    applyQuery || 'update' in initialQuery
      ? {
          source: 'crud',
          query: { crud: { ...mapFormFieldsToQuery(fields), ...initialQuery } },
        }
      : INITIAL_QUERY_BAR_STATE.lastAppliedQuery;
  // If the query is set, we want to populate the form
  // fields, but we can not validate it at this point.
  // Immediately after the store is created, we dispatch
  // setQuery action which validates it.
  for (const property of QUERY_PROPERTIES) {
    if (property in initialQuery) {
      const value = initialQuery[property as keyof typeof initialQuery];
      fields[property].string = formatQueryValueForEditor(value);
    }
  }

  const store = configureStore(
    {
      namespace: namespace ?? '',
      host: dataService?.getConnectionString().hosts.join(','),
      serverVersion: serverVersion ?? '3.6.0',
      fields,
      lastAppliedQuery,
      isReadonlyConnection: !instance.isWritable,
    },
    {
      dataService: services.dataService ?? {
        sample: () => {
          /* no-op for environments where dataService is not provided at all. */
          return Promise.resolve([]);
        },
      },
      localAppRegistry,
      globalAppRegistry,
      recentQueryStorage,
      favoriteQueryStorage,
      queryHistory: createQueryHistory(
        preferences.queryHistory,
        () => preferences.getPreferences(),
        formatQuery
      ),
      preferences,
      logger,
      track,
      connectionInfoRef,
      atlasAiService,
      collection,
      fieldStore,
    }
  );

  // If we have an initial query, dispatch it to the store
  // so that its validated.
  if (Object.keys(initialQuery).length > 0) {
    void store.dispatch(setQuery(initialQuery));
  }

  on(instance, 'change:isWritable', () => {
    store.dispatch({
      type: QueryBarActions.ChangeReadonlyConnectionStatus,
      readonly: !instance.isWritable,
    });
  });

  on(localAppRegistry, 'explain-plan-interpret-started', () => {
    store.dispatch({ type: QueryBarActions.InterpretStarted });
  });

  on(localAppRegistry, 'explain-plan-interpret-finished', () => {
    store.dispatch({ type: QueryBarActions.InterpretFinished });
  });

  // Every open tab gets these messages, so they must not read any files. The
  // list is read again when the history opens.
  const unsubscribe = preferences.queryHistory?.onRecentsRemoved?.((id) => {
    store.dispatch(removeRecents(id));
  });
  if (unsubscribe) addCleanup(unsubscribe);
  const hideRecentsWhenOff = (enabled: boolean) => {
    if (!enabled) store.dispatch(removeRecents());
  };
  addCleanup(
    preferences.onPreferenceValueChanged(
      'enableQueryHistory',
      hideRecentsWhenOff
    )
  );
  addCleanup(
    preferences.onPreferenceValueChanged(
      'queryHistoryKeepValues',
      hideRecentsWhenOff
    )
  );
  store.dispatch(fetchSavedQueries());

  return { store, deactivate: cleanup, context: QueryBarStoreContext };
}
