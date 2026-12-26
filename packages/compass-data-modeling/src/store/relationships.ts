import type { DataService } from '@mongodb-js/compass-connections/provider';
import { Binary, BSONValue, EJSON, type Document } from 'bson';
import { chunk, isEqual } from 'lodash';
import type { MongoDBJSONSchema } from '@mongodb-js/mongodb-schema';
import type { Relationship } from '../services/data-model-storage';

/**
 * A very simplistic depth-first traversing function that only handles a subset
 * of real JSON schema keywords that is applicable to our MongoDB JSON schema
 * format.
 *
 * Types are unwrapped: every bson type is treated as its own item to visit.
 *
 * Array items will have the same path as the array itself, mimicking how the
 * paths would look like in mongodb query.
 *
 * @internal exported only for testing purposes
 */
export function* traverseMongoDBJSONSchema(
  schema: MongoDBJSONSchema,
  path: string[] = [],
  isArrayItem = false
): Iterable<{
  schema: MongoDBJSONSchema;
  path: string[];
  isArrayItem: boolean;
}> {
  if (schema.anyOf) {
    for (const s of schema.anyOf) {
      yield* traverseMongoDBJSONSchema(s, path);
    }
    return;
  }

  if (Array.isArray(schema.bsonType)) {
    for (const t of schema.bsonType) {
      yield* traverseMongoDBJSONSchema({ ...schema, bsonType: t }, path);
    }
    return;
  }

  yield { schema, path, isArrayItem };

  if (schema.items) {
    for (const s of Array.isArray(schema.items)
      ? schema.items
      : [schema.items]) {
      yield* traverseMongoDBJSONSchema(s, path, true);
    }
    return;
  }

  if (schema.properties) {
    for (const [key, s] of Object.entries(schema.properties)) {
      yield* traverseMongoDBJSONSchema(s, [...path, key]);
    }
  }
}

/**
 * @internal exported only for testing purposes
 */
export function findPropertyPathsMatchingSchema(
  schema: MongoDBJSONSchema,
  schemaToMatch: MongoDBJSONSchema
): string[][] {
  const properties: string[][] = [];
  for (const { schema: s, path } of traverseMongoDBJSONSchema(schema)) {
    if (s.bsonType === schemaToMatch.bsonType && isEqual(s, schemaToMatch)) {
      properties.push(path);
    }
  }
  return properties;
}

/**
 * @internal exported only for testing purposes
 */
export function getValuesFromPath(doc: Document, path: string[]): Document[] {
  const [currentPath, ...restPath] = path;
  // We're at the end of the path, return current doc
  if (!currentPath) {
    return [doc];
  }
  // Path doesn't exist in this document
  if (doc === null || typeof doc !== 'object' || !(currentPath in doc)) {
    return [];
  }
  const slice = doc[currentPath];
  // For arrays, recursively pick up all the values for provided path
  if (Array.isArray(slice)) {
    return slice.flatMap((item) => {
      return getValuesFromPath(item, restPath);
    });
  }
  // Otherwise just continue moving forward through the path
  return getValuesFromPath(slice, restPath);
}

// Equal for values that MongoDB finds equal as an _id, also when one of them was
// turned into a JavaScript number
function getLookupKey(value: unknown): string {
  if (typeof value === 'string') return `string ${value}`;
  const type =
    typeof value === 'object' && value !== null && '_bsontype' in value
      ? String(value._bsontype)
      : typeof value;
  if (type === 'ObjectId') return String(value);
  // Numbers above 2^53 stay a Long and would lose digits as a number
  if (type === 'Long') return `number ${String(value)}`;
  return ['number', 'Int32', 'Double'].includes(type)
    ? `number ${Number(String(value))}`
    : EJSON.stringify(value, { relaxed: false });
}

/**
 * Maps items with at most `limit` calls in flight and keeps the result order.
 * A new call starts as soon as one finishes, so one slow lookup does not hold up
 * a whole batch. After the first failure no further calls start.
 */
export async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

type SampleValues = {
  path: string[];
  schema: MongoDBJSONSchema;
  values: Document[];
};

export type AnalyzedSample = {
  ns: string;
  schema: MongoDBJSONSchema;
  sampleValues: SampleValues[];
};

type RelationshipCandidate = { ns: string; path: string[]; values: Document[] };

