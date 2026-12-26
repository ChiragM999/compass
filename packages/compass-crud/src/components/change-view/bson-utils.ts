import { EJSON } from 'bson';

import TypeChecker, { getBsonType } from '@mongodb-js/hadron-type-checker';
import { getValueShape } from './shape-utils';

export function stringifyBSON(value: any) {
  if (value?.inspect) {
    return value.inspect();
  }
  if (value?.toISOString) {
    try {
      return value.toISOString();
    } catch {
      return String(value);
    }
  }
  return EJSON.stringify(value);
}

export function unBSON(value: unknown, compareBSONTypes = false): unknown {
  const shape = getValueShape(value);
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => unBSON(entry, compareBSONTypes));
  } else if (shape === 'object' && value && typeof value === 'object') {
    const mapped: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value)) {
      mapped[k] = unBSON(v, compareBSONTypes);
    }
    return mapped;
  } else if (compareBSONTypes) {
    const unwrapped: unknown = unBSON(value);
    return JSON.stringify([
      TypeChecker.type(value),
      typeof unwrapped === 'number' ? String(unwrapped) : unwrapped,
    ]);
  } else if (getBsonType(value)) {
    return stringifyBSON(value);
  } else if (Object.prototype.toString.call(value) === '[object RegExp]') {
    // make sure these match when diffing
    return RegExp.prototype.toString.call(value);
  } else if (Object.prototype.toString.call(value) === '[object Date]') {
    // make sure dates are consistently strings when diffing
    try {
      return Date.prototype.toISOString.call(value);
    } catch {
      return String(value);
    }
  } else {
    return value;
  }
}
