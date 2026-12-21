import { EJSON } from 'bson';
import type { FavoriteQuery } from '@mongodb-js/my-queries-storage';
import type { SavedQueryAggregationThunkAction } from './index';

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
    {
      collation,
      filter,
      ...(hint != null && { hint }),
      limit,
      ...(maxTimeMS != null && { maxTimeMS }),
      project,
      skip,
      sort,
      ...(update != null && { update }),
    },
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
