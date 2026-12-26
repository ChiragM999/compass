import { BSONRegExp, BSONSymbol, Code, DBRef, Double, EJSON } from 'bson';
import { isPlainObject } from 'lodash';
import type { Document } from '@mongodb-js/hadron-document';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import { findBSONUndefinedPath, sameBSON } from '../stores/document-conflict';

const EJSON_SHELL_EQUIVALENTS = new Map([
  ['$oid', 'ObjectId()'],
  ['$symbol', 'BSONSymbol()'],
  // Shell would show the regular number. Here we go strict,
  // although shell in a stricter mode would likely be Int32()
  ['$numberInt', 'NumberInt()'],
  ['$numberLong', 'Long()'],
  // Shell would show just the number itself.
  ['$numberDouble', 'Double()'],
  // Shell would show this as `Decimal128()`
  ['$numberDecimal', 'Decimal128()'],
  ['$binary', 'Binary()'],
  ['$code', 'Code()'],
  ['$timestamp', 'Timestamp()'],
  // Shell would show this in the /pattern/ format.
  ['$regularExpression', 'RegExp()'],
  ['$date', 'ISODate()'],
  ['$minKey', 'MinKey()'],
  ['$maxKey', 'MaxKey()'],
]);

function* allKeys(doc: unknown): Iterable<string> {
  if (
    typeof doc !== 'object' ||
    !doc ||
    ('_bsontype' in doc && doc._bsontype)
  ) {
    return;
  }
  if (Array.isArray(doc)) {
    for (const item of doc) yield* allKeys(item);
    return;
  }
  for (const [key, value] of Object.entries(doc)) {
    yield key;
    yield* allKeys(value);
  }
}

/**
 * Find the first key that indicates the parsed document was meant to be
 * Extended JSON rather than shell syntax, along with the shell syntax that
 * would express the same value.
 *
 * Only keys from the fixed list above are ever returned, so no text from the
 * document itself ends up being rendered.
 */
export function getAccidentalEJSONKey(
  parsed: unknown
): { key: string; shellEquivalent: string } | null {
  for (const key of allKeys(parsed)) {
    const shellEquivalent = EJSON_SHELL_EQUIVALENTS.get(key);
    if (shellEquivalent) return { key, shellEquivalent };
  }
  return null;
}

/**
 * Rewrite the Extended JSON in an already parsed document as shell syntax,
 * keeping the BSON types intact.
 *
 * The round trip goes through Extended JSON rather than `EJSON.deserialize`,
 * which is implemented as `EJSON.parse(JSON.stringify(doc))`: plain
 * `JSON.stringify` calls `toJSON()` on anything that already parsed as a BSON
 * value, so in a document that mixes the two syntaxes an `ObjectId` would
 * degrade to its hex string, a `Date` to an ISO string, a `Long` to
 * `{ high, low, unsigned }`, and a `Timestamp` would throw outright.
 *
 * Throws if the document contains Extended JSON that cannot be deserialized,
 * for example `{ "$oid": "not-a-valid-object-id" }`.
 */
export function convertEJSONToShellSyntax(parsed: unknown): string {
  const field = findBSONUndefinedPath(parsed, '', true);
  if (field !== undefined)
    throw new Error(`${BSON_UNDEFINED_ERROR} Field: ${field}.`);
  const converted = toWriteShellText(
    EJSON.parse(EJSON.stringify(parsed, { relaxed: false }), {
      relaxed: false,
    })
  );
  if (converted === undefined) {
    throw new Error('The converted document could not be serialized.');
  }
  return converted;
}

const JSON_DOCUMENT_EDIT_ERROR =
  'Compass cannot preserve this document in JSON. This document can only be edited in the List view.';

const jsonEditRestrictions = new WeakMap<object, string | undefined>();

function isPlainDocument(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

function hasLiteralDollarKey(value: unknown): boolean {
  if (value instanceof Code) return hasLiteralDollarKey(value.scope);
  if (value instanceof DBRef) return hasLiteralDollarKey(value.fields);
  if (Array.isArray(value)) return value.some(hasLiteralDollarKey);
  return (
    isPlainDocument(value) &&
    Object.entries(value).some(
      ([key, child]) => key.startsWith('$') || hasLiteralDollarKey(child)
    )
  );
}

function preservesJSONContainers(original: unknown, parsed: unknown): boolean {
  if (original instanceof Code && parsed instanceof Code) {
    return preservesJSONContainers(original.scope, parsed.scope);
  }
  if (original instanceof DBRef && parsed instanceof DBRef) {
    return preservesJSONContainers(original.fields, parsed.fields);
  }
  if (Array.isArray(original)) {
    return (
      Array.isArray(parsed) &&
      original.length === parsed.length &&
      original.every((child, index) =>
        preservesJSONContainers(child, parsed[index])
      )
    );
  }
  if (!isPlainDocument(original)) return true;
  return (
    isPlainDocument(parsed) &&
    Object.entries(original).every(
      ([key, child]) =>
        Object.hasOwn(parsed, key) &&
        preservesJSONContainers(child, parsed[key])
    )
  );
}

export function getJSONDocumentEditRestriction(
  doc: Document
): string | undefined {
  const original = doc.doc;
  if (!jsonEditRestrictions.has(original)) {
    let restriction: string | undefined;
    if (hasLiteralDollarKey(original)) {
      try {
        const parsed: unknown = EJSON.parse(doc.toEJSON('original'), {
          relaxed: false,
        });
        if (!preservesJSONContainers(original, parsed))
          restriction = JSON_DOCUMENT_EDIT_ERROR;
      } catch {
        restriction = JSON_DOCUMENT_EDIT_ERROR;
      }
    }
    jsonEditRestrictions.set(original, restriction);
  }
  return jsonEditRestrictions.get(original);
}

export const BSON_UNDEFINED_ERROR =
  'Compass cannot save BSON undefined values without changing them. Remove those values before saving.';

function requiresExtendedJSON(value: unknown): boolean {
  if (value instanceof BSONRegExp || value instanceof BSONSymbol) return true;
  if (value instanceof Double) return Object.is(value.valueOf(), -0);
  if (value instanceof Code) return requiresExtendedJSON(value.scope);
  if (value instanceof DBRef) return requiresExtendedJSON(value.fields);
  if (Array.isArray(value)) return value.some(requiresExtendedJSON);
  return (
    isPlainDocument(value) && Object.values(value).some(requiresExtendedJSON)
  );
}

export const EXTENDED_JSON_HEADER = '/* Extended JSON */';
export const EXTENDED_JSON_ERROR =
  'Compass cannot convert this value to Extended JSON without changing it.';

export function toWriteShellText(value: unknown): string | undefined {
  const undefinedPath = findBSONUndefinedPath(value);
  if (undefinedPath === undefined && !requiresExtendedJSON(value))
    return toJSString(value);

  const text = EJSON.stringify(value, null, 2, { relaxed: false });
  if (undefinedPath !== undefined) {
    return `${EXTENDED_JSON_HEADER}\n// ${BSON_UNDEFINED_ERROR} Field: ${undefinedPath}.\n${text}`;
  }
  try {
    if (sameBSON(value, EJSON.parse(text, { relaxed: false }))) {
      return `${EXTENDED_JSON_HEADER}\n${text}`;
    }
  } catch {
    // The original document may contain literal keys reserved by Extended JSON.
  }
  return `${EXTENDED_JSON_HEADER}\n// ${EXTENDED_JSON_ERROR}\n${text}`;
}
