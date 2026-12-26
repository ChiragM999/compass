import { EJSON, Long, Timestamp } from 'bson';
import type { FavoriteQuery } from '@mongodb-js/my-queries-storage';
import { mapValues } from '@mongodb-js/my-queries-storage/provider';
import type { SavedQueryAggregationThunkAction } from './index';

// Relaxed EJSON rounds a Long that a JavaScript number cannot hold.
function keepLargeLong(value: unknown): unknown {
  return value instanceof Long &&
    !(value instanceof Timestamp) &&
    !Number.isSafeInteger(value.toNumber())
    ? { $numberLong: value.toString() }
    : value;
}

function formatQuery(query: FavoriteQuery) {
  const {
    collation,
    filter,
    hint,
    limit,
    maxTimeMS,
    project,
    skip,
    sort,
    update,
  } = query;
  return EJSON.stringify(
    mapValues(
      {
        collation,
        filter,
        ...((hint ?? null) !== null && { hint }),
        limit,
        ...((maxTimeMS ?? null) !== null && { maxTimeMS }),
        project,
        skip,
        sort,
        ...((update ?? null) !== null && { update }),
      },
      keepLargeLong
    ),
    undefined,
    2
  );
}

export function copyToClipboard(
  id: string
): SavedQueryAggregationThunkAction<Promise<void>> {
  return async (_dispatch, getState, { track }) => {
    const {
      savedItems: { items },
    } = getState();

    const item = items.find((item) => item.id === id);

    if (!item) {
      return;
    }

    track(
      item.type === 'aggregation'
        ? 'Aggregation Copied'
        : 'Query History Favorite Copied',
      {
        id: item.id,
        screen: 'my_queries',
      }
    );

    const copyStr =
      item.type === 'aggregation'
        ? item.aggregation.pipelineText
        : formatQuery(item.query);

    await navigator.clipboard.writeText(copyStr);
  };
}
