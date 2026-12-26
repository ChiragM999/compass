import {
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
  Decimal128,
  Double,
  Int32,
  Long,
  calculateObjectSize,
  serialize,
} from 'bson';
import { isEqual, isPlainObject } from 'lodash';
import type { Document } from '@mongodb-js/hadron-document';

type Path = ReturnType<Document['getUpdatePaths']>[number];
type BSONObject = Record<string, unknown>;
const missing = Symbol('missing');

function isPlainDocument(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

export class ArrayElementChangedError extends Error {
  constructor() {
    super(
      'This list changed in the database. Reload the document and edit again.'
    );
  }
}

export function findBSONUndefinedPath(
  value: unknown,
  path = '',
  extendedJSON = false
): string | undefined {
  if (
    value === undefined ||
    (extendedJSON && isPlainDocument(value) && value.$undefined)
  )
    return path || 'document';
  if (value instanceof Code)
    return findBSONUndefinedPath(value.scope, `${path}.$scope`);
  if (value instanceof DBRef) return findBSONUndefinedPath(value.fields, path);
  if (!Array.isArray(value) && !isPlainDocument(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const name = Array.isArray(value)
      ? `${path}[${key}]`
      : /^[\w-]+$/.test(key)
        ? path
          ? `${path}.${key}`
          : key
        : `${path}[${JSON.stringify(key)}]`;
    const found = findBSONUndefinedPath(child, name, extendedJSON);
    if (found !== undefined) return found;
  }
}

export function containsBSONUndefined(value: unknown): boolean {
  return findBSONUndefinedPath(value) !== undefined;
}

function undefinedFields(value: unknown): unknown {
  if (value instanceof Code) return undefinedFields(value.scope);
  if (value instanceof DBRef) return undefinedFields(value.fields);
  if (!Array.isArray(value) && !isPlainDocument(value)) return;
  const entries = Object.entries(value).flatMap(([key, value]) => {
    if (value === undefined) return [[key, true]];
    const children = undefinedFields(value);
    return children === undefined ? [] : [[key, children]];
  });
  if (entries.length) return entries;
}

export function sameBSON(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    left === missing ||
    right === missing ||
    left === undefined ||
    right === undefined
  )
    return false;
  const bytes = serialize({ value: left });
  const other = serialize({ value: right });
  if (
    bytes.length !== other.length ||
    !bytes.every((value, index) => value === other[index])
  )
    return false;
  return isEqual(undefinedFields(left), undefinedFields(right));
}

function own(value: unknown, key: string): unknown {
  if (value && typeof value === 'object' && Object.hasOwn(value, key)) {
    return Reflect.get(value, key);
  }
  return missing;
}

function getValue(document: BSONObject, path: Path): unknown {
  return path.reduce<unknown>((value, { key }) => own(value, key), document);
}

function fieldName(path: Path): string {
  return path.reduce(
    (name, { key, isArrayIndex }) =>
      isArrayIndex
        ? `${name}[${key}]`
        : /^[\w-]+$/.test(key)
          ? name
            ? `${name}.${key}`
            : key
          : `${name}[${JSON.stringify(key)}]`,
    ''
  );
}

function retainedFields(
  original: unknown,
  current: unknown,
  writes: Path[],
  prefix: Path = []
): string[] {
  if (isEqual(original, current) || writes.some((path) => path.length === 0)) {
    return [];
  }
  const isArrayIndex = Array.isArray(current);
  if (
    ((isArrayIndex && Array.isArray(original)) ||
      (isPlainObject(original) && isPlainObject(current))) &&
    original &&
    current &&
    typeof original === 'object' &&
    typeof current === 'object'
  ) {
    return [
      ...new Set([...Object.keys(original), ...Object.keys(current)]),
    ].flatMap((key) =>
      retainedFields(
        own(original, key),
        own(current, key),
        writes
          .filter((path) => path[0].key === key)
          .map((path) => path.slice(1)),
        [...prefix, { key, isArrayIndex }]
      )
    );
  }
  return prefix.length ? [fieldName(prefix)] : [];
}

function project(document: BSONObject, paths: Path[]): BSONObject {
  return Object.fromEntries(
    paths.flatMap((path) => {
      const value = getValue(document, path);
      return value === missing ? [] : [[fieldName(path), value]];
    })
  );
}

export function projectConflict(
  original: BSONObject,
  current: BSONObject,
  edited: BSONObject,
  paths: Path[]
) {
  const arrayElements = new Map<string, Path>();
  for (const path of paths) {
    const index = path.findIndex(({ isArrayIndex }) => isArrayIndex);
    if (index === -1) continue;
    const element = path.slice(0, index + 1);
    const name = fieldName(element);
    arrayElements.set(name, element);
  }
  return {
    reviewedElements: project(current, [...arrayElements.values()]),
    before: project(current, paths),
    after: project(edited, paths),
    retained: retainedFields(original, current, paths),
  };
}

function listPath(path: Path, original: BSONObject): Path | undefined {
  const index = path.findIndex(({ isArrayIndex }) => isArrayIndex);
  if (index !== -1) return path.slice(0, index);
  if (Array.isArray(getValue(original, path))) return path;
}

export function listChanged(original: unknown, current: unknown): boolean {
  if (Array.isArray(original) || Array.isArray(current)) {
    return !sameBSON(original, current);
  }
  if (isPlainDocument(original) || isPlainDocument(current)) {
    const fields = new Set([
      ...Object.keys(isPlainDocument(original) ? original : {}),
      ...Object.keys(isPlainDocument(current) ? current : {}),
    ]);
    return [...fields].some((key) =>
      listChanged(own(original, key), own(current, key))
    );
  }
  return false;
}

export function changedList(
  original: BSONObject,
  current: BSONObject,
  paths: Path[]
): boolean {
  return paths.some((path) => {
    const list = listPath(path, original);
    if (list)
      return !sameBSON(getValue(original, list), getValue(current, list));
    return listChanged(getValue(original, path), getValue(current, path));
  });
}

const NUMBER_TYPES = new Set(['int', 'long', 'double', 'decimal']);

function scalarType(value: unknown): string | undefined {
  if (value instanceof Int32) return 'int';
  if (value instanceof Double) return 'double';
  if (value instanceof Decimal128) return 'decimal';
  if (
    typeof value === 'bigint' ||
    (value instanceof Long && value._bsontype === 'Long')
  )
    return 'long';
  if (typeof value === 'number') {
    return !Object.is(value, -0) &&
      Number.isInteger(value) &&
      value >= -0x80000000 &&
      value <= 0x7fffffff
      ? 'int'
      : 'double';
  }
  if (value instanceof BSONSymbol) return 'symbol';
  if (typeof value === 'string') return 'string';
  if (value === null) return 'null';
}

/**
 * JavaScript enumerates array-index keys first, regardless of BSON field order.
 */
export function hasUnknownFieldOrder(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasUnknownFieldOrder);
  if (!isPlainDocument(value)) return false;
  const keys = Object.keys(value);
  return (
    (keys.length > 1 &&
      keys.some((key) => /^(0|[1-9]\d*)$/.test(key) && +key < 0xffffffff)) ||
    Object.values(value).some(hasUnknownFieldOrder)
  );
}

