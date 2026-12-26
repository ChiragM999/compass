import React, { useCallback, useLayoutEffect } from 'react';
import { EJSON } from 'bson';
import { isEqual } from 'lodash';
import {
  getLinkElementPath,
  useCurrentValueRef,
  type ContextMenuItem,
} from '@mongodb-js/compass-components';
import {
  useGetQueryBarFilter,
  useFilterDraftIssue,
  useQueryBarQuery,
} from '@mongodb-js/compass-query-bar';
import type { Element } from '@mongodb-js/hadron-document';
import { useAddFieldQueryValue } from '../hooks/use-update-field-query';
import {
  buildCountValuesPipeline,
  readCountValuesResult,
} from '../utils/count-values';
import { queryCollation, type CrudStore } from '../stores/crud-store';
import {
  DOCUMENTS_STATUS_ERROR,
  DOCUMENTS_STATUS_FETCHING,
} from '../constants/documents-statuses';
import {
  CountValuesPanel,
  countBucketValue,
  type CountValuesBucket,
  useCountValues,
} from './count-values-panel';

function canCountPath(path: (string | number)[]): path is string[] {
  return path.every(
    (part) =>
      typeof part === 'string' &&
      !!part &&
      !/^\d+$/.test(part) &&
      !part.startsWith('$') &&
      !/[.\0]/.test(part)
  );
}

export function useDocumentCountValues(
  store: CrudStore,
  resultId: number | string,
  enabled: boolean,
  paneRef: React.RefObject<HTMLDivElement>
) {
  const count = useCountValues(resultId, enabled);
  const latest = useCurrentValueRef({ start: count.start, enabled, resultId });
  const menuItem = useCallback(
    (element: Element, anchor?: HTMLElement): ContextMenuItem | undefined => {
      const current = latest.current;
      const { displayedQuery, docs, ns } = store.state;
      const service = store.dataService;
      if (!current.enabled || !displayedQuery || !service?.isConnected?.())
        return;
      const { uuid, path } = getLinkElementPath(element);
      if (
        !path.length ||
        !canCountPath(path) ||
        !docs?.some((doc) => doc.uuid === uuid) ||
        element.isInternalField() ||
        element.isRemoved() ||
        element.isAdded() ||
        element.isModified() ||
        element.isValueDecrypted() ||
        !element.isCurrentTypeValid()
      )
        return;
      for (
        let parent = element.parent;
        parent && !parent.isRoot();
        parent = parent.parent
      ) {
        if (
          parent.isRemoved() ||
          parent.isAdded() ||
          parent.isModified() ||
          parent.isValueDecrypted()
        )
          return;
      }
      const field = path.join('.');
      if (
        Object.entries(displayedQuery.project ?? {}).some(
          ([key, value]) =>
            (key === field ||
              key.startsWith(field + '.') ||
              field.startsWith(key + '.')) &&
            value !== 0 &&
            value !== 1 &&
            value !== true &&
            value !== false
        )
      )
        return;

      function isCurrent() {
        const state = store.state;
        return (
          latest.current.enabled &&
          latest.current.resultId === current.resultId &&
          !store.disposed &&
          service.isConnected() &&
          String(state.resultId) === String(current.resultId) &&
          state.ns === ns &&
          state.displayedQuery === displayedQuery &&
          state.status !== DOCUMENTS_STATUS_FETCHING &&
          state.status !== DOCUMENTS_STATUS_ERROR
        );
      }

      return {
        label: 'Count values',
        onAction: () => {
          if (!isCurrent()) return;
          const filter = displayedQuery.filter ?? {};
          const collation = queryCollation(displayedQuery.collation);
          const preferences = store.preferences.getPreferences();
          const maxTimeMS = Math.min(
            5000,
            ...[
              displayedQuery.maxTimeMS,
              preferences.maxTimeMS,
              preferences.maxTimeMSEnvLimit,
            ].filter(
              (limit): limit is number =>
                typeof limit === 'number' && Number.isFinite(limit) && limit > 0
            )
          );
          current.start({
            anchor: (
              anchor ??
              paneRef.current?.querySelector(
                `[data-document-element][data-id="${element.uuid}"] [data-testid="hadron-document-element-value"]`
              )
            )?.getBoundingClientRect(),
            namespace: ns,
            field,
            appliedFilter: EJSON.stringify(filter, null, 2, { relaxed: false }),
            maxTimeMS,
            run: async ({ mode, maxTimeMS, signal }) => {
              if (!isCurrent()) throw new Error('Documents changed');
              const rows = await service.aggregate(
                ns,
                buildCountValuesPipeline(filter, path, mode),
                {
                  collation,
                  maxTimeMS,
                  allowDiskUse: false,
                  promoteValues: false,
                },
                { abortSignal: signal }
              );
              if (!isCurrent()) throw new Error('Documents changed');
              return readCountValuesResult(rows);
            },
          });
        },
      };
    },
    [latest, paneRef, store]
  );
  return { ...count, menuItem };
}

export function DocumentCountValuesPanel({
  count,
  store,
}: {
  count: ReturnType<typeof useDocumentCountValues>;
  store: CrudStore;
}) {
  const draft = useQueryBarQuery();
  const getFilter = useGetQueryBarFilter();
  const { issue, getIssue } = useFilterDraftIssue();
  const addValue = useAddFieldQueryValue();
  const close = count.close;
  const service = store.dataService;
  useLayoutEffect(() => {
    service?.on?.('close', close);
    return () => {
      service?.off?.('close', close);
    };
  }, [service, close]);
  if (!count.session) return null;
  const applied = store.state.displayedQuery;
  const appliedFilter = applied?.filter ?? {};
  const draftChanged =
    !isEqual(draft.filter ?? {}, appliedFilter) ||
    !isEqual(draft.collation ?? null, applied?.collation ?? null);
  function canFilter(field: string, bucket: CountValuesBucket) {
    const filter = getFilter();
    return (
      !issue &&
      !getIssue() &&
      !draftChanged &&
      !store.queryBar.isBulkWriteBlocked?.() &&
      !store.hasUnsavedEdits() &&
      isEqual(filter ?? {}, appliedFilter) &&
      !(field in (filter ?? {})) &&
      (!(bucket.value instanceof Date) ||
        Number.isFinite(bucket.value.getTime()))
    );
  }
  return (
    <CountValuesPanel
      session={count.session}
      close={count.close}
      stop={count.stop}
      execute={count.execute}
      draftChanged={draftChanged}
      filterDraftIssue={issue}
      canFilterValue={canFilter}
      onFilterValue={(field, bucket) => {
        if (canFilter(field, bucket)) addValue(field, countBucketValue(bucket));
      }}
    />
  );
}