type Lookup = { value: Document; candidates: RelationshipCandidate[] };

export type RelationshipCandidates = {
  idSchema: MongoDBJSONSchema;
  candidates: RelationshipCandidate[];
  // Every sampled value once
  lookups: Map<string, Lookup>;
  // The part of them that is looked up first in collections too large to read
  // their ids
  probes: Map<string, Lookup>;
}[];

const MAX_VALUES_PER_PATH = 100;

const MAX_PROBES_PER_PATH = 20;

const MAX_IDS_PER_QUERY = 1_600;

const SMALL_COLLECTION_SIZE = 2_000;

const BSON_LOOKUP_TYPES = new Map([
  ['ObjectId', 'objectId'],
  ['Double', 'double'],
  ['Int32', 'int'],
  ['Long', 'long'],
  ['Decimal128', 'decimal'],
  ['Timestamp', 'timestamp'],
]);

function getLookupType(value: unknown): string | undefined {
  if (typeof value === 'string')
    return value.length <= 1_000 ? 'string' : undefined;
  if (typeof value === 'number') return 'double';
  if (typeof value === 'boolean') return 'bool';
  if (value instanceof Date) return 'date';
  if (value instanceof Binary) {
    return value.sub_type === Binary.SUBTYPE_UUID ||
      value.sub_type === Binary.SUBTYPE_UUID_OLD
      ? 'binData'
      : undefined;
  }
  if (value instanceof BSONValue) return BSON_LOOKUP_TYPES.get(value._bsontype);
}

export function collectSampleValues(
  sample: Document[],
  schema: MongoDBJSONSchema
): SampleValues[] {
  const values = new RelationshipSampleValues();
  values.add(sample, schema);
  return values.forSchema(schema);
}

export class RelationshipSampleValues {
  private readonly values = new Map<
    string,
    Map<string, Map<string, Document>>
  >();

  add(sample: Document[], schema: MongoDBJSONSchema) {
    const paths = new Map<
      string,
      { path: string[]; types: Map<string, Map<string, Document>> }
    >();
    for (const {
      path,
      schema: { bsonType },
    } of traverseMongoDBJSONSchema(schema)) {
      if (
        !path.length ||
        typeof bsonType !== 'string' ||
        bsonType === 'object' ||
        bsonType === 'array'
      )
        continue;
      const key = JSON.stringify(path);
      const stored =
        this.values.get(key) ?? new Map<string, Map<string, Document>>();
      const matching = stored.get(bsonType) ?? new Map<string, Document>();
      if (matching.size >= MAX_VALUES_PER_PATH) continue;
      stored.set(bsonType, matching);
      this.values.set(key, stored);
      const pending = paths.get(key) ?? {
        path,
        types: new Map<string, Map<string, Document>>(),
      };
      pending.types.set(bsonType, matching);
      paths.set(key, pending);
    }
    for (const { path, types } of paths.values()) {
      for (const doc of sample) {
        for (const value of getValuesFromPath(doc, path)) {
          const type = getLookupType(value);
          if (!type) continue;
          const values = types.get(type);
          if (!values) continue;
          values.set(getLookupKey(value), value);
          if (values.size >= MAX_VALUES_PER_PATH) types.delete(type);
        }
        if (!types.size) break;
      }
    }
  }

  forSchema(schema: MongoDBJSONSchema): SampleValues[] {
    const result: SampleValues[] = [];
    for (const field of traverseMongoDBJSONSchema(schema)) {
      const type = field.schema.bsonType;
      if (typeof type !== 'string') continue;
      const values = this.values.get(JSON.stringify(field.path))?.get(type);
      if (values?.size)
        result.push({
          path: field.path,
          schema: field.schema,
          values: [...values.values()],
        });
    }
    return result;
  }
}

/**
 * Finds the fields that could point to another collection, once for every
 * distinct type of _id instead of once for every collection.
 */
