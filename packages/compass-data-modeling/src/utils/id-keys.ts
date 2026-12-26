import type { MongoDBJSONSchema } from '@mongodb-js/mongodb-schema';
import type { Document } from 'bson';

const ID_KEYS = [
  { name: '<ObjectId>', pattern: /^[0-9a-f]{24}$/i },
  {
    name: '<UUID>',
    pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  },
];

const idKeyNames = new Set(ID_KEYS.map(({ name }) => name));

const getIdKeyName = (key: string) =>
  ID_KEYS.find(({ pattern }) => pattern.test(key))?.name;

function isPlainObject(value: unknown): value is Document {
  return (
    typeof value === 'object' &&
    value !== null &&
    !('_bsontype' in value) &&
    Object.prototype.toString.call(value) === '[object Object]'
  );
}

/**
 * Collections with ids as field names have thousands of fields that all mean the
 * same. Collects their values in one array below a common name, so that they are
 * analyzed as one field. `restoreFoldedIdKeys` removes the array from the schema.
 */
export function foldIdKeys<T>(value: T): T;
export function foldIdKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => foldIdKeys(item));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  const entries: [string, unknown][] = [];
  const folded = new Map<string, unknown[]>();
  for (const [key, item] of Object.entries(value)) {
    const name = getIdKeyName(key);
    const values = name && folded.get(name);
    if (values) {
      values.push(foldIdKeys(item));
    } else if (name) {
      const first = [foldIdKeys(item)];
      folded.set(name, first);
      entries.push([name, first]);
    } else {
      entries.push([key, foldIdKeys(item)]);
    }
  }
  return Object.fromEntries(entries);
}

export function restoreFoldedIdKeys(
  schema: MongoDBJSONSchema
): MongoDBJSONSchema {
  const { anyOf, items, properties } = schema;
  return {
    ...schema,
    ...(anyOf && { anyOf: anyOf.map(restoreFoldedIdKeys) }),
    ...(items && {
      items: Array.isArray(items)
        ? items.map(restoreFoldedIdKeys)
        : restoreFoldedIdKeys(items),
    }),
    ...(properties && {
      properties: Object.fromEntries(
        Object.entries(properties).map(([key, property]) => {
          const restored = restoreFoldedIdKeys(property);
          if (!idKeyNames.has(key) || !restored.items) {
            return [key, restored];
          }
          return [
            key,
            Array.isArray(restored.items)
              ? { anyOf: restored.items }
              : restored.items,
          ];
        })
      ),
    }),
  };
}
