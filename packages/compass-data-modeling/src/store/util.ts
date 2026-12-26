import toNS from '@mongodb-js/mongodb-ns';
import type { AnyAction } from 'redux';
import type { DataModelingActions, DataModelingActionTypes } from './reducer';

export function isAction<T extends DataModelingActionTypes>(
  action: AnyAction,
  type: T
): action is Extract<DataModelingActions, { type: T }> {
  return action.type === type;
}

export function getDiagramCollections(
  entries: { name: string; type?: unknown }[]
) {
  const collections: string[] = [];
  const excludedViews: string[] = [];
  for (const { name, type } of entries) {
    if (toNS(name).specialish) continue;
    if (type === 'view') excludedViews.push(name);
    else collections.push(name);
  }
  return { collections, excludedViews };
}

export function getErrorCode(error: unknown): number | undefined {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'number' &&
    Number.isSafeInteger(error.code)
  ) {
    return error.code;
  }
}
