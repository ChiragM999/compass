import type { Action, Reducer } from 'redux';
import type Collection from '@mongodb-js/mongodb-collection-model';
import { isAction } from '../utils/is-action';

export type CollectionStats = {
  document_count?: number;
  pipeline?: unknown[];
  status?: Collection['status'];
};

export const INITIAL_STATE: CollectionStats = {
  document_count: undefined,
  pipeline: undefined,
  status: undefined,
};

export function pickCollectionStats(collection: Collection): CollectionStats {
  const { document_count, pipeline, status } = collection.toJSON();
  return {
    document_count,
    pipeline,
    status,
  };
}

const CollectionStatsActions = {
  CollectionStatsChanged:
    'compass-aggregations/collection-stats/CollectionStatsChanged',
} as const;

interface CollectionStatsChangedAction {
  type: typeof CollectionStatsActions.CollectionStatsChanged;
  collection: Collection;
}

const reducer: Reducer<CollectionStats, Action> = (
  state = INITIAL_STATE,
  action
) => {
  if (
    isAction<CollectionStatsChangedAction>(
      action,
      CollectionStatsActions.CollectionStatsChanged
    )
  ) {
    return {
      ...pickCollectionStats(action.collection),
    };
  }
  return state;
};

export const collectionStatsChanged = (
  collection: Collection
): CollectionStatsChangedAction => {
  return { type: CollectionStatsActions.CollectionStatsChanged, collection };
};

export default reducer;