function canUseEquality(value: unknown): boolean {
  if (
    value === undefined ||
    value instanceof BSONRegExp ||
    value instanceof RegExp ||
    value instanceof Code ||
    value instanceof DBRef
  )
    return false;
  if (Array.isArray(value)) return value.every(canUseEquality);
  return !isPlainDocument(value) || Object.values(value).every(canUseEquality);
}

function canCompareOnServer(value: unknown): boolean {
  return canUseEquality(value) && !hasUnknownFieldOrder(value);
}

// Every condition walks through the whole document once.
const MAX_NUMBER_TYPES = 30;

function addNumberTypes(
  value: unknown,
  path: string,
  types: BSONObject[]
): boolean {
  if (Array.isArray(value) || isPlainDocument(value)) {
    return Object.entries(value).every(
      ([key, child]) =>
        key &&
        !key.includes('.') &&
        !key.startsWith('$') &&
        addNumberTypes(child, path ? `${path}.${key}` : key, types)
    );
  }
  const type = scalarType(value);
  if (type && NUMBER_TYPES.has(type)) types.push({ [path]: { $type: type } });
  return types.length <= MAX_NUMBER_TYPES;
}

export function planDocumentReplacement(
  identity: BSONObject,
  original: BSONObject,
  replacement: BSONObject
) {
  if (!canCompareOnServer(original)) return;
  const types: BSONObject[] = [];
  const readFirst = !addNumberTypes(original, '', types);
  const filter = {
    ...identity,
    $and: [
      { $expr: { $eq: ['$$ROOT', { $literal: original }] } },
      ...(readFirst ? [] : types),
    ],
  };
  if (
    calculateObjectSize({ query: filter, update: replacement }) <
    16 * 1024 * 1024
  )
    return { filter, readFirst };
}

