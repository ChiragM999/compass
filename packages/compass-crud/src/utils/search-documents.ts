import type { Document, Element } from '@mongodb-js/hadron-document';
import {
  Binary,
  BSONRegExp,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  ObjectId,
} from 'bson';

const MAX_HITS = 1000;
const SNIPPET_LENGTH = 80;
const SEARCH_CHUNK = 16 * 1024;
type Key = string | number;
export type Hit = {
  doc: Document;
  docIndex: number;
  path: Key[];
  inName: boolean;
  snippet: string;
};

type Field = {
  key: Key;
  value: unknown;
  children?: Element['elements'];
};

function* sourceFields(value: unknown): Generator<Field> {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      yield { key: index, value: value[index] };
    }
  } else if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      yield { key, value: value[key] };
    }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function* elementFields(
  list: NonNullable<Element['elements']>
): Generator<Field | undefined> {
  const source = list.untouchedSource;
  if (source) {
    yield* sourceFields(source);
    return;
  }
  for (const element of list) {
    yield element.isRemoved() || element.isUnfilledPlaceholder()
      ? undefined
      : {
          key: element.currentKey,
          value: element.currentValue,
          children: element.elements,
        };
  }
}

export function searchValueText(value: unknown): string | undefined {
  if (
    value === null ||
    typeof value === 'number' ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value instanceof ObjectId ||
    value instanceof Long ||
    value instanceof Decimal128 ||
    value instanceof Int32 ||
    value instanceof Double
  )
    return String(value);
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : undefined;
  }
  if (value instanceof RegExp) return value.source;
  if (value instanceof BSONRegExp) return value.pattern;
  if (value instanceof Code) return value.code;
  if (
    value instanceof Binary &&
    value.sub_type === Binary.SUBTYPE_UUID &&
    value.length() === 16
  ) {
    return value.toUUID().toString();
  }
}

function snippetFor(text: string, matchIndex: number, matchLength: number) {
  const before = Math.max(0, Math.floor((SNIPPET_LENGTH - matchLength) / 2));
  const start = Math.max(
    0,
    Math.min(matchIndex - before, text.length - SNIPPET_LENGTH)
  );
  return text.slice(start, start + SNIPPET_LENGTH);
}

export async function searchDocuments(
  docs: readonly Document[],
  text: string,
  signal: AbortSignal
): Promise<{ hits: Hit[]; capped: boolean }> {
  const hits: Hit[] = [];
  const empty = { hits: [], capped: false };
  if (!text || signal.aborted) return empty;

  const query = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  let start = performance.now();
  let steps = 0;
  const yieldToInput = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    start = performance.now();
  };
  async function findInLongText(value: string) {
    for (let offset = 0; offset < value.length; offset += SEARCH_CHUNK) {
      if (performance.now() - start >= 8) await yieldToInput();
      if (signal.aborted) return -1;
      // Include a whole possible match and both halves of a boundary surrogate.
      const from = Math.max(0, offset - 2);
      const chunk = value.slice(from, offset + SEARCH_CHUNK + text.length + 2);
      const index = query.exec(chunk)?.index;
      if (index !== undefined) return from + index;
    }
    return -1;
  }
  for (const [docIndex, doc] of docs.entries()) {
    const stack = [elementFields(doc.elements)];
    const path: Key[] = [];
    while (stack.length > 0) {
      if (++steps % 64 === 0 && performance.now() - start >= 8) {
        await yieldToInput();
        if (signal.aborted) return empty;
      }

      const next = stack[stack.length - 1].next();
      if (next.done) {
        stack.pop();
        path.pop();
        continue;
      }
      const field = next.value;
      if (!field) continue;

      const { key, value, children } = field;
      const name = typeof key === 'string' ? key : '';
      const nameIndex =
        name.length > SEARCH_CHUNK
          ? await findInLongText(name)
          : name && query.exec(name)?.index;
      const inName = typeof nameIndex === 'number' && nameIndex >= 0;
      const scalarText =
        inName || children ? undefined : searchValueText(value);
      const scalarIndex =
        scalarText === undefined
          ? undefined
          : scalarText.length > SEARCH_CHUNK
            ? await findInLongText(scalarText)
            : query.exec(scalarText)?.index;
      if (signal.aborted) return empty;
      const matchIndex = inName ? nameIndex : scalarIndex;
      const matchedText = inName ? name : scalarText;
      if (
        typeof matchIndex === 'number' &&
        matchIndex >= 0 &&
        matchedText !== undefined
      ) {
        hits.push({
          doc,
          docIndex,
          path: [...path, key],
          inName,
          snippet: snippetFor(matchedText, matchIndex, text.length),
        });
        if (hits.length === MAX_HITS) return { hits, capped: true };
      }

      if (children || Array.isArray(value) || isPlainObject(value)) {
        path.push(key);
        stack.push(children ? elementFields(children) : sourceFields(value));
      }
    }
  }
  return { hits, capped: false };
}
