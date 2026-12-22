import throttle from 'lodash/throttle';
import { createStore, applyMiddleware } from 'redux';
import thunk from 'redux-thunk';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import type { DataService } from '@mongodb-js/compass-connections/provider';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type {
  MongoDBInstance,
  Database,
} from '@mongodb-js/compass-app-stores/provider';
import { collectionsChanged, instanceChanged } from '../modules/collections';
import { collectionsReducer } from '../modules';

export type CollectionsServices = {
  globalAppRegistry: AppRegistry;
  instance: MongoDBInstance;
  database: Database;
  dataService: DataService;
};

// Replace queued work on scroll. Keep only the four in-flight requests.
export function createStatsLoader(
  database: Database,
  dataService: DataService
) {
  const running = new Set<string>();
  let visible: string[] = [];
  let pending: string[] = [];
  // Failed statistics are asked again once for each time the tab opens
  const stale = new Set(
    database.collections
      .filter(({ status }) => status === 'error')
      .map(({ _id }) => _id)
  );
  function drain() {
    while (pending.length && running.size < 4) {
      const id = pending.pop();
      if (!id || running.has(id)) continue;
      const collection = database.collections.get(id);
      if (!collection) continue;
      const force = stale.delete(id);
      if (!force && collection.status !== 'initial') continue;
      running.add(id);
      const done = () => {
        running.delete(id);
        if (stale.has(id) && visible.includes(id)) pending.push(id);
        drain();
      };
      // The model sets its own error status. A failed row must not stall the queue.
      void collection
        .fetch({ dataService, fetchInfo: false, force })
        .then(done, done);
    }
  }
  function show(ids: string[]) {
    visible = ids;
    pending = ids.slice().reverse();
    drain();
  }
  return {
    show,
    refresh() {
      stale.clear();
      database.collections.forEach((collection) => stale.add(collection._id));
      show(visible);
    },
  };
}

export type CollectionsThunkExtraArg = {
  stats: ReturnType<typeof createStatsLoader>;
  globalAppRegistry: AppRegistry;
  database: Database;
  dataService: DataService;
};

export function activatePlugin(
  _initialProps: { namespace: string },
  { globalAppRegistry, instance, dataService, database }: CollectionsServices,
  { on, cleanup, addCleanup }: ActivateHelpers
) {
  const stats = createStatsLoader(database, dataService);
  const store = createStore(
    collectionsReducer,
    {
      collections: database.collections.toJSON(),
      collectionsLoadingStatus: {
        status: database.collectionsStatus,
        error: database.collectionsStatusError,
      },
      instance: {
        isWritable: instance.isWritable,
        isDataLake: instance.dataLake.isDataLake,
      },
    },
    applyMiddleware(
      thunk.withExtraArgument({
        stats,
        globalAppRegistry,
        database,
        dataService,
      })
    )
  );

  const onCollectionsChanged = throttle(
    () => {
      store.dispatch(collectionsChanged(database));
    },
    300,
    { leading: true, trailing: true }
  );

  addCleanup(() => {
    stats.show([]);
    onCollectionsChanged.cancel();
  });

  on(database, 'change:collectionsStatus', onCollectionsChanged);
  on(database, 'change:collections.status', onCollectionsChanged);
  on(database, 'change:collections._id', onCollectionsChanged);
  on(database, 'add:collections', onCollectionsChanged);
  on(database, 'remove:collections', onCollectionsChanged);

  on(instance, 'change:dataLake.isDataLake', () => {
    store.dispatch(instanceChanged(instance));
  });

  on(instance, 'change:isWritable', () => {
    store.dispatch(instanceChanged(instance));
  });

  void database
    .fetchCollectionsDetails({ dataService, nameOnly: true })
    .catch(() => {
      // The database model already exposes the error to the list.
    });

  return {
    store,
    deactivate: cleanup,
  };
}
