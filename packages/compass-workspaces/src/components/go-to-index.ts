import type { MongoDBInstancesManager } from '@mongodb-js/compass-app-stores/provider';
import type { useConnectionsListRef } from '@mongodb-js/compass-connections/provider';
import type { WorkspaceTab } from '@mongodb-js/workspace-info';
import type { Command } from './commands';
import {
  collectionLocation,
  getCollectionPinConnectionId,
  sameCollection,
  type CollectionLocation,
} from '../stores/collection-navigation';

export type Connection = ReturnType<
  typeof useConnectionsListRef
>['current'][number];

type Target =
  | { kind: 'Open tab'; tabId: string }
  | { kind: 'Database' | 'Collection'; connectionId: string; namespace: string }
  | { kind: 'Connect'; connectionId: string }
  | { kind: 'Command'; run(this: void): void };

export type Destination = {
  label: string;
  detail: string;
  key: string;
  name: string;
  search: string;
  target: Target;
  collection?: CollectionLocation;
  category?: string;
};

function destination(
  label: string,
  detail: string,
  target: Target,
  collection?: CollectionLocation,
  category?: Destination['category']
): Destination {
  const name = label.toLowerCase();
  const key =
    target.kind === 'Open tab'
      ? target.tabId
      : target.kind === 'Command'
        ? label
        : JSON.stringify([
            target.kind,
            target.connectionId,
            'namespace' in target ? target.namespace : null,
          ]);
  return {
    key,
    label,
    detail,
    name,
    search: `${name} ${detail.toLowerCase()}`,
    target,
    collection,
    category,
  };
}

export function indexDestinations(
  tabs: WorkspaceTab[],
  connections: readonly Connection[],
  instances: ReturnType<MongoDBInstancesManager['listMongoDBInstances']>,
  canConnect: (connectionId: string) => boolean
) {
  const titles = new Map(connections.map((conn) => [conn.info.id, conn.title]));
  const index = tabs.map((tab) =>
    destination(
      'namespace' in tab
        ? tab.type === 'Collection'
          ? (tab.editViewName ?? tab.namespace)
          : tab.namespace
        : tab.type,
      'connectionId' in tab ? (titles.get(tab.connectionId) ?? '') : '',
      { kind: 'Open tab', tabId: tab.id },
      collectionLocation(tab)
    )
  );
  for (const { info, title, status } of connections) {
    if (status !== 'connected') {
      continue;
    }
    instances.get(info.id)?.databases.forEach((database) => {
      index.push(
        destination(database.name, title, {
          kind: 'Database',
          connectionId: info.id,
          namespace: database.name,
        })
      );
      database.collections.forEach((collection) => {
        const target: Target = {
          kind: 'Collection',
          connectionId: info.id,
          namespace: collection.ns,
        };
        index.push(destination(collection.ns, title, target, target));
      });
    });
  }
  for (const { info, title, status, isBeingCreated } of connections) {
    if (
      status !== 'connected' &&
      status !== 'connecting' &&
      !isBeingCreated &&
      canConnect(info.id)
    ) {
      index.push(
        destination(title, '', { kind: 'Connect', connectionId: info.id })
      );
    }
  }
  return index;
}

export function indexCommands(commands: Command[]) {
  return commands.map(({ group, label, shortcut, run }) =>
    destination(
      label,
      shortcut ?? '',
      { kind: 'Command', run },
      undefined,
      group
    )
  );
}

const ROW_LIMIT = 30;

export function indexHistory(
  pins: readonly CollectionLocation[],
  recents: readonly CollectionLocation[],
  connections: readonly Connection[]
) {
  const titles = new Map<string, { id: string; title: string }>();
  for (const { info, title, status } of connections) {
    if (status === 'connected') {
      titles.set(getCollectionPinConnectionId(info.id), { id: info.id, title });
    }
  }
  const history: Destination[] = [];
  function append(location: CollectionLocation, category: 'Pinned' | 'Recent') {
    const connection = titles.get(location.connectionId);
    if (connection && history.length < ROW_LIMIT) {
      const collection = { ...location, connectionId: connection.id };
      history.push(
        destination(
          collection.namespace,
          connection.title,
          { kind: 'Collection', ...collection },
          collection,
          category
        )
      );
    }
  }
  for (const pin of pins) {
    append(pin, 'Pinned');
  }
  for (const recent of recents) {
    if (!pins.some((pin) => sameCollection(pin, recent))) {
      append(recent, 'Recent');
    }
  }
  return history;
}

export function matchDestinations(
  index: Destination[],
  query: string,
  limit = ROW_LIMIT
) {
  const normalized = query.trim().toLowerCase();
  const terms = normalized.split(/[.\s]+/).filter(Boolean);
  const exact: Destination[] = [];
  const prefixes: Destination[] = [];
  const fragments: Destination[] = [];
  const disconnected: Destination[] = [];
  items: for (const item of index) {
    for (const term of terms) {
      if (!item.search.includes(term)) {
        continue items;
      }
    }
    const bucket =
      item.target.kind === 'Connect'
        ? disconnected
        : item.name === normalized
          ? exact
          : item.name.startsWith(normalized)
            ? prefixes
            : fragments;
    if (bucket.length < limit) {
      bucket.push(item);
    }
  }
  return exact.concat(prefixes, fragments, disconnected).slice(0, limit);
}
