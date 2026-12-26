import { z } from 'zod';
import type { FieldValueFileReadResult } from './field-value-file-reader';

const utf8 = new TextEncoder();
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
const identifier = z
  .string()
  .refine(
    (value) =>
      value.length > 0 &&
      utf8.encode(value).length <= 256 &&
      !value.includes('\0') &&
      !forbiddenKeys.has(value)
  );
const fieldPath = identifier.refine((path) =>
  path
    .split('.')
    .every(
      (part) =>
        part.length > 0 && !part.startsWith('$') && !forbiddenKeys.has(part)
    )
);
const scalar = z.union([
  z.string().refine((value) => utf8.encode(value).length <= 128),
  z.boolean(),
  z.number().refine(Number.isSafeInteger),
]);

const fileSchema = z.strictObject({
  version: z.literal(1),
  collections: z.array(z.unknown()).max(100),
});
const rowSchema = z.strictObject({
  connectionId: identifier,
  database: identifier,
  collection: identifier,
  // Preserve every own JSON key for validation, including __proto__.
  fields: z.custom<Record<string, unknown>>(
    (value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
  ),
});
const valuesSchema = z.array(scalar).max(100);

export type FieldValue = z.infer<typeof scalar>;
type Scope = Pick<
  z.infer<typeof rowSchema>,
  'connectionId' | 'database' | 'collection'
>;
type InvalidReason =
  | 'unreadable'
  | 'not-regular-file'
  | 'file-too-large'
  | 'invalid-json'
  | 'invalid-format'
  | 'invalid-collection'
  | 'invalid-field'
  | 'invalid-values'
  | 'duplicate-scope'
  | 'too-many-fields';

export type FieldValueReadResult =
  | { status: 'missing' }
  | { status: 'invalid'; reason: InvalidReason; row?: number }
  | {
      status: 'loaded';
      fieldCount: number;
      getValues(scope: Scope, path: string): readonly FieldValue[];
    };

function scopeKey({ connectionId, database, collection }: Scope): string {
  return JSON.stringify([connectionId, database, collection]);
}

export function parseFieldValues(text: string): FieldValueReadResult {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { status: 'invalid', reason: 'invalid-json' };
  }
  const file = fileSchema.safeParse(json);
  if (!file.success) {
    return { status: 'invalid', reason: 'invalid-format' };
  }

  const scopes = new Map<string, Map<string, readonly FieldValue[]>>();
  let fieldCount = 0;
  for (const [index, raw] of file.data.collections.entries()) {
    const row = index + 1;
    const parsed = rowSchema.safeParse(raw);
    if (!parsed.success) {
      return { status: 'invalid', reason: 'invalid-collection', row };
    }
    const key = scopeKey(parsed.data);
    if (scopes.has(key)) {
      return { status: 'invalid', reason: 'duplicate-scope', row };
    }
    const fields = new Map<string, readonly FieldValue[]>();
    for (const [path, rawValues] of Object.entries(parsed.data.fields)) {
      if (++fieldCount > 1000) {
        return { status: 'invalid', reason: 'too-many-fields', row };
      }
      if (!fieldPath.safeParse(path).success) {
        return { status: 'invalid', reason: 'invalid-field', row };
      }
      const values = valuesSchema.safeParse(rawValues);
      if (!values.success) {
        return { status: 'invalid', reason: 'invalid-values', row };
      }
      fields.set(path, Object.freeze([...new Set(values.data)]));
    }
    scopes.set(key, fields);
  }
  return {
    status: 'loaded',
    fieldCount,
    getValues: (scope, path) => scopes.get(scopeKey(scope))?.get(path) ?? [],
  };
}

export function createFieldValueCatalog(reader: {
  path(): Promise<string>;
  read(): Promise<FieldValueFileReadResult>;
}) {
  let pending: Promise<FieldValueReadResult> | undefined;

  function reload() {
    const request = reader.read().then(
      (result): FieldValueReadResult =>
        result.status === 'read' ? parseFieldValues(result.text) : result,
      (): FieldValueReadResult => ({ status: 'invalid', reason: 'unreadable' })
    );
    pending = request;
    return request.then((result) =>
      pending === request ? result : (pending ?? result)
    );
  }

  return {
    path: () => reader.path(),
    reload,
    async getValues(
      scope: Scope,
      field: string
    ): Promise<readonly FieldValue[]> {
      let request = pending ?? reload();
      let result = await request;
      while (pending && request !== pending) {
        request = pending;
        result = await request;
      }
      return result.status === 'loaded' ? result.getValues(scope, field) : [];
    },
  };
}
