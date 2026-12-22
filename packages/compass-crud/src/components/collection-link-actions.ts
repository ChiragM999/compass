import { BSONRegExp, ObjectId } from 'bson';
import { createContext } from 'react';
import type {
  ContextMenuItem,
  CollectionLink,
} from '@mongodb-js/compass-components';
import HadronDocument from '@mongodb-js/hadron-document';
import type { Document, Element } from '@mongodb-js/hadron-document';
import type { DataService } from '@mongodb-js/mongodb-data-service';
import type { useOpenWorkspace } from '@mongodb-js/compass-workspaces/provider';

export type LinkDataService = Pick<
  DataService,
  'find' | 'indexes' | 'listCollections'
>;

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
    value != null &&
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

export function linkFilter(
  field: string,
  value: unknown
): Record<string, unknown> {
  // An ObjectId is often stored as text in the document that links to it
  if (
    field === '_id' &&
    typeof value === 'string' &&
    /^[0-9a-f]{24}$/i.test(value)
  ) {
    return { _id: { $in: [value, new ObjectId(value)] } };
  }
  const literal =
    value instanceof RegExp ||
    value instanceof BSONRegExp ||
    !isLinkValue(value);
  return { [field]: literal ? { $eq: value } : value };
}

export async function previewLink(
  dataService: LinkDataService,
  database: string,
  link: CollectionLink,
  value: unknown,
  signal: AbortSignal
): Promise<{ document: Record<string, unknown> | undefined; value: unknown }> {
  const [document] = await dataService.find(
    `${database}.${link.to}`,
    linkFilter(link.toField, value),
    { limit: 1, maxTimeMS: 5000 },
    { abortSignal: signal }
  );
  signal.throwIfAborted();
  return {
    document,
    value: document && link.toField === '_id' ? document._id : value,
  };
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
  try {
    const indexes = await dataService.indexes(
      namespace,
      // The short list lacks the properties that make an index unusable
      { full: true, maxTimeMS: 5000 },
      { abortSignal }
    );
    return indexes.some(
      ({ fields, type, extra, building }) =>
        fields[0]?.field === field &&
        (type === 'regular' || type === 'hashed' || type === 'clustered') &&
        !building &&
        !extra.hidden &&
        !extra.partialFilterExpression &&
        !(typeof value === 'string' && extra.collation)
    )
      ? 'indexed'
      : 'missing';
  } catch {
    return 'unknown';
  }
}
