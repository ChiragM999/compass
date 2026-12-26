import { Double, EJSON, Int32 } from 'bson';
import {
  deserializeExactQuery,
  EXACT_KEY,
  hasExactValues,
  isPipelineStageList,
  serializeExactQuery,
  simplifyNumbers,
} from '@mongodb-js/my-queries-storage/provider';
import type { Item } from './aggregations-queries-items';

export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
export const MAX_BUNDLE_ITEMS = 500;
export const MAX_BUNDLE_NAME_LENGTH = 200;
const MAX_NESTING = 64;
const FORMAT = 'compass-saved-items';

const bsonOptions = [
  'filter',
  'project',
  'collation',
  'sort',
  'hint',
  'update',
];
const numberOptions = ['skip', 'limit', 'maxTimeMS'];
const options = [...bsonOptions, ...numberOptions];
const commonKeys = ['type', 'name', 'namespace'];

type BundleItem = {
  name: string;
  namespace: string;
} & (
  | {
      type: 'query' | 'updatemany';
      query: Record<string, unknown>;
    }
  | {
      type: 'aggregation';
      pipelineText: string;
      validPipeline: boolean;
      comments?: boolean;
      collationString?: string;
    }
  | { type: 'invalid'; issue: string }
);

export type { BundleItem };

function isDocument(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function hasOnlyKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

function checkNesting(value: unknown, depth = 0): void {
  if (depth > MAX_NESTING) {
    throw new Error('The saved items file contains too many nested levels.');
  }
  if (Array.isArray(value) || isDocument(value)) {
    for (const child of Object.values(value)) {
      checkNesting(child, depth + 1);
    }
  }
}

function isUpdate(value: unknown) {
  return (
    isDocument(value) ||
    (Array.isArray(value) && value.length > 0 && value.every(isDocument))
  );
}

function toCanonicalNumbers(value: unknown): unknown {
  if (typeof value === 'number') {
    // Without this, EJSON would read a large plain number as a Long instead of
    // the Double that the driver sends.
    return EJSON.serialize(
      (value | 0) === value ? new Int32(value) : new Double(value),
      { relaxed: false }
    );
  }
  if (Array.isArray(value)) {
    return value.map(toCanonicalNumbers);
  }
  return isDocument(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          key === '$timestamp' ? item : toCanonicalNumbers(item),
        ])
      )
    : value;
}

// Files of older builds hold canonical EJSON with plain numbers mixed in
function decodeWithoutExactValues(option: unknown): unknown {
  const canonical = JSON.stringify(toCanonicalNumbers(option));
  const value: unknown = EJSON.parse(canonical, { relaxed: false });
  if (EJSON.stringify(value, { relaxed: false }) === canonical) {
    return simplifyNumbers(value);
  }
  const json = JSON.stringify(option);
  const relaxed: unknown = EJSON.parse(json);
  if (EJSON.stringify(relaxed) !== json) {
    throw new Error('Not valid extended JSON');
  }
  return relaxed;
}

function decodeQuery(query: Record<string, unknown>): Record<string, unknown> {
  const json = JSON.stringify(query);
  const { [EXACT_KEY]: encoded, ...readable } = query;
  const exact = encoded === undefined ? undefined : deserializeExactQuery(json);
  const decoded =
    // A file that was edited by hand is read without its exact values
    isDocument(exact) &&
    JSON.stringify(JSON.parse(serializeExactQuery(exact))) === json
      ? exact
      : Object.fromEntries(
          Object.entries(readable).map(([key, option]) => [
            key,
            bsonOptions.includes(key)
              ? decodeWithoutExactValues(option)
              : option,
          ])
        );
  for (const [key, option] of Object.entries(decoded)) {
    const valid = numberOptions.includes(key)
      ? typeof option === 'number' && Number.isSafeInteger(option)
      : key === 'update'
        ? isUpdate(option)
        : isDocument(option) ||
          (key === 'hint' && typeof option === 'string') ||
          (key === 'sort' && Array.isArray(option));
    if (!valid) {
      throw new Error(`Invalid ${key}`);
    }
  }
  return decoded;
}

function readItem(value: unknown): BundleItem | undefined {
  if (!isDocument(value)) {
    return;
  }
  const { type, name, namespace } = value;
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    typeof namespace !== 'string' ||
    namespace.includes('\0') ||
    namespace.indexOf('.') <= 0 ||
    namespace.indexOf('.') === namespace.length - 1
  ) {
    return;
  }
  checkNesting(value);
  if (type === 'aggregation') {
    const { pipelineText, comments, collationString } = value;
    if (
      !hasOnlyKeys(value, [
        ...commonKeys,
        'pipelineText',
        'comments',
        'collationString',
      ]) ||
      typeof pipelineText !== 'string' ||
      (comments !== undefined && typeof comments !== 'boolean') ||
      (collationString !== undefined && typeof collationString !== 'string')
    ) {
      return;
    }
    return {
      type,
      name,
      namespace,
      pipelineText,
      comments,
      collationString,
      validPipeline: isPipelineStageList(pipelineText),
    };
  }
  if (
    (type !== 'query' && type !== 'updatemany') ||
    !hasOnlyKeys(value, [...commonKeys, 'query']) ||
    !isDocument(value.query) ||
    !hasOnlyKeys(value.query, [...options, EXACT_KEY])
  ) {
    return;
  }
  const query = decodeQuery(value.query);
  return (type === 'updatemany') === Object.hasOwn(query, 'update')
    ? { type, name, namespace, query }
    : undefined;
}

