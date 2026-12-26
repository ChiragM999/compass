import { Double, Int32, Long } from 'bson';
import { isObject } from 'lodash';
import { rewriteObjectIdDates } from '@mongodb-js/compass-field-store';
import { parse, ParseMode } from '@mongodb-js/shell-bson-parser';
import type { UserPreferences } from '@mongodb-js/compass-preferences-model';
import {
  DEFAULT_FIELD_VALUES,
  DEFAULT_QUERY_VALUES,
} from '../constants/query-bar-store';
import type { QueryFormFields } from '../constants/query-properties';
import { QUERY_PROPERTIES } from '../constants/query-properties';

const ALLOWED_SORT_VALUES = [1, -1, 'asc', 'desc'];

function isEmpty(input: unknown): boolean {
  if (input === null || input === undefined) {
    return true;
  }
  if (typeof input === 'string') {
    const value = input.trim();
    return value === '' || value === '{}';
  }
  return Array.isArray(input) && input.length === 0;
}

function isNumberValid(input: string | number) {
  if (isEmpty(input)) {
    return 0;
  }
  return /^\d+$/.test(String(input)) ? parseInt(String(input), 10) : false;
}

export type FilterDiagnostic = { code: 'invalid-filter' | 'rewritten-filter' };

export async function validateFilter(input: string) {
  if (isEmpty(input)) {
    return { value: DEFAULT_QUERY_VALUES.filter };
  }
  let source = input;
  try {
    source = rewriteObjectIdDates(input).source;
    const value = await parse(source, { mode: ParseMode.Loose });
    if (value !== false && value !== '') return { value };
  } catch {
    // Parser errors can contain query text and offsets for rewritten input.
  }
  const diagnostic: FilterDiagnostic = {
    code: source === input ? 'invalid-filter' : 'rewritten-filter',
  };
  return { value: false, diagnostic };
}

async function isProjectValid(input: string) {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.project;
  }
  try {
    const parsed = await parse(input, { mode: ParseMode.Loose });
    return isObject(parsed) && !Array.isArray(parsed) ? parsed : false;
  } catch {
    return false;
  }
}

async function isSortValid(input: string) {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.sort;
  }
  try {
    const value = await parse(input, {
      mode: ParseMode.Loose,
    });
    if (value === '') {
      return null;
    }
    const normalized = normalizeQuerySort(value);
    if (Array.isArray(normalized)) {
      return normalized.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          isValidSortDirection(entry[1])
      )
        ? normalized
        : false;
    }
    return isObject(normalized) &&
      Object.values(normalized).every(isValidSortDirection)
      ? normalized
      : false;
  } catch {
    return false;
  }
}

export function normalizeQuerySort(value: unknown) {
  const direction = (input: unknown) => {
    if (
      input instanceof Double ||
      input instanceof Int32 ||
      input instanceof Long
    ) {
      const number = input instanceof Long ? input.toNumber() : input.valueOf();
      if (number === 1 || number === -1) return number;
    }
    return input;
  };
  if (Array.isArray(value)) {
    return value.map((item: unknown) =>
      Array.isArray(item) && item.length === 2
        ? [item[0], direction(item[1])]
        : item
    );
  }
  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, direction(item)])
      )
    : value;
}

function isValidSortDirection(direction: unknown) {
  return (
    ALLOWED_SORT_VALUES.some((part) => part === direction) ||
    (isObject(direction) && '$meta' in direction && Boolean(direction.$meta))
  );
}

async function isCollationValid(input: string) {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.collation;
  }
  try {
    const parsed = await parse(input, { mode: ParseMode.Loose });
    return isObject(parsed) && !Array.isArray(parsed) ? parsed : false;
  } catch {
    return false;
  }
}

async function isHintValid(input: string) {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.hint;
  }
  try {
    const parsed = await parse(input, { mode: ParseMode.Loose });
    if (typeof parsed === 'string') {
      return parsed;
    }
    if (Array.isArray(parsed) || !isObject(parsed)) {
      return false;
    }
    return parsed;
  } catch {
    return false;
  }
}

function isSkipValid(input: string | number): number | false {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.skip;
  }
  return isNumberValid(input);
}

function isLimitValid(input: string | number): number | false {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.limit;
  }
  return isNumberValid(input);
}

function isMaxTimeMSValid(input: string | number): number | false {
  if (isEmpty(input)) {
    return DEFAULT_QUERY_VALUES.maxTimeMS;
  }
  return isNumberValid(input);
}

async function validate(what: string, input: string): Promise<any> {
  switch (what) {
    case 'filter':
      return (await validateFilter(input)).value;
    case 'project':
      return await isProjectValid(input);
    case 'sort':
      return await isSortValid(input);
    case 'collation':
      return await isCollationValid(input);
    case 'hint':
      return await isHintValid(input);
    case 'skip':
      return isSkipValid(input);
    case 'limit':
      return isLimitValid(input);
    case 'maxTimeMS':
      return isMaxTimeMSValid(input);
    default:
      return false;
  }
}

export async function validateField(
  field: string,
  value: string,
  {
    maxTimeMS: preferencesMaxTimeMS,
    maxTimeMSEnvLimit,
  }: Pick<UserPreferences, 'maxTimeMS' | 'maxTimeMSEnvLimit'>
) {
  const validated = await validate(field, value);
  if ((field === 'filter' || field === 'hint') && validated === '') {
    return false;
  }

  if (field === 'maxTimeMS') {
    const maxTimeMS = Number(value);

    if (
      maxTimeMSEnvLimit &&
      !Number.isNaN(maxTimeMS) &&
      maxTimeMS > maxTimeMSEnvLimit
    ) {
      return false;
    }

    if (
      typeof preferencesMaxTimeMS !== 'undefined' &&
      value &&
      maxTimeMS > (preferencesMaxTimeMS ?? DEFAULT_FIELD_VALUES.maxTimeMS)
    ) {
      return false;
    }
  }

  return validated;
}

export function isQueryValid(fields: QueryFormFields) {
  return QUERY_PROPERTIES.every((property) => fields[property].valid);
}

export async function isQueryFieldsValid(
  fields: QueryFormFields,
  preferences: Pick<UserPreferences, 'maxTimeMS' | 'maxTimeMSEnvLimit'>
) {
  return await Promise.all(
    Object.entries(fields).map(
      async ([key, field]) =>
        (await validateField(key, field.string, preferences)) !== false
    )
  ).then((results) => results.every((result) => result));
}