export async function collectRelationshipCandidates(
  collections: AnalyzedSample[],
  abortSignal?: AbortSignal,
  progress?: {
    start: (ns: string) => AbortSignal;
    end: (ns: string) => void;
  }
): Promise<RelationshipCandidates> {
  const result: RelationshipCandidates = [];
  for (const { schema } of collections) {
    const idSchema = schema.properties?._id;
    if (
      idSchema &&
      !result.some((entry) => isEqual(entry.idSchema, idSchema))
    ) {
      result.push({
        idSchema,
        candidates: [],
        lookups: new Map(),
        probes: new Map(),
      });
    }
  }
  for (const collection of collections) {
    abortSignal?.throwIfAborted();
    const { ns, sampleValues } = collection;
    const signal = progress?.start(ns) ?? abortSignal;
    // Give the window a turn between collections so Skip can interrupt queued work.
    await new Promise((resolve) => setTimeout(resolve));
    abortSignal?.throwIfAborted();
    if (!signal?.aborted) {
      for (const { path, schema, values } of sampleValues) {
        for (const { idSchema, candidates } of result) {
          if (isEqual(schema, idSchema)) candidates.push({ ns, path, values });
        }
      }
    }
    collection.sampleValues = [];
    progress?.end(ns);
  }
  let processed = 0;
  for (const { idSchema, candidates, lookups, probes } of result) {
    for (const candidate of candidates) {
      if (++processed % 128 === 0) {
        await new Promise((resolve) => setTimeout(resolve));
        abortSignal?.throwIfAborted();
      }
      // Any ObjectId that is found confirms a field. Other types need all values
      // to be found, so when the first one is missing the rest does not matter
      const step =
        idSchema.bsonType === 'objectId'
          ? Math.ceil(candidate.values.length / MAX_PROBES_PER_PATH)
          : candidate.values.length;
      candidate.values.forEach((value, i) => {
        const key = getLookupKey(value);
        let lookup = lookups.get(key);
        if (!lookup) {
          lookup = { value, candidates: [] };
          lookups.set(key, lookup);
        }
        lookup.candidates.push(candidate);
        if (i % step === 0) probes.set(key, lookup);
      });
    }
  }
  return result;
}

/**
 * A function that is given a starting collection and a list of other
 * collections in the database returns a list of identified relationships in the
 * database using the following algorighm:
 *
 * For a collection (assumed foreign)
 *   - If collection doesn’t have an index on _id field, return
 *   - For each collection (assumed local)
 *       > If collection name equals the foreign collection name, continue to
 *         the next collection
 *       > For every field in local collection
 *           + If field type matches foreign collection _id type
 *               * Pick sample values for the field from provided samples
 *               * Run a count against foreign collection querying by sample
 *                 values for _id field
 *               * If the returned count equals the amount of sample values,
 *                 return relationship
 *
 * @param foreignNamespace collection that is assumed "foreign" in the
 * relationship
 * @param foreignSchema schema of the "foreign" collection
 * @param relationshipCandidates fields of all collections that will be checked
 * for matching relationships
 * @param dataService dataService instance
 * @param abortSignal signal to cancel the inferring process
 * @param onError callback that will be called if inference fails with an error
 * @returns a list of confirmed relationships
 */
