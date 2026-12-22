import type { Reducer, AnyAction, Action } from 'redux';
import type Collection from '@mongodb-js/mongodb-collection-model';

function isAction<A extends AnyAction>(
  action: AnyAction,
  type: A['type']
): action is A {
  return action.type === type;
}

export function extractCollectionStats(
  collection: Collection
): CollectionStats {
  const { index_count, index_size, pipeline, status } = collection.toJSON();
  return {
    index_count,
    index_size,
    pipeline,
    status,
  };
}

export type CollectionStats = Pick<
  Collection,
  'index_count' | 'index_size' | 'pipeline'
> & { status?: Collection['status'] };

const StatsActions = {
  CollectionStatsChanged: 'compass-indexes/CollectionStatsChanged',
} as const;

interface CollectionStatsChangedAction {
  type: typeof StatsActions.CollectionStatsChanged;
  collection: Collection;
}

const reducer: Reducer<CollectionStats | null, Action> = (
  state = null,
  action
) => {
  if (
    isAction<CollectionStatsChangedAction>(
      action,
      StatsActions.CollectionStatsChanged
    )
  ) {
    return extractCollectionStats(action.collection);
  }
  return state;
};

export const collectionStatsChanged = (
  collection: Collection
): CollectionStatsChangedAction => {
  return { type: StatsActions.CollectionStatsChanged, collection };
};

export default reducer;
