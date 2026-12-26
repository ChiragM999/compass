import { Binary, BSON, BSONRegExp, EJSON } from 'bson';
import { isDocument, mapValues, simplifyNumbers } from './bson-values';

export const EXACT_KEY = '_compassFavoriteBson';
export const bsonFields = [
  'filter',
  'project',
  'sort',
  'collation',
  'hint',
  'update',
] as const;

type Values = Record<string, unknown>;

function pickBsonFields(content: Values): Values {
  return Object.fromEntries(
    bsonFields
      .filter((key) => content[key] !== undefined && content[key] !== null)
      .map((key) => [key, content[key]])
  );
}

function toBase64(values: Values): string {
  const withFlags = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      // BSON.serialize drops the `s` flag of a RegExp
      mapValues(value, (item) =>
        item instanceof RegExp ? new BSONRegExp(item.source, item.flags) : item
      ),
    ])
  );
  // The driver sends `undefined` as null. Leaving it out would widen a filter.
  return new Binary(
    BSON.serialize(withFlags, { ignoreUndefined: false })
  ).toString('base64');
}

export function decodeExactValues(encoded: string): Values {
  const values = BSON.deserialize(Binary.createFromBase64(encoded).value(), {
    promoteValues: false,
    bsonRegExp: true,
  });
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, simplifyNumbers(value)])
  );
}

/**
 * Returns undefined when the values would come back as a different query.
 */
export function encodeExactValues(values: Values): string | undefined {
  try {
    const encoded = toBase64(values);
    return toBase64(decodeExactValues(encoded)) === encoded
      ? encoded
      : undefined;
  } catch {
    return undefined;
  }
}

export function hasExactValues(content: Values): boolean {
  return encodeExactValues(pickBsonFields(content)) !== undefined;
}

export function serializeExactQuery(content: unknown): string {
  if (!isDocument(content)) return EJSON.stringify(content, undefined, 2);
  // EJSON writes undefined as null, which the schema rejects for some fields.
  const readable = Object.fromEntries(
    Object.entries(content).filter(([, value]) => value !== undefined)
  );
  const encoded = encodeExactValues(pickBsonFields(content));
  // Other Compass versions read the relaxed EJSON and drop the unknown key.
  return EJSON.stringify(
    encoded === undefined
      ? readable
      : { ...readable, ...decodeExactValues(encoded), [EXACT_KEY]: encoded },
    undefined,
    2
  );
}

export function deserializeExactQuery(content: string): unknown {
  const raw: unknown = JSON.parse(content);
  if (!isDocument(raw) || typeof raw[EXACT_KEY] !== 'string') {
    return EJSON.parse(content);
  }
  const { [EXACT_KEY]: encoded, ...readable } = raw;
  const query: unknown = EJSON.deserialize(readable);
  if (typeof encoded !== 'string' || !isDocument(query)) return query;
  try {
    const values = decodeExactValues(encoded);
    // The readable fields win when something else changed them.
    return JSON.stringify(EJSON.serialize(pickBsonFields(values))) ===
      JSON.stringify(pickBsonFields(readable))
      ? { ...query, ...values }
      : query;
  } catch {
    return query;
  }
}
