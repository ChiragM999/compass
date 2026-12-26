import {
  BSONRegExp,
  Decimal128,
  Double,
  EJSON,
  Int32,
  Long,
  ObjectId,
} from 'bson';
import { createContext } from 'react';
import type {
  ContextMenuItem,
  CollectionLink,
  CollectionLinkCatalog,
} from '@mongodb-js/compass-components';
import HadronDocument from '@mongodb-js/hadron-document';
import type { Document, Element } from '@mongodb-js/hadron-document';
import type { DataService } from '@mongodb-js/mongodb-data-service';
import type { useOpenWorkspace } from '@mongodb-js/compass-workspaces/provider';

export type LinkDataService = Pick<
  DataService,
  'aggregate' | 'find' | 'indexes' | 'listCollections'
> &
  Partial<Pick<DataService, 'findCursor' | 'findCursorBatches'>>;

export type OpenCollectionWorkspace = ReturnType<
  typeof useOpenWorkspace
>['openCollectionWorkspace'];

export const CollectionLinkMenuContext = createContext<
  | {
      fieldItems: (element: Element) => ContextMenuItem[];
      documentItems: (doc: Document) => ContextMenuItem[];
    }
  | undefined
>(undefined);

export function isLinkValue(value: unknown): boolean {
  return (
    value !== null &&
    value !== undefined &&
    (typeof value !== 'object' ||
      value instanceof Date ||
      value instanceof RegExp ||
      (!Array.isArray(value) && '_bsontype' in value))
  );
}

export function elementLinkValue(element: Element) {
  if (
    element.isRemoved() ||
    element.isValueDecrypted() ||
    !element.isCurrentTypeValid()
  )
    return;
  if (element.currentType === 'Array' || element.currentType === 'Object')
    return;
  const value: unknown = element.currentValue;
  return isLinkValue(value) ? value : undefined;
}

export function linkAlternatives(value: unknown): unknown[] {
  if (value instanceof ObjectId) return [value, value.toHexString()];
  if (typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value)) {
    return [value, new ObjectId(value)];
  }
  return [value];
}

function decimalKey(text: string, exponent = 0): string {
  const [coefficient, power = '0'] = text.split(/[eE]/);
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = BigInt(whole + fraction).toString();
  if (digits === '0') return digits;
  const trimmed = digits.replace(/0+$/, '');
  return `${trimmed}e${exponent + Number(power) - fraction.length + digits.length - trimmed.length}`;
}

function doubleKey(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return decimalKey(BigInt(value).toString());
  const bytes = new DataView(new ArrayBuffer(8));
  bytes.setFloat64(0, value);
  const bits = bytes.getBigUint64(0);
  const biasedExponent = Number((bits >> 52n) & 0x7ffn);
  const exponent = (biasedExponent || 1) - 1075;
  const mantissa =
    (bits & 0xfffffffffffffn) + (biasedExponent ? 1n << 52n : 0n);
  const coefficient = mantissa * 5n ** BigInt(-exponent);
  return decimalKey(
    (value < 0 ? -coefficient : coefficient).toString(),
    exponent
  );
}

export function linkValueKey(value: unknown): string {
  if (value instanceof Long && value._bsontype === 'Long') {
    return 'number:' + decimalKey(value.toString());
  }
  if (value instanceof Decimal128) {
    const text = value.toString();
    return 'number:' + (/^-?\d/.test(text) ? decimalKey(text) : text);
  }
  if (
    typeof value === 'number' ||
    value instanceof Double ||
    value instanceof Int32
  ) {
    return (
      'number:' + doubleKey(typeof value === 'number' ? value : value.value)
    );
  }
  return EJSON.stringify(value, { relaxed: false });
}

export function linkFilter(
  field: string,
  value: unknown
): Record<string, unknown> {
  const alternatives = linkAlternatives(value);
  if (alternatives.length > 1) return { [field]: { $in: alternatives } };
  const literal =
    value instanceof RegExp ||
    value instanceof BSONRegExp ||
    !isLinkValue(value);
  return { [field]: literal ? { $eq: value } : value };
}

export function exactLinkFilter(id: unknown): Record<string, unknown> {
  let type: string | undefined;
  if (typeof id === 'string' && linkAlternatives(id).length > 1)
    type = 'string';
  else if (id instanceof Int32) type = 'int';
  else if (id instanceof Double) type = 'double';
  else if (id instanceof Decimal128) type = 'decimal';
  else if (id instanceof Long && id._bsontype === 'Long') type = 'long';
  return { _id: { $eq: id, ...(type ? { $type: type } : {}) } };
}

