import type { MongoDBInstancesManager } from '@mongodb-js/compass-app-stores/provider';
import type { ConnectionsService } from '@mongodb-js/compass-connections/provider';

export type TargetNamespaceServices = {
  connections: Pick<ConnectionsService, 'getDataServiceForConnection'>;
  instancesManager: Pick<
    MongoDBInstancesManager,
    'getMongoDBInstanceForConnection'
  >;
};

const TIME_LIMIT_MS = 15_000;

async function waitFor(
  request: Promise<void>,
  signal: AbortSignal
): Promise<void> {
  const { promise: stopped, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  const timer = setTimeout(
    () => reject(new Error('The server did not answer in time.')),
    TIME_LIMIT_MS
  );
  signal.addEventListener('abort', onAbort);
  try {
    await Promise.race([request, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** Sends a request only when the names of this connection are not loaded yet */
export async function loadDatabaseNames(
  { connections, instancesManager }: TargetNamespaceServices,
  connectionId: string,
  signal: AbortSignal
): Promise<string[]> {
  const instance =
    instancesManager.getMongoDBInstanceForConnection(connectionId);
  const dataService = connections.getDataServiceForConnection(connectionId);
  await waitFor(instance.fetchDatabases({ dataService }), signal);
  return instance.databases.map(({ name }) => name);
}

/** Sends a request only when the names of this database are not loaded yet */
export async function loadCollectionNames(
  { connections, instancesManager }: TargetNamespaceServices,
  connectionId: string,
  databaseName: string,
  signal: AbortSignal
): Promise<string[]> {
  const database = instancesManager
    .getMongoDBInstanceForConnection(connectionId)
    .databases.get(databaseName);
  if (!database) {
    throw new Error(`Database ${databaseName} was not found.`);
  }
  const dataService = connections.getDataServiceForConnection(connectionId);
  await waitFor(database.fetchCollections({ dataService }), signal);
  return database.collections.map(({ name }) => name);
}
