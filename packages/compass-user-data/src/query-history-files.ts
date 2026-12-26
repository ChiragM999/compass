import { z } from 'zod';
import { FileUserData } from './user-data';

export const MIN_QUERY_HISTORY_ENTRIES = 100;
export const MAX_QUERY_HISTORY_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_QUERY_HISTORY_ENTRIES = 5_000;
export const MAX_QUERY_HISTORY_BYTES = 64 * 1024;
export const MAX_RECENT_QUERY_BYTES = 256 * 1024;

const recentId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const historyId = /^\d{13}-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export type QueryHistorySnapshot = {
  revision: number;
  records: string[];
};

export interface QueryHistoryTransport {
  add(id: string, record: string, keepValues: boolean): Promise<boolean>;
  snapshot(revision?: number): Promise<QueryHistorySnapshot | undefined>;
  clear(): Promise<void>;
  remove(id: string): Promise<void>;
  has?(id: string, source: 'archive' | 'recent'): Promise<boolean>;
  writeRecent?(id: string, record: string, existing: boolean): Promise<boolean>;
  removeRecent?(id: string): Promise<boolean>;
  size(): Promise<number>;
  onSizeChanged(listener: (size: number) => void): () => void;
  /** Called with the ID of a removed Recent, or without one for all of them */
  onRecentsRemoved?(listener: (id?: string) => void): () => void;
}

type HistoryPreferences = {
  enableQueryHistory: boolean;
  enableMyQueries: boolean;
  queryHistoryLimit: number;
  queryHistoryKeepValues: boolean;
};

export class QueryHistoryFiles {
  private readonly files;
  private readonly recents;
  private archiveSizes?: Map<string, number>;
  private readonly preferences: () => HistoryPreferences;
  private readonly notifySize: (size: number) => void;
  private readonly notifyRecentsRemoved: (id?: string) => void;
  private pending = Promise.resolve();
  private revision = 0;

  constructor(
    preferences: () => HistoryPreferences,
    notifySize: (size: number) => void,
    basePath?: string,
    notifyRecentsRemoved: (id?: string) => void = () => {}
  ) {
    this.notifyRecentsRemoved = notifyRecentsRemoved;
    this.preferences = preferences;
    this.notifySize = notifySize;
    this.files = new FileUserData(z.string(), 'QueryHistory', {
      basePath,
      maxFileBytes: MAX_QUERY_HISTORY_BYTES,
      serialize: (record) => record,
      deserialize: (record) => record,
      onReadError: () => {},
      includeFile: (name) => historyId.test(name.slice(0, -5)),
    });
    this.recents = new FileUserData(z.string(), 'RecentQueries', {
      basePath,
      serialize: (record) => record,
      deserialize: (record) => record,
      onReadError: () => {},
    });
  }

