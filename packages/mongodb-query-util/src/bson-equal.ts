import { getBsonType } from '@mongodb-js/hadron-type-checker';
import { Binary, Decimal128, Double, Int32, Long, ObjectId } from 'bson';

function numericValue(value: unknown): number | bigint | undefined {
  if (typeof value === 'number') {
    return value;
  }
  if (value instanceof Double || value instanceof Int32) {
    return value.value;
  }
  if (value instanceof Long && getBsonType(value) === 'Long') {
    return value.toBigInt();
  }
}

function normalizedDecimal(text: string): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!match) {
    return text;
  }
  const [, sign, whole, fraction = '', exponent = '0'] = match;
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) {
    return '0';
  }
  const significant = digits.replace(/0+$/, '');
  return `${sign}${significant}e${Number(exponent) - fraction.length + digits.length - significant.length}`;
}

function exactDecimal(value: unknown): string | undefined {
  if (value instanceof Decimal128) {
    return normalizedDecimal(value.toString());
  }
  const valueAsNumber = numericValue(value);
  if (valueAsNumber === undefined) {
    return;
  }
  if (typeof valueAsNumber === 'bigint' || !Number.isFinite(valueAsNumber)) {
    return normalizedDecimal(String(valueAsNumber));
  }
  if (Number.isInteger(valueAsNumber)) {
    return normalizedDecimal(BigInt(valueAsNumber).toString());
  }

  // String(number) can round away the difference between a binary fraction
  // and a Decimal128 value, such as double 0.1 versus decimal 0.1.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(valueAsNumber));
  const bits = view.getBigUint64(0);
  const exponent = bits >> 52n;
  const mantissaMask = (1n << 52n) - 1n;
  const mantissa = (bits & mantissaMask) + (exponent ? 1n << 52n : 0n);
  const fractionalBits = 1075n - (exponent || 1n);
  const sign = valueAsNumber < 0 ? '-' : '';
  return normalizedDecimal(
    `${sign}${mantissa * 5n ** fractionalBits}e-${fractionalBits}`
  );
}

export const bsonEqual = (
  value: unknown,
  other: unknown
): boolean | undefined => {
  if (value instanceof ObjectId || other instanceof ObjectId) {
    return (
      value instanceof ObjectId &&
      other instanceof ObjectId &&
      value.equals(other)
    );
  }
  if (value instanceof Binary || other instanceof Binary) {
    if (
      !(value instanceof Binary && other instanceof Binary) ||
      value.sub_type !== other.sub_type
    ) {
      return false;
    }
    const a = value.value();
    const b = other.value();
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
  }
  if (value instanceof Decimal128 || other instanceof Decimal128) {
    return exactDecimal(value) === exactDecimal(other);
  }
  const a = numericValue(value);
  const b = numericValue(other);
  if (a === undefined || b === undefined) {
    return undefined;
  }
  if (typeof a === typeof b) {
    return a === b || (Number.isNaN(a) && Number.isNaN(b));
  }
  const number = typeof a === 'number' ? a : b;
  return (
    typeof number === 'number' &&
    Number.isInteger(number) &&
    (typeof a === 'bigint' ? a : b) === BigInt(number)
  );
};