export async function previewLink(
  dataService: LinkDataService,
  database: string,
  link: CollectionLink,
  value: unknown,
  signal: AbortSignal
): Promise<{ document: Record<string, unknown> | undefined; value: unknown }> {
  const namespace = `${database}.${link.to}`;
  const { toField } = link;
  const filter = linkFilter(toField, value);
  const options = { maxTimeMS: 5000, promoteValues: false };
  const alternatives = linkAlternatives(value);
  let document: Record<string, unknown> | undefined;
  if (alternatives.length > 1 && toField !== '_id') {
    [document] = await dataService.aggregate(
      namespace,
      [
        { $match: filter },
        {
          $facet: {
            exact: [{ $match: { [toField]: alternatives[0] } }, { $limit: 1 }],
            fallback: [
              { $match: { [toField]: alternatives[1] } },
              { $limit: 1 },
            ],
          },
        },
        {
          $project: {
            match: {
              $cond: [{ $gt: [{ $size: '$exact' }, 0] }, '$exact', '$fallback'],
            },
          },
        },
        { $unwind: '$match' },
        { $replaceRoot: { newRoot: '$match' } },
      ],
      options,
      { abortSignal: signal }
    );
  } else {
    [document] = await dataService.find(
      namespace,
      filter,
      {
        ...options,
        limit: 1,
        // Strings sort before ObjectIds in BSON.
        ...(alternatives.length > 1
          ? { sort: { _id: typeof value === 'string' ? 1 : -1 } }
          : {}),
      },
      { abortSignal: signal }
    );
  }
  signal.throwIfAborted();
  return { document, value };
}

const nameFields = /name|title|label/i;
const preferredFields = /code|number|email|status/i;
export function previewFields(document: Record<string, unknown>): Element[] {
  const names: Element[] = [];
  const preferred: Element[] = [];
  const other: Element[] = [];
  const id: Element[] = [];
  for (const element of new HadronDocument(document).elements) {
    const key = String(element.currentKey);
    if (key === '_id') id.push(element);
    else if (
      element.currentType === 'Array' ||
      element.currentType === 'Object'
    )
      continue;
    else if (nameFields.test(key)) names.push(element);
    else (preferredFields.test(key) ? preferred : other).push(element);
  }
  return [...[...names, ...preferred, ...other].slice(0, 5), ...id];
}

export async function checkLinkIndex(
  dataService: LinkDataService,
  namespace: string,
  field: string,
  value: unknown,
  abortSignal: AbortSignal
): Promise<'indexed' | 'missing' | 'unknown'> {
  return checkLinkIndexes(
    dataService,
    namespace,
    new Map([
      [
        field,
        linkAlternatives(value).some(
          (candidate) => typeof candidate === 'string'
        ),
      ],
    ]),
    abortSignal
  );
}

export async function checkLinkIndexes(
  dataService: LinkDataService,
  namespace: string,
  fieldsToCheck: ReadonlyMap<string, boolean>,
  abortSignal: AbortSignal
): Promise<'indexed' | 'missing' | 'unknown'> {
  try {
    const indexes = await dataService.indexes(
      namespace,
      // The short list lacks the properties that make an index unusable
      { full: true, maxTimeMS: 5000 },
      { abortSignal }
    );
    return [...fieldsToCheck].every(([field, hasText]) =>
      indexes.some(
        ({ fields, type, extra, building }) =>
          fields[0]?.field === field &&
          (type === 'regular' || type === 'hashed' || type === 'clustered') &&
          !building &&
          !extra.hidden &&
          !extra.partialFilterExpression &&
          !(hasText && extra.collation)
      )
    )
      ? 'indexed'
      : 'missing';
  } catch {
    return 'unknown';
  }
}
export function findVisibleElement(
  parent: Document | Element,
  uuid: string
): Element | undefined {
  for (const el of parent instanceof HadronDocument
    ? parent.elements
    : parent.getVisibleElements()) {
    if (el.uuid === uuid) return el;
    if (el.expanded && el.elements) {
      const child = findVisibleElement(el, uuid);
      if (child) return child;
    }
  }
}

export function readLinkAddress(
  raw: string
): [string, (string | number)[]] | undefined {
  const address: unknown = JSON.parse(raw);
  if (!Array.isArray(address)) return;
  const [uuid, path]: unknown[] = address;
  if (
    typeof uuid === 'string' &&
    Array.isArray(path) &&
    path.every(
      (key: unknown): key is string | number =>
        typeof key === 'string' || typeof key === 'number'
    )
  ) {
    return [uuid, path];
  }
}

/** Every shown value asks for its field, so each field is resolved once */
export function createTargetLookup(
  fields: ReturnType<CollectionLinkCatalog['fields']>,
  isValid: (name: string) => boolean
) {
  const known = new Map<string, readonly CollectionLink[]>();
  return (field: string): readonly CollectionLink[] => {
    let links = known.get(field);
    if (!links) {
      links = fields?.find(field, ({ to }) => isValid(to)) ?? [];
      known.set(field, links);
    }
    return links;
  };
}
