import _ from 'lodash';
import type { Document } from 'mongodb';
import type { PathPart } from '../csv/csv-types';
import {
  csvHeaderNameToFieldName,
  formatCSVHeaderName,
} from '../csv/csv-utils';

export function lookupValueForPath(
  row: Document,
  path: PathPart[],
  allowObjectsAndArrays?: boolean
): any {
  /*
  Descend along objects and arrays to find a BSON value (ie. something that's
  not an object or an array) that we can stringify and put in a field.
  It is possible that not all docs have the same structure which is where we
  sometimes return undefined below.

  Imagine a collection:
  {foo: ['x']}
  {foo: { bar: 'y' }}
  {foo: 'z'}

  It would have the following columns:
  foo[0]
  foo.bar
  foo

  For each of the documents above it will return a string for one of the columns
  and undefined for the other two. Unless allowObjectsAndArrays is true, then
  the path "foo" will always return something that's not undefined. This is so
  we can support optionally serializing arrays and objects as EJSON strings.
  */

  let value: any = row;

  for (const part of path) {
    if (part.type === 'index') {
      if (Array.isArray(value)) {
        value = value[part.index];
      } else {
        return undefined;
      }
    } else {
      if (_.isPlainObject(value)) {
        value = value[part.name];
      } else {
        return undefined;
      }
    }
  }

  if (allowObjectsAndArrays) {
    return value;
  }

  if (path.length === 0 || (Array.isArray(value) && value.length > 0)) {
    return undefined;
  }

  if (_.isPlainObject(value) && Object.keys(value).length > 0) {
    return undefined;
  }

  return value;
}

export class ColumnRecorder {
  columnCache: Record<string, true>;
  // The columns of a field are next to each other, fields are in the order they
  // were first seen in
  private columnsByField = new Map<string, PathPart[][]>();

  constructor() {
    this.columnCache = {};
  }

  get columns(): PathPart[][] {
    return [...this.columnsByField.values()].flat();
  }

  cacheKey(path: PathPart[]) {
    // something that will make Record<> happy
    return JSON.stringify(path);
  }

  addToColumns(value: any, path: PathPart[] = []) {
    // Something to keep in mind is that with arrays and objects we could
    // potentially have an enormous amount of distinct paths. In that case we
    // might want to either error or just EJSON.stringify() the top-level field.
    if (Array.isArray(value) && value.length > 0) {
      for (const [index, child] of value.entries()) {
        this.addToColumns(child, [...path, { type: 'index', index }]);
      }
    } else if (_.isPlainObject(value) && Object.keys(value).length > 0) {
      for (const [name, child] of Object.entries(
        value as Record<string, any>
      )) {
        this.addToColumns(child, [...path, { type: 'field', name }]);
      }
    } else if (path.length > 0) {
      const cacheKey = this.cacheKey(path);
      if (!this.columnCache[cacheKey]) {
        this.columnCache[cacheKey] = true;
        const field = csvHeaderNameToFieldName(formatCSVHeaderName(path));
        const columns = this.columnsByField.get(field);
        if (columns) {
          columns.push(path);
        } else {
          this.columnsByField.set(field, [path]);
        }
      }
    }
  }
}
