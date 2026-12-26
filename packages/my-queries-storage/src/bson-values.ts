import { Double, Int32 } from 'bson';

export function isDocument(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function mapValues(
  value: unknown,
  convert: (value: unknown) => unknown
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => mapValues(item, convert));
  }
  if (isDocument(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        mapValues(item, convert),
      ])
    );
  }
  return convert(value);
}

function isStoredAsInt32(value: number): boolean {
  return Object.is(value | 0, value);
}

/**
 * Turns `Int32` and `Double` into plain numbers where the driver sends the plain
 * number with that same type, so that a typed `5` never reads `NumberInt('5')`.
 */
export function simplifyNumbers(value: unknown): unknown {
  return mapValues(value, (item) => {
    if (item instanceof Int32) return item.value;
    if (item instanceof Double && !isStoredAsInt32(item.value)) {
      return item.value;
    }
    return item;
  });
}
