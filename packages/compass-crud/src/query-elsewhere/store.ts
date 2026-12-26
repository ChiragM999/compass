import type { Document } from 'mongodb';
import { isEmpty, pick, pickBy } from 'lodash';
import toNS from '@mongodb-js/mongodb-ns';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import type {
  ConnectionInfoRef,
  ConnectionsService,
} from '@mongodb-js/compass-connections/provider';
import type { WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import {
  loadCollectionNames,
  loadDatabaseNames,
  type TargetNamespaceServices,
} from '../target-namespaces';

// `update` would open the bulk update dialog in the new tab, and `hint` names an
// index that may not exist there
const TAKEN_ALONG = [
  'filter',
  'project',
  'sort',
  'collation',
  'skip',
  'limit',
  'maxTimeMS',
] as const;

export type ElsewhereQuery = {
  filter?: Document;
  project?: Document | null;
  sort?: Document | null;
  collation?: Document | null;
  skip?: number;
  limit?: number;
  maxTimeMS?: number;
};

export type OpenQueryElsewhereEvent = {
  query: ElsewhereQuery;
  droppedHint?: boolean;
  /** Only for a query of another collection, it starts on this connection */
  namespace?: string;
};

export type Target = {
  id: string;
  name: string;
  connected: boolean;
};

type Names = { names: string[]; loading: boolean; error?: string };

export type QueryElsewhereState = {
  /** Counts how often the dialog was opened */
  session: number;
  isOpen: boolean;
  query: ElsewhereQuery;
  droppedHint: boolean;
  sourceId: string;
  wanted: { database: string; collection: string };
  targets: Target[];
  connectionId: string | null;
  database: string | null;
  collection: string | null;
  databases: Names;
  collections: Names;
  openError?: string;
};

export type QueryElsewhereServices = Omit<
  TargetNamespaceServices,
  'connections'
> & {
  localAppRegistry: Pick<AppRegistry, 'on' | 'removeListener'>;
  connectionInfoRef: ConnectionInfoRef;
  connections: TargetNamespaceServices['connections'] &
    Pick<
      ConnectionsService,
      'current' | 'getConnectionById' | 'on' | 'removeListener'
    >;
  workspaces: Pick<WorkspacesService, 'openCollectionWorkspace'>;
};

const NO_NAMES: Names = { names: [], loading: false };
const LOADING: Names = { names: [], loading: true };

const CLOSED: QueryElsewhereState = {
  session: 0,
  isOpen: false,
  query: {},
  droppedHint: false,
  sourceId: '',
  wanted: { database: '', collection: '' },
  targets: [],
  connectionId: null,
  database: null,
  collection: null,
  databases: NO_NAMES,
  collections: NO_NAMES,
};

type LastTarget = {
  connectionId: string;
  /** Only when a database was opened under another name */
  database?: { from: string; to: string };
};

// Both by the ID of the source connection, for as long as the window is open
const lastTargets = new Map<string, LastTarget>();
const openedFrom = new Map<string, string>();

/** For tests only */
export function forgetLastTargets() {
  lastTargets.clear();
  openedFrom.clear();
}

function isSet(value: unknown): boolean {
  return typeof value === 'number' ? value > 0 : !isEmpty(value);
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function canOpen({
  isOpen,
  targets,
  connectionId,
  database,
  collection,
}: QueryElsewhereState): boolean {
  return (
    isOpen &&
    !!database &&
    !!collection &&
    targets.some(({ id, connected }) => id === connectionId && connected)
  );
}

export class QueryElsewhereStore {
  private current = CLOSED;
  private loading = new AbortController();
  private lastTarget: LastTarget | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly namespace: string;
  private readonly services: QueryElsewhereServices;

  constructor(namespace: string, services: QueryElsewhereServices) {
    this.namespace = namespace;
    this.services = services;
  }

  getSnapshot = () => this.current;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(change: Partial<QueryElsewhereState>) {
    this.current = { ...this.current, ...change };
    for (const listener of this.listeners) listener();
  }

  private listTargets(sourceId: string): Target[] {
    const targets = this.services.connections.current
      .filter(({ status }) => status === 'connected')
      .map(({ info, title }) => ({
        id: info.id,
        name: title,
        connected: true,
      }));
    return targets.sort(
      (a, b) =>
        Number(a.id === sourceId) - Number(b.id === sourceId) ||
        a.name.localeCompare(b.name)
    );
  }

  open = ({ query, droppedHint, namespace }: OpenQueryElsewhereEvent) => {
    const { connections, connectionInfoRef } = this.services;
    const sourceId = connectionInfoRef.current.id;
    const { database, collection } = toNS(namespace ?? this.namespace);
    const targets = this.listTargets(sourceId);
    if (!this.current.isOpen) {
      connections.on('connected', this.onConnected);
      connections.on('disconnected', this.onDisconnected);
    }
    this.update({
      ...CLOSED,
      session: this.current.session + 1,
      openError: undefined,
      isOpen: true,
      query: {
        filter: query.filter ?? {},
        ...pickBy(pick(query, TAKEN_ALONG), isSet),
      },
      droppedHint: !!droppedHint,
      sourceId,
      wanted: { database, collection },
      targets,
    });
    this.lastTarget = namespace ? undefined : lastTargets.get(sourceId);
    const lastTargetId = this.lastTarget?.connectionId;
    const openedFromId = openedFrom.get(sourceId);
    const preselected = namespace
      ? sourceId
      : (
          targets.find(({ id }) => id === lastTargetId) ??
          targets.find(({ id }) => id === openedFromId) ??
          targets.find(({ id }) => id !== sourceId) ??
          targets[0]
        )?.id;
    if (preselected) this.selectConnection(preselected);
  };

  close = () => {
    if (!this.current.isOpen) return;
    this.loading.abort();
    const { connections } = this.services;
    connections.removeListener('connected', this.onConnected);
    connections.removeListener('disconnected', this.onDisconnected);
    this.update({ isOpen: false });
  };

  // A connection keeps its row after a disconnect: another one must not take
  // its place under the pointer
  private onConnected = (connectionId: string) => {
    const { targets, sourceId } = this.current;
    const connected = this.listTargets(sourceId);
    const known = targets.map(
      (target) => connected.find(({ id }) => id === target.id) ?? target
    );
    const added = connected.filter(
      ({ id }) => !targets.some((target) => target.id === id)
    );
    this.update({ targets: [...known, ...added] });
    if (connectionId === this.current.connectionId) {
      this.selectConnection(connectionId);
    }
  };

  private onDisconnected = (connectionId: string) => {
    if (connectionId === this.current.connectionId) this.loading.abort();
    this.update({
      targets: this.current.targets.map((target) =>
        target.id === connectionId ? { ...target, connected: false } : target
      ),
      ...(connectionId === this.current.connectionId && {
        database: null,
        collection: null,
        databases: NO_NAMES,
        collections: NO_NAMES,
      }),
    });
  };

  selectConnection = (connectionId: string) => {
    if (
      !this.current.targets.some(
        ({ id, connected }) => id === connectionId && connected
      )
    ) {
      return;
    }
    this.update({ connectionId, openError: undefined });
    void this.loadDatabases(connectionId);
  };

  // The requests are shared with the sidebar, so an outdated one is not stopped
  // but ignored, and nothing starts after it
  private startLoading(): AbortSignal {
    this.loading.abort();
    this.loading = new AbortController();
    return this.loading.signal;
  }

  private async loadDatabases(connectionId: string) {
    const signal = this.startLoading();
    this.update({
      database: null,
      collection: null,
      databases: LOADING,
      collections: NO_NAMES,
    });
    try {
      const names = await loadDatabaseNames(
        this.services,
        connectionId,
        signal
      );
      if (signal.aborted) return;
      this.update({ databases: { names, loading: false } });
      const { database } = this.current.wanted;
      const last = this.lastTarget;
      const renamed =
        last?.connectionId === connectionId && last.database?.from === database
          ? last.database.to
          : undefined;
      const preselected = [renamed, database].find(
        (name) => name !== undefined && names.includes(name)
      );
      if (preselected) this.selectDatabase(preselected);
    } catch (error) {
      if (signal.aborted) return;
      this.update({
        databases: {
          ...NO_NAMES,
          error: `Could not load the databases. ${toErrorMessage(error)}`,
        },
      });
    }
  }

  selectDatabase = (database: string) => {
    const { connectionId } = this.current;
    if (!connectionId || database === this.current.database) return;
    this.update({ database });
    void this.loadCollections(connectionId, database);
  };

  private async loadCollections(connectionId: string, database: string) {
    const signal = this.startLoading();
    this.update({ collection: null, collections: LOADING });
    try {
      const names = await loadCollectionNames(
        this.services,
        connectionId,
        database,
        signal
      );
      if (signal.aborted) return;
      const { collection } = this.current.wanted;
      this.update({
        collections: { names, loading: false },
        collection: names.includes(collection) ? collection : null,
      });
    } catch (error) {
      if (signal.aborted) return;
      this.update({
        collections: {
          ...NO_NAMES,
          error: `Could not load the collections. ${toErrorMessage(error)}`,
        },
      });
    }
  }

  selectCollection = (collection: string) => {
    this.update({ collection });
  };

  retry = () => {
    const { connectionId, database, databases } = this.current;
    if (!connectionId) return;
    if (databases.error || !database) void this.loadDatabases(connectionId);
    else void this.loadCollections(connectionId, database);
  };

  openAndRun = () => {
    const {
      sourceId,
      connectionId,
      database,
      collection,
      query,
      targets,
      wanted,
    } = this.current;
    if (!canOpen(this.current) || !connectionId || !database) return;
    const { connections, workspaces } = this.services;
    if (connections.getConnectionById(connectionId)?.status !== 'connected') {
      const name = targets.find(({ id }) => id === connectionId)?.name;
      this.onDisconnected(connectionId);
      this.update({ openError: `${name ?? 'The server'} is not connected.` });
      return;
    }
    lastTargets.set(sourceId, {
      connectionId,
      ...(database !== wanted.database && {
        database: { from: wanted.database, to: database },
      }),
    });
    if (connectionId !== sourceId) openedFrom.set(connectionId, sourceId);
    this.close();
    workspaces.openCollectionWorkspace(
      connectionId,
      `${database}.${collection}`,
      {
        initialQuery: query,
        applyInitialQuery: true,
        newTab: true,
        splitView: true,
      }
    );
  };
}

export function activatePlugin(
  { namespace }: Pick<CollectionTabPluginMetadata, 'namespace'>,
  services: QueryElsewhereServices,
  { on, addCleanup, cleanup }: ActivateHelpers
) {
  const store = new QueryElsewhereStore(namespace, services);
  on(services.localAppRegistry, 'open-query-elsewhere', store.open);
  addCleanup(store.close);
  return { store, deactivate: cleanup };
}
