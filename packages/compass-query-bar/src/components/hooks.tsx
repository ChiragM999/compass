import React, { useCallback, useContext, useMemo } from 'react';
import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import { cloneDeep } from 'lodash';
import type { Document } from 'mongodb';
import { useSelector, useStore } from '../stores/context';
import type { ChangeFilterEvent } from '../modules/change-filter';
import {
  applyFilterChange,
  isConditionBulkWriteBlocked,
  QueryBarActions,
} from '../stores/query-bar-reducer';
import { mapFormFieldsToQuery } from '../utils/query';
import type {
  PageValueSource,
  QueryBarThunkAction,
  RootState,
} from '../stores/query-bar-store';
import { isQueryEqual } from '../utils';
import type { BaseQuery } from '../constants/query-properties';
import { DEFAULT_QUERY_VALUES } from '../constants/query-bar-store';
import type QueryBar from './query-bar';

function NoOpQueryBarComponent() {
  return <></>;
}

const QueryBarComponentContext = React.createContext<
  React.FC<React.ComponentProps<typeof QueryBar>>
>(NoOpQueryBarComponent);

export const QueryBarComponentProvider = QueryBarComponentContext.Provider;

export const useQueryBarComponent = () => {
  return useContext(QueryBarComponentContext);
};

/**
 * Returns the current parsed query document derived from the field values in
 * the query bar
 */
export function useQueryBarQuery() {
  const fields = useSelector((state) => {
    return state.queryBar.fields;
  });
  return useMemo(() => {
    return mapFormFieldsToQuery(fields);
  }, [fields]);
}

/**
 * Returns a function that reads the current filter. Unlike `useQueryBarQuery`,
 * it doesn't re-render the component on every key typed in the query bar
 */
export function useGetQueryBarFilter() {
  const store = useStore();
  return useCallback(
    () => mapFormFieldsToQuery(store.getState().queryBar.fields).filter,
    [store]
  );
}

function selectFilterDraftIssue({ queryBar }: RootState) {
  const { fields, pendingParseFieldRequestIds, pendingHistoryRequestId } =
    queryBar;
  if (pendingHistoryRequestId !== null)
    return 'Wait for the query draft to finish loading.';
  const validatedFields: ('filter' | 'collation')[] = ['filter', 'collation'];
  for (const field of validatedFields) {
    if (pendingParseFieldRequestIds[field] !== undefined)
      return `Wait until the ${field} finishes checking.`;
    if (!fields[field].valid) return `Fix the invalid ${field} first.`;
  }
}

export function useFilterDraftIssue() {
  const store = useStore();
  return {
    issue: useSelector(selectFilterDraftIssue),
    getIssue: useCallback(
      () => selectFilterDraftIssue(store.getState()),
      [store]
    ),
  };
}

const DEFAULT_QUERY: BaseQuery = cloneDeep(DEFAULT_QUERY_VALUES);

function selectLastAppliedQuery(
  state: RootState,
  source: string | null = null
) {
  source ??= state.queryBar.lastAppliedQuery.source;
  return source
    ? (state.queryBar.lastAppliedQuery.query[source] ?? DEFAULT_QUERY)
    : DEFAULT_QUERY;
}

/**
 * Returns the query that was last applied (query bar field values at the moment
 * of "Apply" or "Reset" buttons being clicked). If `source` value is provided,
 * returns query last applied from a specific part of the application, otherwise
 * returns whatever was the last applied query in general
 */
export function useLastAppliedQuery(source: string | null = null) {
  return useSelector((state) => {
    return selectLastAppliedQuery(state, source);
  });
}

/**
 * Returns `true` if the last applied query for the provided `source` doesn't
 * match the last applied query bar disregarding the source that triggered the
 * "Apply"
 */
export function useIsLastAppliedQueryOutdated(source: string) {
  return useSelector((state) => {
    const lastApplied = selectLastAppliedQuery(state);
    const lastAppliedForSource = selectLastAppliedQuery(state, source);
    return !isQueryEqual(lastApplied, lastAppliedForSource);
  });
}

export function useChangeQueryBarQuery() {
  const store = useStore();
  return useCallback(
    <T extends ChangeFilterEvent['type']>(
      type: T,
      payload: Extract<ChangeFilterEvent, { type: T }>['payload']
    ) => {
      void store.dispatch(
        applyFilterChange({ type, payload } as ChangeFilterEvent)
      );
    },
    [store]
  );
}

export const queryBarServiceLocator = createServiceLocator(
  function useQueryBarServiceLocator() {
    const store = useStore();
    const changeQuery = useChangeQueryBarQuery();
    return {
      registerLoadedDocuments(read: () => Document[]) {
        const register: QueryBarThunkAction<() => void> = (
          _dispatch,
          _getState,
          services
        ) => {
          services.getLoadedDocuments = read;
          return () => {
            if (services.getLoadedDocuments === read) {
              services.getLoadedDocuments = undefined;
            }
          };
        };
        return store.dispatch(register);
      },
      registerPageValueSource(source: PageValueSource) {
        const register: QueryBarThunkAction<() => void> = (
          _dispatch,
          _getState,
          services
        ) => {
          services.pageValueSource = source;
          return () => {
            if (services.pageValueSource === source)
              services.pageValueSource = undefined;
          };
        };
        return store.dispatch(register);
      },
      enableConditionControls() {
        store.dispatch({
          type: QueryBarActions.EnableConditions,
          enabled: true,
        });
        return () =>
          store.dispatch({
            type: QueryBarActions.EnableConditions,
            enabled: false,
          });
      },
      isBulkWriteBlocked() {
        return isConditionBulkWriteBlocked(store.getState().queryBar);
      },
      subscribeToBulkWriteGuard(listener: () => void) {
        let blocked = isConditionBulkWriteBlocked(store.getState().queryBar);
        return store.subscribe(() => {
          const next = isConditionBulkWriteBlocked(store.getState().queryBar);
          if (next === blocked) return;
          blocked = next;
          listener();
        });
      },
      getFindRevision() {
        return store.getState().queryBar.applyId;
      },
      acknowledgeFind(revision: number) {
        store.dispatch({
          type: QueryBarActions.AcknowledgeConditionFind,
          applyId: revision,
        });
      },
      getCurrentQuery() {
        return mapFormFieldsToQuery(store.getState().queryBar.fields);
      },
      getLastAppliedQuery(source: string | null = null) {
        return selectLastAppliedQuery(store.getState(), source);
      },
      changeQuery,
    };
  },
  'queryBarServiceLocator'
);

type CompleteQueryBarService = ReturnType<typeof queryBarServiceLocator>;
type OptionalQueryBarServiceMethods =
  | 'registerPageValueSource'
  | 'enableConditionControls'
  | 'isBulkWriteBlocked'
  | 'subscribeToBulkWriteGuard'
  | 'getFindRevision'
  | 'acknowledgeFind';
export type QueryBarService = Omit<
  CompleteQueryBarService,
  OptionalQueryBarServiceMethods
> &
  Partial<Pick<CompleteQueryBarService, OptionalQueryBarServiceMethods>>;
