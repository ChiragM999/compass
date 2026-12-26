import { EJSON } from 'bson';
import { MAX_QUERY_HISTORY_BYTES, z } from '@mongodb-js/compass-user-data';
import type { QueryHistoryTransport } from '@mongodb-js/compass-user-data';
import {
  bsonFields,
  decodeExactValues,
  encodeExactValues,
} from './exact-query-codec';
import { QueryTooLargeError } from './query-too-large-error';

const historyQuerySchema = z.object({
  _id: z.uuid(),
  _lastExecuted: z.date(),
  _ns: z.string(),
  _connectionId: z.string().optional(),
  filter: z.unknown().optional(),
  project: z.unknown().optional(),
  sort: z.unknown().optional(),
  collation: z.unknown().optional(),
  hint: z.unknown().optional(),
  update: z.unknown().optional(),
  skip: z.number().optional(),
  limit: z.number().optional(),
  maxTimeMS: z.number().optional(),
});

const archiveSchema = z.object({
  version: z.literal(2),
  redacted: z.boolean(),
  // Cannot be stored exactly, so it is shown but never used again
  displayOnly: z.boolean().optional(),
  display: z.record(z.string(), z.string()).optional(),
  query: historyQuerySchema,
});

export type QueryHistoryQuery = z.input<typeof historyQuerySchema>;
export type ArchivedQuery = z.output<typeof archiveSchema>;

type SearchOptions = {
  namespace?: string;
  connectionId?: string;
  offset?: number;
  limit?: number;
  distinct?: boolean;
  connectionLabel?: (id: string | undefined) => string;
};

type HistoryPreferences = {
  enableMyQueries: boolean;
  enableQueryHistory: boolean;
  queryHistoryKeepValues: boolean;
};

function fieldShape(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(fieldShape).filter((item) => item !== null);
  }
  if (
    value &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fieldShape(item)])
    );
  }
  return null;
}

const diskMetadata = historyQuerySchema
  .pick({
    _id: true,
    _ns: true,
    _connectionId: true,
    _lastExecuted: true,
    skip: true,
    limit: true,
    maxTimeMS: true,
  })
  .extend({
    _lastExecuted: z.iso.datetime().transform((value) => new Date(value)),
  });

const diskSchema = z.discriminatedUnion('redacted', [
  z.object({
    version: z.literal(2),
    redacted: z.literal(false),
    query: diskMetadata,
    bson: z.string().optional(),
    text: z.string().max(20_000),
    display: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    version: z.literal(2),
    redacted: z.literal(true),
    query: diskMetadata.extend(
      historyQuerySchema.pick({
        filter: true,
        project: true,
        sort: true,
        collation: true,
        hint: true,
        update: true,
      }).shape
    ),
    text: z.string().max(20_000),
    display: z.record(z.string(), z.string()).optional(),
  }),
]);

// EJSON refuses a RegExp with flags that BSON does not know
function toText(value: unknown, relaxed: boolean): string {
  try {
    return EJSON.stringify(value, { relaxed });
  } catch {
    return '';
  }
}

export function encodeQueryHistory(
  query: QueryHistoryQuery,
  keepValues: boolean,
  formatValue?: (value: unknown) => string
): string {
  const values = Object.fromEntries(
    bsonFields
      .filter((key) => query[key] !== undefined)
      .map((key) => [key, keepValues ? query[key] : fieldShape(query[key])])
  );
  const { _id, _ns, _lastExecuted, _connectionId, skip, limit, maxTimeMS } =
    query;
  const metadata = { _id, _ns, _lastExecuted, _connectionId };
  const display = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      formatValue?.(value) ?? toText(value, false),
    ])
  );
  const text = (
    keepValues
      ? toText(values, true) || Object.values(display).join(' ')
      : JSON.stringify(values)
  ).slice(0, 20_000);
  if (!keepValues) {
    return JSON.stringify({
      version: 2,
      redacted: true,
      query: { ...metadata, ...values },
      text,
      display,
    });
  }
  const record = {
    version: 2,
    redacted: false,
    query: { ...metadata, skip, limit, maxTimeMS },
    bson: encodeExactValues(values),
    text,
  };
  const complete = JSON.stringify({ ...record, display });
  return record.bson === undefined ||
    byteLength(complete) <= MAX_QUERY_HISTORY_BYTES
    ? complete
    : JSON.stringify({ ...record, text: text.slice(0, 2_000) });
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

type IndexedRecord = z.output<typeof diskSchema>;

function decodeRecord(entry: IndexedRecord): ArchivedQuery | undefined {
  try {
    if (entry.redacted)
      return {
        version: 2,
        redacted: true,
        query: entry.query,
        display: entry.display,
      };
    return archiveSchema.parse({
      version: 2,
      redacted: false,
      displayOnly: entry.bson === undefined,
      query: {
        ...(entry.bson !== undefined && decodeExactValues(entry.bson)),
        ...entry.query,
      },
      display: entry.display,
    });
  } catch {
    return undefined;
  }
}