  private run<T>(action: () => Promise<T>): Promise<T> {
    const result = this.pending.then(action);
    this.pending = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async mutate(
    action: () => Promise<void>,
    archiveChanged = true
  ): Promise<void> {
    try {
      await action();
    } finally {
      if (archiveChanged) this.revision++;
      this.notifySize(await this.count());
    }
  }

  private async count() {
    const [archive, recents] = await Promise.all([
      this.files.listIds(),
      this.recents.listIds(),
    ]);
    return archive.length + recents.length;
  }

  private async sizes() {
    return (this.archiveSizes ??= new Map(
      (await this.files.listRecordInfo()).map(({ id, bytes }) => [id, bytes])
    ));
  }

  private async prune(limit: number, pending?: { id: string; bytes: number }) {
    const sizes = await this.sizes();
    const candidates = new Map(sizes);
    if (pending) candidates.set(pending.id, pending.bytes);
    const kept = new Set<string>();
    let bytes = 0;
    for (const id of [...candidates.keys()].sort().reverse()) {
      const size = candidates.get(id) ?? 0;
      if (size > MAX_QUERY_HISTORY_BYTES) continue;
      if (kept.size === limit || bytes + size > MAX_QUERY_HISTORY_TOTAL_BYTES)
        break;
      kept.add(id);
      bytes += size;
    }
    if (pending && !kept.has(pending.id)) return false;
    for (const id of sizes.keys()) {
      if (kept.has(id)) continue;
      if (!(await this.files.delete(id)))
        throw new Error('Failed to trim query history.');
      sizes.delete(id);
    }
    return true;
  }

  has(id: string, source: 'archive' | 'recent'): Promise<boolean> {
    return this.run(async () => {
      const prefs = this.preferences();
      if (
        !prefs.enableQueryHistory ||
        !prefs.enableMyQueries ||
        !prefs.queryHistoryKeepValues
      )
        return false;
      const archive = source === 'archive';
      if (!(archive ? historyId : recentId).test(id)) return false;
      const stat = await (archive ? this.files : this.recents).fileInfo(id);
      return (
        !!stat &&
        stat.bytes <=
          (archive ? MAX_QUERY_HISTORY_BYTES : MAX_RECENT_QUERY_BYTES)
      );
    });
  }

  writeRecent(id: string, record: string, existing: boolean): Promise<boolean> {
    return this.run(async () => {
      const prefs = this.preferences();
      if (
        !prefs.enableQueryHistory ||
        !prefs.enableMyQueries ||
        !prefs.queryHistoryKeepValues ||
        !recentId.test(id) ||
        Buffer.byteLength(record, 'utf8') > MAX_RECENT_QUERY_BYTES
      )
        return false;
      const records = await this.recents.listRecordInfo();
      if (existing && !records.some((entry) => entry.id === id)) return false;
      await this.mutate(async () => {
        if (!(await this.recents.write(id, record)))
          throw new Error('Failed to save recent query.');
        const previous = records
          .filter((entry) => entry.id !== id)
          .sort((a, b) => b.modified - a.modified);
        for (const entry of previous.slice(29)) {
          if (!(await this.recents.delete(entry.id)))
            throw new Error('Failed to trim recent queries.');
        }
      }, false);
      return true;
    });
  }

  removeRecent(id: string): Promise<boolean> {
    return this.run(async () => {
      if (!recentId.test(id)) return false;
      let removed = false;
      await this.mutate(async () => {
        removed = await this.recents.delete(id);
      }, false);
      if (removed) this.notifyRecentsRemoved(id);
      return removed;
    });
  }

  add(id: string, record: string, keepValues: boolean): Promise<boolean> {
    return this.run(async () => {
      const prefs = this.preferences();
      if (
        !prefs.enableQueryHistory ||
        !prefs.enableMyQueries ||
        prefs.queryHistoryKeepValues !== keepValues ||
        !historyId.test(id) ||
        Buffer.byteLength(record, 'utf8') > MAX_QUERY_HISTORY_BYTES
      ) {
        return false;
      }
      const bytes = Buffer.byteLength(record, 'utf8');
      let saved = false;
      await this.mutate(async () => {
        if (!(await this.prune(prefs.queryHistoryLimit, { id, bytes }))) return;
        if (!(await this.files.write(id, record)))
          throw new Error('Failed to save query history.');
        (await this.sizes()).set(id, bytes);
        saved = true;
      });
      return saved;
    });
  }

  snapshot(revision?: number): Promise<QueryHistorySnapshot | undefined> {
    return this.run(async () => {
      const prefs = this.preferences();
      if (!prefs.enableMyQueries || !prefs.enableQueryHistory) {
        return { revision: -1, records: [] };
      }
      const visibleRevision =
        this.revision * 2 + Number(prefs.queryHistoryKeepValues);
      if (revision === visibleRevision) return undefined;

      const sizes = await this.sizes();
      const candidates = [...sizes].sort(([a], [b]) => b.localeCompare(a));
      const records: string[] = [];
      let bytes = 0;
      for (
        let offset = 0;
        offset < candidates.length && records.length < prefs.queryHistoryLimit;
        offset += 64
      ) {
        const batch = await Promise.all(
          candidates
            .slice(offset, offset + 64)
            .filter(([, size]) => size <= MAX_QUERY_HISTORY_BYTES)
            .map(([id]) => this.files.readOne(id, { ignoreErrors: true }))
        );
        for (const record of batch) {
          if (
            record === undefined ||
            (!prefs.queryHistoryKeepValues &&
              !record.startsWith('{"version":2,"redacted":true,'))
          )
            continue;
          const size = Buffer.byteLength(record, 'utf8');
          if (
            bytes + size > MAX_QUERY_HISTORY_TOTAL_BYTES ||
            records.length >= prefs.queryHistoryLimit
          ) {
            return { revision: visibleRevision, records };
          }
          bytes += size;
          records.push(record);
        }
      }
      return { revision: visibleRevision, records };
    });
  }

  size(): Promise<number> {
    return this.run(() => this.count());
  }

  trim(): Promise<void> {
    return this.run(async () => {
      await this.mutate(async () => {
        this.archiveSizes = undefined;
        await this.prune(this.preferences().queryHistoryLimit);
      });
    });
  }

  refresh(): Promise<void> {
    return this.run(() => this.mutate(() => Promise.resolve()));
  }

  remove(id: string): Promise<void> {
    return this.run(async () => {
      if (!historyId.test(id)) return;
      await this.mutate(async () => {
        if (!(await this.files.delete(id))) {
          throw new Error('Failed to delete query history entry.');
        }
        this.archiveSizes?.delete(id);
      });
    });
  }

  clear(): Promise<void> {
    return this.run(async () => {
      try {
        await this.mutate(async () => {
          for (const storage of [this.files, this.recents]) {
            for (const id of await storage.listIds()) {
              if (!(await storage.delete(id)))
                throw new Error('Failed to delete query history.');
              if (storage === this.files) this.archiveSizes?.delete(id);
            }
          }
        });
      } finally {
        this.notifyRecentsRemoved();
      }
    });
  }
}