function parseItem(value: unknown, index: number): BundleItem {
  let item: BundleItem | undefined;
  try {
    item = readItem(value);
  } catch {
    // Named and skipped below, the other items are still good.
  }
  if (item) {
    return item;
  }
  const { name, namespace } = isDocument(value) ? value : {};
  return {
    type: 'invalid',
    name: typeof name === 'string' && name ? name : `Item ${index + 1}`,
    namespace: typeof namespace === 'string' ? namespace : '',
    issue: 'Not a valid saved item',
  };
}

export function parseBundle(text: string): BundleItem[] {
  if (new TextEncoder().encode(text).byteLength > MAX_BUNDLE_BYTES) {
    throw new Error('The saved items file is larger than 4 MB.');
  }
  if (!text.trim()) {
    throw new Error('This file is empty.');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (
    !isDocument(value) ||
    value.format !== FORMAT ||
    typeof value.version !== 'number' ||
    !Number.isInteger(value.version)
  ) {
    throw new Error('This is not a file of saved queries.');
  }
  if (value.version !== 1) {
    throw new Error('This file was made by a newer version.');
  }
  if (
    !hasOnlyKeys(value, ['format', 'version', 'items']) ||
    !Array.isArray(value.items) ||
    value.items.length === 0 ||
    value.items.length > MAX_BUNDLE_ITEMS
  ) {
    throw new Error(
      `The file must contain 1 to ${MAX_BUNDLE_ITEMS} saved items.`
    );
  }
  return value.items.map(parseItem);
}

function encodeItem(item: Item) {
  const { name, type } = item;
  if (item.type === 'aggregation') {
    const { namespace, pipelineText, comments, collationString } =
      item.aggregation;
    return { name, type, namespace, pipelineText, comments, collationString };
  }
  const { _ns: namespace } = item.query;
  const query = Object.fromEntries(
    Object.entries(item.query).filter(
      ([key, value]) =>
        options.includes(key) && value !== undefined && value !== null
    )
  );
  const encoded: unknown = JSON.parse(serializeExactQuery(query));
  return {
    name,
    type,
    namespace,
    query: encoded,
    exact: hasExactValues(query),
  };
}

export type SkippedItem = { name: string; issue: string };

export function createBundle(items: Item[]): {
  text: string;
  count: number;
  skipped: SkippedItem[];
} {
  const skipped: SkippedItem[] = [];
  const encoded = items.flatMap((item, index) => {
    const { name } = item;
    if (name.length > MAX_BUNDLE_NAME_LENGTH) {
      skipped.push({ name, issue: 'Name is longer than 200 characters' });
      return [];
    }
    try {
      const { exact = true, ...value } = encodeItem(item);
      const json: unknown = JSON.parse(JSON.stringify(value));
      if (exact && parseItem(json, index).type !== 'invalid') return [value];
    } catch {
      // The item is named below, the others are still exported.
    }
    skipped.push({ name, issue: 'Cannot be stored exactly in a file' });
    return [];
  });
  const text = JSON.stringify(
    { format: FORMAT, version: 1, items: encoded },
    null,
    2
  );
  if (new TextEncoder().encode(text).byteLength > MAX_BUNDLE_BYTES) {
    throw new Error('The saved items file is larger than 4 MB.');
  }
  return { text, count: encoded.length, skipped };
}

export function getItemKind(item: BundleItem): string {
  if (item.type === 'invalid') {
    return 'Unknown';
  }
  if (item.type === 'aggregation') {
    const text = item.pipelineText.replace(
      /\\(?:u\{([\da-f]{1,6})\}|u([\da-f]{4})|x([\da-f]{2}))/gi,
      (
        match: string,
        codePoint: string | undefined,
        unicode: string | undefined,
        hex: string | undefined
      ) => {
        const code = parseInt(codePoint ?? unicode ?? hex ?? '', 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
    );
    // Include possible output stages in comments so disabled stages are flagged too.
    return /\$(?:out|merge)(?![\w$])/.test(text)
      ? 'Pipeline (may write with $out or $merge)'
      : 'Pipeline';
  }
  return item.type === 'updatemany' ? 'Update (writes data when run)' : 'Query';
}
