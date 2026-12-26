import { UUID } from 'bson';
import { CompassWebPreferencesAccess } from '@mongodb-js/compass-preferences-model/provider';
import { fetchItems, type Item } from './aggregations-queries-items';
import { type BundleItem, MAX_BUNDLE_NAME_LENGTH } from './saved-items-bundle';
import type { SavedQueryAggregationThunkAction } from '.';

export type ConflictPolicy = 'skip' | 'rename';
export type ImportRow = {
  item: BundleItem;
  name: string | null;
  issue?: string;
};
export type ImportResult = {
  saved: string[];
  skipped: string[];
  failed: string[];
};

type SavedItemName = Pick<BundleItem, 'name' | 'namespace' | 'type'>;

function scopedName(
  { namespace, type, name: original }: SavedItemName,
  name = original
) {
  return JSON.stringify([namespace, type, name]);
}

export function getSavedItemName(item: Item): SavedItemName {
  return {
    name: item.name,
    namespace:
      item.type === 'aggregation' ? item.aggregation.namespace : item.query._ns,
    type: item.type,
  };
}

export function planImport(
  items: BundleItem[],
  existingItems: Iterable<SavedItemName>,
  policy: ConflictPolicy
): ImportRow[] {
  const names = new Set(Array.from(existingItems, (item) => scopedName(item)));
  // Keep names that can be imported as-is available for their original items.
  const reserved = new Set(items.map((item) => scopedName(item)));
  const nextCopy = new Map<string, number>();
  return items.map((item) => {
    if (item.name.length > MAX_BUNDLE_NAME_LENGTH) {
      return { item, name: null, issue: 'Name is longer than 200 characters' };
    }
    if (item.type === 'aggregation' && !item.validPipeline) {
      return {
        item,
        name: null,
        issue: 'Invalid pipeline syntax or stage list',
      };
    }
    if (item.type === 'invalid') {
      return { item, name: null, issue: item.issue };
    }
    let name = item.name;
    if (names.has(scopedName(item, name))) {
      if (policy === 'skip') {
        return { item, name: null };
      }
      const stem = name.slice(0, MAX_BUNDLE_NAME_LENGTH - 12);
      const stemKey = scopedName(item, stem);
      let copy = nextCopy.get(stemKey) ?? 2;
      let candidateKey: string;
      do {
        const suffix = ` (${copy++})`;
        name = stem + suffix;
        candidateKey = scopedName(item, name);
      } while (names.has(candidateKey) || reserved.has(candidateKey));
      nextCopy.set(stemKey, copy);
    }
    names.add(scopedName(item, name));
    return { item, name };
  });
}

export const importSavedItems =
  (
    rows: ImportRow[],
    signal: AbortSignal
  ): SavedQueryAggregationThunkAction<Promise<ImportResult>> =>
  async (
    dispatch,
    _getState,
    { queryStorage, pipelineStorage, preferencesAccess }
  ) => {
    const { enableMyQueries, enableImportExport } =
      preferencesAccess.getPreferences();
    if (
      preferencesAccess instanceof CompassWebPreferencesAccess ||
      !enableMyQueries ||
      !enableImportExport ||
      !queryStorage ||
      !pipelineStorage
    ) {
      throw new Error('Saved item import is unavailable.');
    }

    const [queries, pipelines] = await Promise.all([
      queryStorage.loadAll(),
      pipelineStorage.loadAll(),
    ]);
    const names = new Set([
      ...queries.map((query) =>
        scopedName({
          name: query._name,
          type: query.update ? 'updatemany' : 'query',
          namespace: query._ns,
        })
      ),
      ...pipelines.map(({ name, namespace }) =>
        scopedName({ name, namespace, type: 'aggregation' })
      ),
    ]);
    const result: ImportResult = { saved: [], skipped: [], failed: [] };
    for (const { item, name } of rows) {
      if (signal.aborted) {
        break;
      }
      if (
        name === null ||
        item.type === 'invalid' ||
        names.has(scopedName(item, name))
      ) {
        result.skipped.push(name ?? item.name);
        continue;
      }
      try {
        if (item.type === 'aggregation') {
          const { namespace, pipelineText, comments, collationString } = item;
          if (
            !(await pipelineStorage.create({
              id: new UUID().toString(),
              name,
              namespace,
              pipelineText,
              comments,
              collationString,
              autoPreview: false,
            }))
          ) {
            throw new Error('Could not save the pipeline.');
          }
        } else {
          await queryStorage.saveQuery({
            ...item.query,
            _name: name,
            _ns: item.namespace,
          });
        }
        names.add(scopedName(item, name));
        result.saved.push(name);
      } catch {
        result.failed.push(name);
      }
    }
    if (!signal.aborted && result.saved.length > 0) {
      await dispatch(fetchItems());
    }
    return result;
  };