async function buildIndex(
  records: readonly string[]
): Promise<IndexedRecord[]> {
  const index: IndexedRecord[] = [];
  let start = performance.now();
  for (const raw of records) {
    try {
      const parsed = diskSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const entry = parsed.data;
        entry.text = (
          entry.text +
          ' ' +
          Object.values(entry.display ?? {}).join(' ')
        ).toLowerCase();
        index.push(entry);
      }
    } catch {
      // The history folder can contain partially written or incompatible records.
    }
    if (performance.now() - start >= 8) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      start = performance.now();
    }
  }
  return index;
}

export function createQueryHistory(
  transport: QueryHistoryTransport | undefined,
  getPreferences: () => HistoryPreferences,
  formatValue?: (value: unknown) => string
) {
  let revision: number | undefined;
  let index: IndexedRecord[] = [];
  let pendingSearch: Promise<unknown> = Promise.resolve();

  return {
    async add(input: QueryHistoryQuery): Promise<boolean> {
      const prefs = getPreferences();
      if (!transport || !prefs.enableQueryHistory || !prefs.enableMyQueries) {
        return false;
      }
      const query = historyQuerySchema.parse(input);
      const timestamp = String(query._lastExecuted.getTime()).padStart(13, '0');
      const record = encodeQueryHistory(
        query,
        prefs.queryHistoryKeepValues,
        formatValue
      );
      if (byteLength(record) > MAX_QUERY_HISTORY_BYTES) {
        throw new QueryTooLargeError();
      }
      return transport.add(
        `${timestamp}-${query._id}`,
        record,
        prefs.queryHistoryKeepValues
      );
    },

    search(
      text: string,
      options: SearchOptions = {}
    ): Promise<ArchivedQuery[]> {
      const result = pendingSearch.then(async () => {
        if (!transport) {
          return [];
        }
        const snapshot = await transport.snapshot(revision);
        if (snapshot) {
          revision = snapshot.revision;
          index = await buildIndex(snapshot.records);
        }
        const words = text.trim().toLowerCase().split(/\s+/);
        const offset = Math.max(0, options.offset ?? 0);
        const limit = Math.min(options.limit ?? 50, 5_001);
        const matches: ArchivedQuery[] = [];
        const seen = new Set<string>();
        const labels = new Map<string | undefined, string>();
        let skipped = 0;
        for (const entry of index) {
          const { query, text } = entry;
          if (
            (options.namespace !== undefined &&
              options.namespace !== query._ns) ||
            (options.connectionId !== undefined &&
              options.connectionId !== query._connectionId)
          )
            continue;
          let label = labels.get(query._connectionId);
          if (label === undefined) {
            label =
              options.connectionLabel?.(query._connectionId).toLowerCase() ??
              '';
            labels.set(query._connectionId, label);
          }
          if (
            !words.every(
              (word) =>
                text.includes(word) ||
                label.includes(word) ||
                query._ns.toLowerCase().includes(word)
            )
          )
            continue;
          if (options.distinct && !entry.redacted) {
            const signature = JSON.stringify([
              query._connectionId,
              query._ns,
              query.skip,
              query.limit,
              query.maxTimeMS,
              entry.bson ?? entry.display,
            ]);
            if (seen.has(signature)) continue;
            seen.add(signature);
          }
          const record = decodeRecord(entry);
          if (!record || skipped++ < offset) continue;
          matches.push(record);
          if (matches.length >= limit) break;
        }
        return matches;
      });
      pendingSearch = result.catch(() => undefined);
      return result;
    },

    watchChanges(listener: () => void): () => void {
      return transport?.onSizeChanged(listener) ?? (() => undefined);
    },

    async canUse(query: QueryHistoryQuery): Promise<boolean> {
      const timestamp = String(query._lastExecuted.getTime()).padStart(13, '0');
      return transport?.has?.(`${timestamp}-${query._id}`, 'archive') ?? true;
    },

    async remove(query: QueryHistoryQuery): Promise<void> {
      const timestamp = String(query._lastExecuted.getTime()).padStart(13, '0');
      await transport?.remove(`${timestamp}-${query._id}`);
    },

    async clear(): Promise<void> {
      await transport?.clear();
      revision = undefined;
      index = [];
    },

    watchSize(
      listener: (size: number) => void,
      onError: () => void
    ): () => void {
      if (!transport) {
        listener(0);
        return () => {};
      }
      let active = true;
      let notified = false;
      const unsubscribe = transport.onSizeChanged((size) => {
        notified = true;
        listener(size);
      });
      void transport.size().then(
        (size) => {
          if (active && !notified) listener(size);
        },
        () => {
          if (active) onError();
        }
      );
      return () => {
        active = false;
        unsubscribe();
      };
    },
  };
}
