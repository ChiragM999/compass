import { BSONError, BSONType, Double, Int32, Long, onDemand } from 'bson';
import type { DeserializeOptions } from 'bson';

type Time = number | Long | Int32 | Double | bigint | undefined;
export type TopTimes = [read: Time, write: Time, total: Time];

export type TopChartReply =
  | { times: Record<string, TopTimes | null> }
  | { totals: Record<string, unknown> };

function readTime(
  bytes: Uint8Array,
  offset: number,
  { promoteValues = true, promoteLongs = true, useBigInt64 }: DeserializeOptions
): Time | null {
  const { NumberUtils, parseToElements } = onDemand;
  let time: Time | null;
  for (const [type, start, length, valueOffset] of parseToElements(
    bytes,
    offset
  )) {
    if (
      length !== 4 ||
      bytes[start] !== 116 ||
      bytes[start + 1] !== 105 ||
      bytes[start + 2] !== 109 ||
      bytes[start + 3] !== 101
    ) {
      continue;
    }
    switch (type) {
      case BSONType.long: {
        if (useBigInt64) {
          time = NumberUtils.getBigInt64LE(bytes, valueOffset);
          break;
        }
        const low = NumberUtils.getInt32LE(bytes, valueOffset);
        const high = NumberUtils.getInt32LE(bytes, valueOffset + 4);
        // BSON promotes int64 values in the inclusive range [-2^53, 2^53].
        const number = high * 2 ** 32 + (low >>> 0);
        time =
          promoteValues &&
          promoteLongs &&
          (Math.abs(high) < 2 ** 21 ||
            high === -(2 ** 21) ||
            (high === 2 ** 21 && low === 0))
            ? number
            : new Long(low, high);
        break;
      }
      case BSONType.int: {
        const number = NumberUtils.getInt32LE(bytes, valueOffset);
        time = promoteValues ? number : new Int32(number);
        break;
      }
      case BSONType.double: {
        const number = NumberUtils.getFloat64LE(bytes, valueOffset);
        time = promoteValues ? number : new Double(number);
        break;
      }
      default:
        time = null;
    }
  }
  return time;
}

export function selectTopTimes(
  bytes: Uint8Array,
  options: DeserializeOptions = {}
): { times: Record<string, TopTimes | null>; namespaces: number } | undefined {
  if (!onDemand?.parseToElements) return;
  const { ByteUtils, parseToElements } = onDemand;
  const times: Record<string, TopTimes | null> = {};
  const key = (start: number, length: number) =>
    ByteUtils.toUTF8(bytes, start, start + length, false);
  try {
    let namespaces = 0;
    for (const [type, start, length, offset] of parseToElements(bytes)) {
      namespaces++;
      const ns = key(start, length);
      if (ns === 'note' || ns === '__proto__') continue;
      if (type !== BSONType.object) return;
      const fields = parseToElements(bytes, offset);
      let read: number | undefined;
      let write: number | undefined;
      let total: number | undefined;
      let empty = true;
      for (const [type, start, length, offset] of fields) {
        empty = false;
        switch (key(start, length)) {
          case 'readLock':
            read = type === BSONType.object ? offset : undefined;
            break;
          case 'writeLock':
            write = type === BSONType.object ? offset : undefined;
            break;
          case 'total':
            total = type === BSONType.object ? offset : undefined;
            break;
        }
      }
      if (empty) {
        times[ns] = null;
        continue;
      }
      if (read === undefined || write === undefined || total === undefined) {
        return;
      }
      const r = readTime(bytes, read, options);
      const w = readTime(bytes, write, options);
      const t = readTime(bytes, total, options);
      if (r === null || w === null || t === null) return;
      times[ns] = [r, w, t];
    }
    return { times, namespaces };
  } catch (error) {
    if (!(error instanceof BSONError)) throw error;
    return;
  }
}
