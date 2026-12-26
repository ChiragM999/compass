import { Decimal128, Double, Int32, Long } from 'bson';
import type { Document } from '@mongodb-js/hadron-document';
import type { PageValueSource } from '@mongodb-js/compass-query-bar';
import type { DataService } from '@mongodb-js/mongodb-data-service';

const decryptedKeys = Symbol.for('@@mdb.decryptedKeys');
const sensitivePath = /password|secret|token|credential|key/i;
const encoder = new TextEncoder();
const maxRows = 100;
const maxValues = 20;
const sliceSize = 10;

type Page = {
  docs: readonly Pick<Document, 'doc'>[] | null;
  resultId: number;
  collectionEncrypted: boolean | undefined;
  encryptionMode: ReturnType<DataService['getCSFLEMode']> | undefined;
};

function readPath(document: unknown, path: readonly string[]): unknown {
  let value = document;
  for (const key of path) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return;
    const decrypted = Object.getOwnPropertyDescriptor(value, decryptedKeys);
    if (decrypted) {
      const keys: unknown = decrypted.value;
      if (!Array.isArray(keys) || keys.includes(key)) return;
    }
    value = Object.getOwnPropertyDescriptor(value, key)?.value;
  }
  return value;
}

function pageScalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'string')
    return value.length <= 128 && encoder.encode(value).length <= 128
      ? value
      : undefined;
  if (typeof value === 'boolean') return value;
  let number: number;
  if (typeof value === 'number') number = value;
  else if (value instanceof Double || value instanceof Int32)
    number = value.value;
  else if (value instanceof Long && value._bsontype === 'Long')
    number = value.toNumber();
  else if (value instanceof Decimal128) {
    const text = value.toString();
    const parts = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
    if (!parts) return;
    const [, whole, fraction = '', exponent = '0'] = parts;
    const shift = Number(exponent) - fraction.length;
    if (shift < 0 && /[1-9]/.test((whole + fraction).slice(shift))) return;
    number = Number(text);
  } else return;
  return Number.isSafeInteger(number) ? number : undefined;
}

export function createPageValueSource(
  getPage: () => Page
): PageValueSource & { dispose(): void } {
  let current: Page | undefined;
  let generation = 0;
  let disposed = false;

  function getGeneration() {
    if (disposed) return;
    const page = getPage();
    if (
      !current ||
      page.docs !== current.docs ||
      page.resultId !== current.resultId ||
      page.collectionEncrypted !== current.collectionEncrypted ||
      page.encryptionMode !== current.encryptionMode
    ) {
      generation++;
      current = page;
    }
    // The active decryption client can supply plaintext without a complete local schema.
    if (
      page.docs?.length &&
      page.collectionEncrypted === false &&
      (page.encryptionMode === 'disabled' ||
        page.encryptionMode === 'unavailable')
    ) {
      return generation;
    }
  }

  return {
    getGeneration,
    async read(field, signal) {
      signal.throwIfAborted();
      if (
        field.length > 256 ||
        sensitivePath.test(field) ||
        encoder.encode(field).length > 256
      )
        return [];
      const path = field.split('.');
      if (
        path.some(
          (key) =>
            !key ||
            key.startsWith('$') ||
            key.includes('\0') ||
            ['__proto__', 'constructor', 'prototype'].includes(key)
        )
      ) {
        return [];
      }
      const started = getGeneration();
      const docs = current?.docs;
      if (started === undefined || !docs) return [];

      const values = new Set<string | number | boolean>();
      const count = Math.min(docs.length, maxRows);
      for (let offset = 0; offset < count; offset += sliceSize) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        if (started !== getGeneration()) return [];
        for (
          let index = offset;
          index < Math.min(count, offset + sliceSize);
          index++
        ) {
          const candidate = pageScalar(readPath(docs[index].doc, path));
          if (candidate === undefined) continue;
          values.add(candidate);
          if (values.size === maxValues) return [...values];
        }
      }
      return [...values];
    },
    dispose() {
      disposed = true;
      current = undefined;
    },
  };
}
