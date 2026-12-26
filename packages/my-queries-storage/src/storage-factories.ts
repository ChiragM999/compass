import { EJSON, UUID } from 'bson';
import {
  AtlasUserData,
  FileUserData,
  MAX_RECENT_QUERY_BYTES,
} from '@mongodb-js/compass-user-data';
import type { QueryHistoryTransport, z } from '@mongodb-js/compass-user-data';
import type { AtlasService } from '@mongodb-js/atlas-service/provider';
import type { RecentQueryStorage } from './query-storage';
import { RecentQuerySchema, FavoriteQuerySchema } from './query-storage-schema';
import { PipelineSchema } from './pipeline-storage-schema';
import {
  serializeExactQuery,
  deserializeExactQuery,
  hasExactValues,
} from './exact-query-codec';
import { QueryTooLargeError } from './query-too-large-error';
import {
  BaseCompassRecentQueryStorage,
  BaseCompassFavoriteQueryStorage,
} from './base-query-storage';
import { BaseCompassPipelineStorage } from './base-pipeline-storage';

// Web-specific factory functions
export type WebStorageOptions = {
  orgId: string;
  projectId: string;
  atlasService: AtlasService;
};

export function createWebRecentQueryStorage(options: WebStorageOptions) {
  const userData = new AtlasUserData(RecentQuerySchema, 'RecentQueries', {
    orgId: options.orgId,
    projectId: options.projectId,
    atlasService: options.atlasService,
    serialize: (content) => EJSON.stringify(content),
    deserialize: (content: string) => EJSON.parse(content),
  });
  return new BaseCompassRecentQueryStorage(userData);
}

export function createWebFavoriteQueryStorage(options: WebStorageOptions) {
  const userData = new AtlasUserData(FavoriteQuerySchema, 'FavoriteQueries', {
    orgId: options.orgId,
    projectId: options.projectId,
    atlasService: options.atlasService,
    serialize: (content) => EJSON.stringify(content),
    deserialize: (content: string) => EJSON.parse(content),
  });
  return new BaseCompassFavoriteQueryStorage(userData);
}

export function createWebPipelineStorage(options: WebStorageOptions) {
  const userData = new AtlasUserData(PipelineSchema, 'SavedPipelines', {
    orgId: options.orgId,
    projectId: options.projectId,
    atlasService: options.atlasService,
    serialize: (content) => EJSON.stringify(content),
    deserialize: (content: string) => EJSON.parse(content),
  });
  return new BaseCompassPipelineStorage<typeof PipelineSchema>(userData);
}

// Electron-specific factory functions
export type ElectronStorageOptions = {
  basepath?: string;
};

export function createElectronRecentQueryStorage(
  options: ElectronStorageOptions & {
    history?: QueryHistoryTransport;
    showRecents?: () => boolean;
  } = {}
): RecentQueryStorage {
  const { history, showRecents } = options;
  const userData = new FileUserData(RecentQuerySchema, 'RecentQueries', {
    basePath: options.basepath,
    maxFileBytes: history ? MAX_RECENT_QUERY_BYTES : undefined,
    onReadError: history ? () => {} : undefined,
    serialize: serializeExactQuery,
    deserialize: deserializeExactQuery,
  });
  const storage = new BaseCompassRecentQueryStorage(userData);
  if (!history?.writeRecent || !history.removeRecent) return storage;

  const writeRecent = async (
    query: z.input<typeof RecentQuerySchema>,
    existing: boolean
  ) => {
    // The archive shows such a query, but it cannot be used again.
    if (!hasExactValues(query)) return false;
    const record = serializeExactQuery(query);
    if (new TextEncoder().encode(record).length > MAX_RECENT_QUERY_BYTES) {
      throw new QueryTooLargeError();
    }
    return (await history.writeRecent?.(query._id, record, existing)) ?? false;
  };
  return {
    loadAll: (namespace) =>
      showRecents?.() === false
        ? Promise.resolve([])
        : storage.loadAll(namespace),
    delete: (id) => history.removeRecent?.(id) ?? Promise.resolve(false),
    async saveQuery(data) {
      if (showRecents?.() === false) return;
      await writeRecent(
        { ...data, _id: new UUID().toString(), _lastExecuted: new Date() },
        false
      );
    },
    async updateAttributes(id, data) {
      if (showRecents?.() === false) return false;
      const existing = await userData.readOne(id);
      if (!existing) return false;
      const next = RecentQuerySchema.parse({ ...existing, ...data, _id: id });
      return writeRecent(next, true);
    },
  };
}

export function createElectronFavoriteQueryStorage(
  options: ElectronStorageOptions = {}
) {
  const userData = new FileUserData(FavoriteQuerySchema, 'FavoriteQueries', {
    basePath: options.basepath,
    serialize: serializeExactQuery,
    deserialize: deserializeExactQuery,
  });
  return new BaseCompassFavoriteQueryStorage(userData);
}

export function createElectronPipelineStorage(
  options: ElectronStorageOptions = {}
) {
  const userData = new FileUserData(PipelineSchema, 'SavedPipelines', {
    basePath: options.basepath,
  });
  return new BaseCompassPipelineStorage<typeof PipelineSchema>(userData);
}
