import type { Document, Element } from '@mongodb-js/hadron-document';
import { searchValueText } from './search-documents';

type Children = NonNullable<Element['elements']>;

function isLarge(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 1000;
  if (!value || typeof value !== 'object') return false;
  let count = 0;
  for (const key in value) {
    if (Object.hasOwn(value, key) && ++count > 1000) return true;
  }
  return false;
}

export function canRevealChildren(list: Children) {
  const source = list.untouchedSource;
  return source ? !isLarge(source) : list.size <= 1000;
}

export function inspectSearchField(
  doc: Document,
  path: readonly (string | number)[]
) {
  let list: Children | undefined = doc.elements;
  let value: unknown;
  let blocked = false;
  for (const key of path) {
    const source: unknown = list?.untouchedSource ?? (list ? undefined : value);
    if (typeof source === 'object' && source !== null) {
      blocked ||= isLarge(source);
      if (!Object.hasOwn(source, key)) return { exists: false, blocked };
      value = Reflect.get(source, key);
      list = undefined;
    } else {
      if (!list) return { exists: false, blocked };
      blocked ||= !canRevealChildren(list);
      const field = list.get(key);
      if (!field || field.isRemoved() || field.isUnfilledPlaceholder())
        return { exists: false, blocked };
      value = field.currentValue;
      list = field.elements ?? undefined;
    }
  }
  return {
    exists: true,
    blocked,
    value: list ? undefined : searchValueText(value),
  };
}