function filterAfterRead(baseline: BSONObject, identity: BSONObject) {
  if (baseline === identity) return identity;
  const filter = Object.fromEntries(
    Object.entries(baseline).filter(
      ([key, value]) =>
        key === '$expr' ||
        Object.hasOwn(identity, key) ||
        !hasUnknownFieldOrder(value)
    )
  );
  const expression = baseline.$expr;
  if (!hasUnknownFieldOrder(expression)) return filter;

  const conditions: unknown[] =
    isPlainDocument(expression) && Array.isArray(expression.$and)
      ? expression.$and
      : [expression];
  const remaining = conditions.filter((value) => !hasUnknownFieldOrder(value));
  if (identity.$expr) remaining.push(identity.$expr);
  delete filter.$expr;
  return {
    ...identity,
    ...filter,
    ...(remaining.length ? { $expr: { $and: remaining } } : {}),
  };
}

export function planDocumentUpdate(
  identity: BSONObject,
  update: BSONObject | unknown[],
  original: BSONObject,
  paths: Path[],
  originalFilter?: BSONObject
) {
  const baseline = originalFilter ?? identity;
  const checks = new Map<
    string,
    { path: Path; list: boolean; append: boolean }
  >();
  for (const path of paths) {
    const array = listPath(path, original);
    const element = array && path.slice(0, array.length + 1);
    // A positional append can preserve concurrent edits if the length stayed the same.
    const append = Boolean(
      originalFilter &&
      array &&
      path.length === array.length + 1 &&
      getValue(original, path) === missing
    );
    const wholeList =
      array &&
      (!originalFilter ||
        getValue(original, element ?? path) === missing ||
        array.length === path.length);
    const checked = wholeList ? array : (element ?? path);
    const key = JSON.stringify(checked);
    const previous = checks.get(key);
    checks.set(key, {
      path: checked,
      list: Boolean(array),
      append: append && (previous?.append ?? true),
    });
  }
  const values = [...checks.values()].map(({ path, list, append }) => ({
    path,
    list,
    append,
    value: getValue(original, path),
    field: path.map(({ key }) => key).join('.'),
  }));
  const matchesValue = (
    current: BSONObject,
    checked: (typeof values)[number]
  ) => {
    const { path, value, append } = checked;
    const found = getValue(current, path);
    return append && Array.isArray(value)
      ? Array.isArray(found) && found.length === value.length
      : sameBSON(value, found);
  };
  const matches = (current: BSONObject) =>
    values.every((value) => matchesValue(current, value));
  const listMatches = (current: BSONObject) =>
    values.every((value) => !value.list || matchesValue(current, value));
  if (
    values.some(
      ({ path, value, append }) =>
        path.some(
          ({ key }) => !key || key.includes('.') || key.startsWith('$')
        ) ||
        (!append && value !== missing && !canCompareOnServer(value))
    )
  )
    return {
      // The server would compare the field order too, and never find the
      // document. These values were just compared here.
      filter: filterAfterRead(baseline, identity),
      readFirst: true,
      matches,
      listMatches,
    };
  const types: BSONObject[] = [];
  const predicates: BSONObject[] = [];
  let readFirst = false;
  for (const { field, value, append, list } of values) {
    if (value === missing) {
      predicates.push({ [field]: { $exists: false } });
      continue;
    }
    if (append && Array.isArray(value)) {
      predicates.push({ [field]: { $size: value.length } });
      continue;
    }
    if (
      list &&
      !readFirst &&
      (Array.isArray(value) || isPlainDocument(value)) &&
      !addNumberTypes(value, field, types)
    ) {
      readFirst = true;
    }
    const type = scalarType(value);
    predicates.push({
      [field]: Array.isArray(value)
        ? { $eq: value, $not: { $elemMatch: { $eq: value } } }
        : {
            $eq: value,
            ...(type && { $type: type }),
            $not: { $type: 'array' },
          },
    });
  }
  const filter = predicates.length
    ? { ...baseline, $and: [...predicates, ...(readFirst ? [] : types)] }
    : baseline;
  const tooLarge =
    calculateObjectSize({ query: filter, update }) >= 16 * 1024 * 1024;
  return {
    filter: tooLarge ? baseline : filter,
    readFirst: readFirst || tooLarge,
    matches,
    listMatches,
  };
}
