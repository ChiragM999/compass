import type { Document } from 'mongodb';
import { Decimal128, Double, Int32, Long, ObjectId } from 'bson';

const scalarTypes = [
  'bool',
  'int',
  'long',
  'double',
  'decimal',
  'date',
  'objectId',
  'string',
];
const specialTypes = ['missing', 'null', 'skipped'];
const skipped = { type: 'skipped', value: null };
const TOP_VALUES = 50;

export function buildCountValuesPipeline(
  filter: Document,
  path: readonly string[],
  mode: 'first' | 'all' = 'first'
): Document[] {
  if (
    path.length === 0 ||
    path.some(
      (part) =>
        !part ||
        /^[\d]+$/.test(part) ||
        part.startsWith('$') ||
        /[.\0]/.test(part)
    )
  ) {
    throw new Error('Invalid count field path');
  }

  const field = '$' + path.join('.');
  let bucket: Document = {
    $let: {
      vars: { type: { $type: field } },
      in: {
        $switch: {
          branches: [
            {
              case: { $eq: ['$$type', 'string'] },
              then: {
                $cond: [
                  { $lte: [{ $strLenBytes: field }, 256] },
                  { type: '$$type', value: field },
                  skipped,
                ],
              },
            },
            {
              case: { $in: ['$$type', scalarTypes] },
              then: { type: '$$type', value: field },
            },
            {
              case: { $in: ['$$type', ['missing', 'null']] },
              then: { type: '$$type', value: null },
            },
          ],
          default: skipped,
        },
      },
    },
  };
  for (let length = path.length - 1; length > 0; length--) {
    const parentType = { $type: '$' + path.slice(0, length).join('.') };
    bucket = {
      $switch: {
        branches: [
          { case: { $eq: [parentType, 'object'] }, then: bucket },
          { case: { $eq: [parentType, 'array'] }, then: skipped },
        ],
        default: { type: 'missing', value: null },
      },
    };
  }

  return [
    { $match: filter },
    ...(mode === 'first' ? [{ $limit: 2000 }] : []),
    { $project: { _id: 0, bucket } },
    { $group: { _id: '$bucket', count: { $sum: 1 } } },
    {
      $facet: {
        buckets: [
          { $match: { '_id.type': { $nin: specialTypes } } },
          { $sort: { count: -1, '_id.type': 1, '_id.value': 1 } },
          { $limit: TOP_VALUES + 1 },
        ],
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: '$count' },
              missing: sumType('missing'),
              null: sumType('null'),
              skipped: sumType('skipped'),
            },
          },
        ],
      },
    },
  ];
}

function sumType(type: string): Document {
  return { $sum: { $cond: [{ $eq: ['$_id.type', type] }, '$count', 0] } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCount(value: unknown): bigint {
  if (value instanceof Int32 || value instanceof Double) value = value.value;
  if (value instanceof Long) value = value.toBigInt();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === 'bigint' && value >= 0n) return value;
  throw new Error('Invalid count values result');
}

function readBucket(row: unknown) {
  if (isRecord(row) && isRecord(row._id)) {
    const { type, value } = row._id;
    const count = readCount(row.count);
    switch (type) {
      case 'bool':
        if (typeof value === 'boolean') return { type, value, count };
        break;
      case 'string':
        if (typeof value === 'string') return { type, value, count };
        break;
      case 'date':
        if (value instanceof Date) return { type, value, count };
        break;
      case 'objectId':
        if (value instanceof ObjectId) return { type, value, count };
        break;
      case 'int':
        if (typeof value === 'number' || value instanceof Int32)
          return { type, value, count };
        break;
      case 'double':
        if (typeof value === 'number' || value instanceof Double)
          return { type, value, count };
        break;
      case 'long':
        if (
          value instanceof Long ||
          typeof value === 'bigint' ||
          (typeof value === 'number' && Number.isSafeInteger(value))
        )
          return { type, value, count };
        break;
      case 'decimal':
        if (value instanceof Decimal128) return { type, value, count };
        break;
    }
  }
  throw new Error('Invalid count values result');
}

export function readCountValuesResult(rows: readonly unknown[]) {
  const [facet] = rows;
  if (
    rows.length !== 1 ||
    !isRecord(facet) ||
    !Array.isArray(facet.buckets) ||
    facet.buckets.length > TOP_VALUES + 1 ||
    !Array.isArray(facet.totals) ||
    facet.totals.length > 1
  ) {
    throw new Error('Invalid count values result');
  }

  const buckets: unknown[] = facet.buckets;
  const totals: unknown[] = facet.totals;
  const [summary] = totals;
  if (totals.length === 0 && buckets.length === 0) {
    return {
      buckets: [],
      capped: false,
      total: 0n,
      missing: 0n,
      null: 0n,
      skipped: 0n,
    };
  }
  if (!isRecord(summary)) throw new Error('Invalid count values result');

  return {
    buckets: buckets.slice(0, TOP_VALUES).map(readBucket),
    capped: buckets.length > TOP_VALUES,
    total: readCount(summary.total),
    missing: readCount(summary.missing),
    null: readCount(summary.null),
    skipped: readCount(summary.skipped),
  };
}
