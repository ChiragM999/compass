import { isPlainObject } from 'lodash';

const MAX_OBJECT_ID_SECOND = 0xffffffff;

const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[Tt]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|z|[+-]\d{2}:?\d{2})?)?$/;

function dateToSecond(value: string): number | undefined {
  const parts = ISO_DATE.exec(value);
  if (!parts) return;
  const [, year, month, day, offset] = parts;
  const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (
    calendar.getUTCMonth() + 1 !== Number(month) ||
    calendar.getUTCDate() !== Number(day)
  ) {
    return;
  }
  const time = Date.parse(value.length === 10 || offset ? value : `${value}Z`);
  return Math.floor(time / 1000);
}

function objectIdHex(second: number): string | undefined {
  if (
    Number.isInteger(second) &&
    second >= 0 &&
    second <= MAX_OBJECT_ID_SECOND
  ) {
    return second.toString(16).padStart(8, '0') + '0000000000000000';
  }
}

export function rewriteObjectIdDates(source: string) {
  const converted: string[] = [];
  if (!source.includes('ObjectId')) return { source, converted };

  const tokens =
    /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`(?:\\[\s\S]|[^`\\])*`|\/(?:\\[^\r\n]|\[(?:\\[^\r\n]|[^\]\\\r\n])*\]|[^/[\\\r\n])+\/[a-z]*|[$_\p{ID_Continue}]+|[^\s]/gu;
  const call = /^\s*\(\s*(['"])([^'"\\]*)\1\s*\)/;
  let previous = '';
  let lastReplacement = 0;
  const result: string[] = [];
  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    const [value] = token;
    if (
      value === 'ObjectId' &&
      previous !== '.' &&
      previous !== '#' &&
      previous !== '\\'
    ) {
      const match = call.exec(source.slice(tokens.lastIndex));
      const second = match && dateToSecond(match[2]);
      const hex = typeof second === 'number' ? objectIdHex(second) : undefined;
      if (hex && match) {
        const start = tokens.lastIndex + match[0].indexOf(match[1]) + 1;
        result.push(source.slice(lastReplacement, start), hex);
        converted.push(hex);
        lastReplacement = start + match[2].length;
      }
    }
    if (!/^\s|^\/[/*]/.test(value)) previous = value;
  }
  result.push(source.slice(lastReplacement));
  return { source: result.join(''), converted };
}

function isDocument(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

const objectIdText = /^[\da-f]{24}$/i;

function isIdText(value: unknown): value is string {
  return typeof value === 'string' && objectIdText.test(value);
}

function hasConflictingMembership(condition: Record<string, unknown>): boolean {
  return (
    isIdText(condition.$eq) &&
    Array.isArray(condition.$in) &&
    Object.hasOwn(condition, '$not')
  );
}

export function convertIdDateBounds(
  filter: unknown,
  makeObjectId: (hex: string) => unknown,
  shouldConvert: () => boolean = () => true
): { filter: unknown; converted: string[] } {
  const converted: string[] = [];
  let allowed: boolean | undefined;

  function condition(value: unknown, nested = false): unknown {
    if (!isDocument(value) || (nested && hasConflictingMembership(value))) {
      return value;
    }
    const result = { ...value };
    const bounds = [
      { output: '$gte', strict: '$gt', inclusive: '$gte', lower: true },
      { output: '$lt', strict: '$lt', inclusive: '$lte', lower: false },
    ];
    for (const { output, strict, inclusive, lower } of bounds) {
      const operators = [strict, inclusive].filter((key) =>
        Object.hasOwn(value, key)
      );
      if (!operators.length) continue;
      const seconds = operators.map((key) => {
        const date = value[key];
        if (!(date instanceof Date)) return Number.NaN;
        const time = date.getTime() / 1000;
        return key === '$gt' || key === '$lte'
          ? Math.floor(time) + 1
          : Math.ceil(time);
      });
      if (seconds.some((second) => !Number.isFinite(second))) continue;
      const second = lower ? Math.max(...seconds) : Math.min(...seconds);
      const exceedsRange = second > MAX_OBJECT_ID_SECOND;
      const hex = exceedsRange
        ? 'f'.repeat(24)
        : objectIdHex(Math.max(second, 0));
      if (!hex || !(allowed ??= shouldConvert())) continue;
      for (const key of operators) delete result[key];
      result[exceedsRange ? (lower ? '$gt' : '$lte') : output] =
        makeObjectId(hex);
      converted.push(hex);
    }
    if (Object.hasOwn(value, '$not')) result.$not = condition(value.$not, true);
    return result;
  }

  function predicate(value: unknown): unknown {
    if (!isDocument(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, part]) => {
        if (key === '_id') return [key, condition(part)];
        if (['$and', '$or', '$nor'].includes(key) && Array.isArray(part)) {
          return [key, part.map(predicate)];
        }
        if (key === '$not') return [key, predicate(part)];
        return [key, part];
      })
    );
  }

  const updated = predicate(filter);
  return { filter: converted.length ? updated : filter, converted };
}

type FieldTypeReader = (path: string) => readonly string[];
const comparisons = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte']);
const ranges = new Set(['$gt', '$gte', '$lt', '$lte']);
const logicalOperators = new Set(['$and', '$or', '$nor']);

export function convertFilterObjectIds(
  input: unknown,
  getFieldTypes: FieldTypeReader,
  makeObjectId: (hex: string) => unknown,
  hasOnlyLoadedObjectIds: (path: string) => boolean = () => false
) {
  const convertedText = new Set<string>();
  const conversionPaths = {
    searching: new Set<string>(),
    excluding: new Set<string>(),
    comparing: new Set<string>(),
  };

  function canMatchObjectIds(path: string) {
    const types = getFieldTypes(path);
    return (
      !types.length || types.includes('String') || types.includes('ObjectId')
    );
  }

  function objectId(
    value: string,
    path: string,
    kind: keyof typeof conversionPaths,
    negated: boolean
  ) {
    convertedText.add(path);
    const effectiveKind =
      !negated || kind === 'comparing'
        ? kind
        : kind === 'searching'
          ? 'excluding'
          : 'searching';
    conversionPaths[effectiveKind].add(path);
    return makeObjectId(value);
  }

  function condition(value: unknown, path: string, negated: boolean): unknown {
    const convertEquality = () => canMatchObjectIds(path);
    if (isIdText(value) && convertEquality()) {
      return { $in: [value, objectId(value, path, 'searching', negated)] };
    }
    // A nested value predicate cannot add another $not to represent a second membership test.
    if (!isDocument(value) || hasConflictingMembership(value)) return value;

    const entries: [string, unknown][] = [];
    for (const [key, item] of Object.entries(value)) {
      if (key === '$not' && isDocument(item)) {
        entries.push([key, condition(item, path, !negated)]);
      } else if (key === '$elemMatch' && isDocument(item)) {
        const isElementPredicate = Object.keys(item).some(
          (operator) =>
            comparisons.has(operator) ||
            ['$in', '$nin', '$not', '$elemMatch'].includes(operator)
        );
        entries.push([
          key,
          isElementPredicate
            ? condition(item, path, negated)
            : predicate(item, path, negated),
        ]);
      } else if (
        (key === '$in' || key === '$nin') &&
        Array.isArray(item) &&
        (item.some(isIdText) || (key === '$nin' && isIdText(value.$ne))) &&
        convertEquality()
      ) {
        const extraExclusions =
          key === '$nin' && isIdText(value.$ne) ? [value.$ne] : [];
        entries.push([
          key,
          [...item, ...extraExclusions].flatMap((entry) =>
            isIdText(entry)
              ? [
                  entry,
                  objectId(
                    entry,
                    path,
                    key === '$nin' ? 'excluding' : 'searching',
                    negated
                  ),
                ]
              : [entry]
          ),
        ]);
      } else if (
        (key === '$eq' || key === '$ne') &&
        isIdText(item) &&
        convertEquality()
      ) {
        const arrayOperator = key === '$eq' ? '$in' : '$nin';
        if (!Array.isArray(value[arrayOperator])) {
          entries.push([
            arrayOperator,
            [
              item,
              objectId(
                item,
                path,
                key === '$ne' ? 'excluding' : 'searching',
                negated
              ),
            ],
          ]);
        } else if (key === '$eq') {
          entries.push([
            '$not',
            { $nin: [item, objectId(item, path, 'searching', negated)] },
          ]);
        }
      } else if (
        ranges.has(key) &&
        isIdText(item) &&
        hasOnlyLoadedObjectIds(path)
      ) {
        entries.push([key, objectId(item, path, 'comparing', negated)]);
      } else {
        entries.push([key, item]);
      }
    }
    return Object.fromEntries(entries);
  }

  function predicate(value: unknown, prefix = '', negated = false): unknown {
    if (!isDocument(value)) return value;
    const extra: Record<string, unknown>[] = [];
    const result = Object.fromEntries(
      Object.entries(value).map(([key, part]) => {
        if (logicalOperators.has(key) && Array.isArray(part)) {
          return [
            key,
            part.map((item) =>
              predicate(item, prefix, key === '$nor' ? !negated : negated)
            ),
          ];
        }
        if (key === '$not') return [key, predicate(part, prefix, !negated)];
        if (key.startsWith('$')) return [key, part];
        const path = joinPath(prefix, key);
        if (
          isDocument(part) &&
          isIdText(part.$eq) &&
          Array.isArray(part.$in) &&
          canMatchObjectIds(path)
        ) {
          const { $eq, ...rest } = part;
          extra.push({
            [key]: {
              $in: [$eq, objectId(part.$eq, path, 'searching', negated)],
            },
          });
          return [key, condition(rest, path, negated)];
        }
        return [key, condition(part, path, negated)];
      })
    );
    if (!extra.length) return result;
    return { $and: [result, ...extra] };
  }

  const dates = convertIdDateBounds(input, makeObjectId, () =>
    hasOnlyLoadedObjectIds('_id')
  );
  const filter = predicate(dates.filter);
  return {
    filter: convertedText.size ? filter : dates.filter,
    convertedDates: dates.converted,
    convertedText: [...convertedText],
    conversionPaths: {
      searching: [...conversionPaths.searching],
      excluding: [...conversionPaths.excluding],
      comparing: [...conversionPaths.comparing],
    },
  };
}

function joinPath(prefix: string, key: string) {
  return prefix ? `${prefix}.${key}` : key;
}
