import type { DataService } from '@mongodb-js/compass-connections/provider';
import type { ObjectId, Document } from 'bson';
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

// Checks the BSON tag rather than the class, so values created by another copy of
// the bson package still take the batched lookup instead of one count per path.
function isObjectId(value: unknown): value is ObjectId {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_bsontype' in value &&
    value._bsontype === 'ObjectId'
  );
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

// Only ObjectId relationships use an "any match" rule. One indexed lookup
// can answer multiple paths while retaining which paths matched.
async function findMatchingObjectIds(
  dataService: DataService,
  ns: string,
  values: Document[],
  abortSignal?: AbortSignal
): Promise<Set<string> | undefined> {
  if (!values.length || !values.every(isObjectId)) {
    return;
  }
  try {
    const matches = await dataService.find(
      ns,
      { _id: { $in: values } },
      { projection: { _id: 1 }, hint: { _id: 1 }, maxTimeMS: 10_000 },
      { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
    );
    const ids = new Set<string>();
    for (const { _id } of matches) {
      if (!isObjectId(_id)) return;
      ids.add(_id.toHexString());
    }
    return ids;
  } catch {
    // Fall back to individual counts so one failed batch cannot hide other matches.
    abortSignal?.throwIfAborted();
    return;
  }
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
 * @param _sampleDocs
 * @param collections list of all collections that will be checked for matching
 * relationships
 * @param dataService dataService instance
 * @param abortSignal signal to cancel the inferring process
 * @param onError callback that will be called if inference fails with an error
 * @returns a list of confirmed relationships
 */
export async function inferForeignToLocalRelationshipsForCollection(
  foreignNamespace: string,
  foreignSchema: MongoDBJSONSchema,
  _sampleDocs: Document[],
  collections: { ns: string; schema: MongoDBJSONSchema; sample: Document[] }[],
  dataService: DataService,
  abortSignal?: AbortSignal,
  onError?: (err: any) => void
): Promise<Relationship['relationship'][]> {
  const idSchema = foreignSchema.properties?._id;
  if (!idSchema) {
    return [];
  }
  const indexes = await dataService
    .indexes(foreignNamespace, { full: false })
    .catch(() => {
      // If this fails for any reason, assume there are no indexes. DataService
      // will log the error, so we are not logging it here
      return [];
    });
  const hasIdIndex = indexes.some((definition) => {
    return (
      definition.fields.length === 1 && definition.fields[0].field === '_id'
    );
  });
  if (!hasIdIndex) {
    return [];
  }
  const candidates = collections.flatMap((local) => {
    if (local.ns === foreignNamespace) {
      return [];
    }
    return findPropertyPathsMatchingSchema(local.schema, idSchema).map(
      (path) => ({ local, path })
    );
  });
  const isObjectIdKey = idSchema.bsonType === 'objectId';
  // At most 1,600 ObjectIds in a lookup and 4 lookups (or 64 fallback counts) in
  // flight per collection.
  const batches = await mapWithLimit(
    chunk(candidates, 16),
    4,
    async (batch) => {
      abortSignal?.throwIfAborted();
      const samples = batch.map(({ local, path }) => {
        const values: Document[] = [];
        for (const doc of local.sample) {
          for (const value of getValuesFromPath(doc, path)) {
            if (value !== undefined && value !== null) values.push(value);
            if (values.length === 100) break;
          }
          if (values.length === 100) break;
        }
        return values;
      });
      const matches = isObjectIdKey
        ? await findMatchingObjectIds(
            dataService,
            foreignNamespace,
            samples.flat(),
            abortSignal
          )
        : undefined;
      const confirmed = await Promise.all(
        samples.map(async (values) => {
          if (!values.length) return false;
          if (matches) {
            return values.some(
              (value) => isObjectId(value) && matches.has(value.toHexString())
            );
          }
          try {
            const expectedCount = isObjectIdKey ? 1 : values.length;
            const filter: Document = { _id: { $in: values } };
            const count = await dataService.count(
              foreignNamespace,
              filter,
              { hint: { _id: 1 }, maxTimeMS: 10_000, limit: expectedCount },
              { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
            );
            return count === expectedCount;
          } catch (err) {
            onError?.(err);
            return false;
          }
        })
      );
      return batch.flatMap(
        ({ local, path }, i): Relationship['relationship'][] =>
          confirmed[i]
            ? [
                [
                  { ns: local.ns, fields: path, cardinality: 1 },
                  { ns: foreignNamespace, fields: ['_id'], cardinality: 1 },
                ],
              ]
            : []
      );
    }
  );
  return batches.flat();
}