export async function inferForeignToLocalRelationshipsForCollection(
  foreignNamespace: string,
  foreignSchema: MongoDBJSONSchema,
  relationshipCandidates: RelationshipCandidates,
  dataService: Pick<DataService, 'count' | 'find'> & {
    indexes: (
      ...args: Parameters<DataService['indexes']>
    ) => Promise<{ fields: { field: string }[] }[]>;
  },
  abortSignal?: AbortSignal,
  onError?: (err: unknown, operation: 'indexes' | 'lookup') => void,
  maxTimeMS = 60_000
): Promise<Relationship['relationship'][]> {
  const idSchema = foreignSchema.properties?._id;
  const entry = relationshipCandidates.find((entry) =>
    isEqual(entry.idSchema, idSchema)
  );
  if (!idSchema || !entry?.candidates.length) {
    return [];
  }
  const indexes = await dataService
    .indexes(foreignNamespace, { full: false, maxTimeMS }, { abortSignal })
    .catch((err: unknown) => {
      onError?.(err, 'indexes');
      return [];
    });
  abortSignal?.throwIfAborted();
  const hasIdIndex = indexes.some((definition) => {
    return (
      definition.fields.length === 1 && definition.fields[0].field === '_id'
    );
  });
  if (!hasIdIndex) {
    return [];
  }
  const isObjectIdKey = idSchema.bsonType === 'objectId';
  const isOther = ({ ns }: RelationshipCandidate) => ns !== foreignNamespace;
  const confirmed = new Set<RelationshipCandidate>();
  // Fields with all their values checked in a query of their own
  const counted = new Set<RelationshipCandidate>();

  const checkWithCount = async (candidate: RelationshipCandidate) => {
    abortSignal?.throwIfAborted();
    if (confirmed.has(candidate) || counted.has(candidate)) return;
    counted.add(candidate);
    try {
      const expectedCount = isObjectIdKey ? 1 : candidate.values.length;
      const filter: Document = { _id: { $in: candidate.values } };
      const count = await dataService.count(
        foreignNamespace,
        filter,
        { hint: { _id: 1 }, maxTimeMS: 10_000, limit: expectedCount },
        { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
      );
      if (count === expectedCount) confirmed.add(candidate);
    } catch (err) {
      onError?.(err, 'lookup');
    }
  };

  const toResult = () =>
    entry.candidates
      .filter((candidate) => isOther(candidate) && confirmed.has(candidate))
      .map(({ ns, path }): Relationship['relationship'] => [
        { ns, fields: path, cardinality: 1 },
        { ns: foreignNamespace, fields: ['_id'], cardinality: 1 },
      ]);

  // Other types have only one probe per field, and the collation of the collection
  // can make different texts equal, which only the server knows
  if (isObjectIdKey && entry.lookups.size > MAX_IDS_PER_QUERY) {
    // Most collections are small: reading their ids is one query instead of many
    const ids = await dataService
      .find(
        foreignNamespace,
        {},
        {
          projection: { _id: 1 },
          hint: { _id: 1 },
          limit: SMALL_COLLECTION_SIZE + 1,
          maxTimeMS: 10_000,
        },
        { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
      )
      .catch(() => undefined);
    abortSignal?.throwIfAborted();
    if (ids && ids.length <= SMALL_COLLECTION_SIZE) {
      for (const { _id } of ids) {
        const lookup = entry.lookups.get(getLookupKey(_id));
        for (const candidate of lookup?.candidates ?? []) {
          confirmed.add(candidate);
        }
      }
      return toResult();
    }
  }

  // One indexed lookup answers for all fields its values were found in
  const checkBatch = async (batch: [string, Lookup][]) => {
    abortSignal?.throwIfAborted();
    const byKey = new Map(batch);
    let found: Lookup[];
    try {
      const filter: Document = {
        _id: { $in: batch.map(([, { value }]) => value) },
      };
      const matches = await dataService.find(
        foreignNamespace,
        filter,
        { projection: { _id: 1 }, hint: { _id: 1 }, maxTimeMS: 10_000 },
        { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
      );
      const lookupsOfMatches = matches.map(({ _id }) =>
        byKey.get(getLookupKey(_id))
      );
      found = lookupsOfMatches.filter((lookup) => lookup !== undefined);
      // With a collation the _id can differ from the value that found it
      if (found.length !== matches.length) found = [...byKey.values()];
      else if (isObjectIdKey) {
        for (const { candidates } of found) {
          for (const candidate of candidates) confirmed.add(candidate);
        }
        return;
      }
    } catch {
      // One failed lookup must not hide the matches of all its fields
      abortSignal?.throwIfAborted();
      found = [...byKey.values()];
    }
    await mapWithLimit(
      [...new Set(found.flatMap(({ candidates }) => candidates))].filter(
        isOther
      ),
      16,
      checkWithCount
    );
  };
  const isOpen = (candidate: RelationshipCandidate) =>
    isOther(candidate) && !confirmed.has(candidate) && !counted.has(candidate);
  const checkLookups = async (
    lookups: Map<string, Lookup>,
    alreadyChecked?: Map<string, Lookup>
  ) => {
    const open: [string, Lookup][] = [];
    for (const [key, lookup] of lookups) {
      if (!alreadyChecked?.has(key) && lookup.candidates.some(isOpen))
        open.push([key, lookup]);
    }
    await mapWithLimit(chunk(open, MAX_IDS_PER_QUERY), 4, checkBatch);
  };

  if (!isObjectIdKey) {
    await checkLookups(entry.probes);
  } else if (entry.lookups.size <= MAX_IDS_PER_QUERY) {
    await checkLookups(entry.lookups);
  } else {
    await checkLookups(entry.probes);
    // One of the other ids can still confirm a field without a hit so far
    await checkLookups(entry.lookups, entry.probes);
  }

  return toResult();
}
