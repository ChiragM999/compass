import { toJSString } from '@mongodb-js/shell-bson-parser';
import type { UserPreferences } from '@mongodb-js/compass-preferences-model';
import { isEqual, isPlainObject } from 'lodash';
import { ObjectId } from 'bson';
import type { Document } from 'mongodb';
import { convertFilterObjectIds } from '@mongodb-js/compass-field-store';
import { prettify } from '@mongodb-js/compass-editor';

import {
  DEFAULT_FIELD_VALUES,
  DEFAULT_QUERY_VALUES,
} from '../constants/query-bar-store';
import type {
  BaseQuery,
  QueryFormFieldEntries,
  QueryFormFields,
  QueryProperty,
} from '../constants/query-properties';
import { QUERY_PROPERTIES } from '../constants/query-properties';
import { validateField } from './validate-query';

export function mapFormFieldsToQuery(fields: QueryFormFields): BaseQuery {
  // We always want filter field to be in the query, even if the field
  // is empty. Probably would be better to handle where the query is
  // actually used, but a lot of code in Compass relies on this
  return {
    filter: {},
    ...Object.fromEntries(
      Object.entries(fields)
        .map(([key, field]) => {
          return [key, field.value];
        })
        .filter(([, value]) => {
          return typeof value !== 'undefined';
        })
    ),
  };
}

function isFilterDocument(value: unknown): value is Document {
  return isPlainObject(value);
}

function valuesAtPath(value: unknown, path: string[]): unknown[] {
  if (path.length === 0) return [value];
  const [key, ...rest] = path;
  if (Array.isArray(value)) {
    const nested = value.flatMap((item: unknown) => valuesAtPath(item, path));
    if (/^(0|[1-9]\d*)$/.test(key) && Object.hasOwn(value, key)) {
      return [
        ...nested.filter((entry) => entry !== undefined),
        ...valuesAtPath(value[Number(key)], rest),
      ];
    }
    return nested.length ? nested : [undefined];
  }
  if (!isPlainObject(value) || !value || !Object.hasOwn(value, key))
    return [undefined];
  return valuesAtPath(Reflect.get(value, key), rest);
}

export function convertQueryForFind(
  fields: QueryFormFields,
  readLoadedDocuments?: () => Document[],
  // Types of _id seen in this collection, also when nothing is loaded now
  readKnownIdTypes?: () => string[]
) {
  const query = mapFormFieldsToQuery(fields);
  const fieldValues = new Map<string, unknown[]>();
  let documents: Document[] | undefined;
  function getValues(path: string) {
    const known = fieldValues.get(path);
    if (known) return known;
    documents ??= readLoadedDocuments?.() ?? [];
    const keys = path.split('.');
    const values = documents.flatMap((document) =>
      valuesAtPath(document, keys)
    );
    fieldValues.set(path, values);
    return values;
  }

  const { filter, convertedDates, convertedText, conversionPaths } =
    convertFilterObjectIds(
      query.filter,
      (path) =>
        getValues(path)
          .flat(Infinity)
          .flatMap((value: unknown) => {
            if (value === undefined || Array.isArray(value)) return [];
            if (value instanceof ObjectId) return ['ObjectId'];
            return [typeof value === 'string' ? 'String' : 'Other'];
          }),
      (hex) => new ObjectId(hex),
      (path) => {
        const values = getValues(path);
        const known = path === '_id' ? (readKnownIdTypes?.() ?? []) : [];
        if (known.some((type) => type !== 'ObjectId')) return false;
        const loaded = values.filter((value) => value !== undefined);
        return loaded.length || path !== '_id'
          ? values.length > 0 &&
              values.every((value) => value instanceof ObjectId)
          : known.length > 0;
      }
    );
  return {
    query: isFilterDocument(filter) ? { ...query, filter } : query,
    convertedDates,
    convertedText,
    conversionPaths,
  };
}

export function formatQueryValueForEditor(value: unknown): string {
  const valueAsString =
    typeof value === 'undefined' ? '' : toJSString(value, 0) || '';
  return prettify(valueAsString, 'javascript-expression');
}

// Returns true if any fields that aren't filter have non-default or invalid values.
export function doesQueryHaveExtraOptionsSet(fields?: QueryFormFields) {
  if (!fields) {
    return false;
  }

  for (const property of QUERY_PROPERTIES) {
    if (property === 'filter') {
      continue;
    }

    if (
      !fields[property].valid ||
      (!isEqual(fields[property].value, DEFAULT_QUERY_VALUES[property]) &&
        !isEqual(fields[property].value, DEFAULT_FIELD_VALUES[property]))
    ) {
      return true;
    }
  }
  return false;
}

export async function parseQueryAttributesToFormFields(
  query: Record<string, unknown>,
  preferences: Pick<UserPreferences, 'maxTimeMS' | 'maxTimeMSEnvLimit'>
): Promise<QueryFormFields> {
  const entries = await Promise.all(
    Object.entries(query).map(async ([key, valueString]) => {
      if (!isQueryProperty(key) || typeof valueString !== 'string') {
        return null;
      }
      const value = await validateField(key, valueString, preferences);
      const valid = value !== false;
      return [key, { string: valueString, value: valid ? value : null, valid }];
    })
  );
  return Object.fromEntries(
    entries.filter((entry): entry is QueryFormFieldEntries[number] => {
      return entry !== null;
    })
  );
}

/**
 * Map query document to the query fields state only preserving valid values
 */
export async function mapQueryToFormFields(
  preferences: Pick<UserPreferences, 'maxTimeMS' | 'maxTimeMSEnvLimit'>,
  query?: BaseQuery,
  onlyValid = true
): Promise<QueryFormFields> {
  const entries = await Promise.all(
    Object.entries(query ?? {}).map(async ([key, _value]) => {
      if (!isQueryProperty(key)) {
        return null;
      }
      const valueAsString = formatQueryValueForEditor(_value);

      const value = await validateField(key, valueAsString, preferences);
      const valid: boolean = value !== false;
      if (onlyValid && !valid) {
        return null;
      }
      return [
        key,
        { string: valueAsString, value: valid ? value : null, valid },
      ] as const;
    })
  );
  return Object.fromEntries(
    entries.filter((entry): entry is QueryFormFieldEntries[number] => {
      return entry !== null;
    })
  );
}

/**
 * Form fields for an empty query. Empty fields validate to their defaults
 * without parsing, so unlike mapQueryToFormFields this can stay synchronous.
 */
export function getDefaultFormFields(): QueryFormFields {
  return Object.fromEntries(
    QUERY_PROPERTIES.map((property) => [
      property,
      { string: '', value: DEFAULT_QUERY_VALUES[property], valid: true },
    ])
  ) as QueryFormFields;
}

export function isQueryValid(fields: QueryFormFields) {
  return QUERY_PROPERTIES.every((prop) => {
    return fields[prop].valid;
  });
}

function isQueryProperty(field: string): field is QueryProperty {
  return (QUERY_PROPERTIES as readonly string[]).includes(field);
}

export function isEqualDefaultQuery(fields: QueryFormFields): boolean {
  return (
    isQueryValid(fields) &&
    isEqual(mapFormFieldsToQuery(fields), DEFAULT_QUERY_VALUES)
  );
}
