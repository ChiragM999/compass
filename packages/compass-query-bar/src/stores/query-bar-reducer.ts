import type { Action, Reducer } from 'redux';
import { cloneDeep, isEmpty, omit, omitBy, pick } from 'lodash';
import type { Document } from 'mongodb';
import type {
  RecentQuery,
  FavoriteQuery,
} from '@mongodb-js/my-queries-storage';
import { QueryTooLargeError } from '@mongodb-js/my-queries-storage/provider';
import { getConditionRanges } from '@mongodb-js/compass-editor';
import { UUID } from 'bson';
import { rewriteObjectIdDates } from '@mongodb-js/compass-field-store';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import {
  DEFAULT_FIELD_VALUES,
  DEFAULT_QUERY_VALUES,
} from '../constants/query-bar-store';
import type {
  QueryProperty,
  BaseQuery,
  QueryFormFields,
  FormField,
} from '../constants/query-properties';
import { QUERY_PROPERTIES } from '../constants/query-properties';
import {
  convertQueryForFind,
  mapFormFieldsToQuery,
  mapQueryToFormFields,
  getDefaultFormFields,
  isEqualDefaultQuery,
  doesQueryHaveExtraOptionsSet,
} from '../utils/query';
import {
  isQueryFieldsValid,
  normalizeQuerySort,
  isQueryValid,
  validateField,
  validateFilter,
} from '../utils/validate-query';
import type { FilterDiagnostic } from '../utils/validate-query';
import type { ChangeFilterEvent } from '../modules/change-filter';
import { changeFilter } from '../modules/change-filter';
import { getQueryAttributes, isAction, isQueryEqual } from '../utils';
import type { AIQuerySucceededAction } from './ai-query-reducer';
import { AIQueryActionTypes } from './ai-query-reducer';
import type { QueryBarThunkAction } from './query-bar-store';

export type AppliedFilter = {
  text: string;
  filter: BaseQuery['filter'];
  dates: string[];
  convertedText: string[];
  conversionPaths: ReturnType<typeof convertQueryForFind>['conversionPaths'];
  canUndo: boolean;
};

type ConditionRanges = NonNullable<ReturnType<typeof getConditionRanges>>;
type Conditions = ConditionRanges & {
  original: QueryFormFields['filter'];
  unconvertedFilterText?: string;
  appliedFilter?: AppliedFilter;
  disabledIndexes: number[];
};

type QueryBarState = {
  isReadonlyConnection: boolean;
  fields: QueryFormFields;
  filterDiagnostic?: FilterDiagnostic;
  conditionsAvailable?: boolean;
  conditions?: Conditions;
  conditionWritesNeedFind?: boolean;
  conditionFindRevision?: number;
  conditionResultsStale?: boolean;
  pendingParseFieldRequestIds: Partial<Record<QueryProperty, string>>;
  // Tracked separately from the field requests so that cancelling a history
  // query never discards the validation of a field edited before it.
  pendingHistoryRequestId: string | null;
  lastFilterChangeRequestId: string | null;
  // The editor only reports a lint violation when it changes, so the diagnosed
  // text is kept to stop a later parse of that text from marking it valid
  unsafeIntegerFilterString: string | null;
  unconvertedFilterText?: string;
  appliedFilter?: AppliedFilter;
  expanded: boolean;
  serverVersion: string;
  lastAppliedQuery: {
    source: string | null;
    query: Record<string, BaseQuery | null>;
  };
  /**
   * For testing purposes only, allows to track whether or not apply button was
   * clicked or not
   */
  applyId: number;
  namespace: string;
  host?: string;
  recentQueries: RecentQuery[];
  recentQueryRequestId?: string;
  queryTooLargeToKeep?: boolean;
  favoriteQueries: FavoriteQuery[];
  isInterpretLoading: boolean;
};

export const INITIAL_STATE: QueryBarState = {
  isReadonlyConnection: false,
  fields: getDefaultFormFields(),
  pendingParseFieldRequestIds: {},
  pendingHistoryRequestId: null,
  lastFilterChangeRequestId: null,
  unsafeIntegerFilterString: null,
  expanded: false,
  serverVersion: '3.6.0',
  lastAppliedQuery: { source: null, query: {} },
  applyId: 0,
  namespace: '',
  recentQueries: [],
  favoriteQueries: [],
  isInterpretLoading: false,
};

export const QueryBarActions = {
  EnableConditions: 'compass-query-bar/EnableConditions',
  ToggleCondition: 'compass-query-bar/ToggleCondition',
  FinishConditions: 'compass-query-bar/FinishConditions',
  AcknowledgeConditionFind: 'compass-query-bar/AcknowledgeConditionFind',
  ChangeReadonlyConnectionStatus:
    'compass-query-bar/ChangeReadonlyConnectionStatus',
  ToggleQueryOptions: 'compass-query-bar/ToggleQueryOptions',
  ChangeFieldText: 'compass-query-bar/ChangeFieldText',
  ChangeField: 'compass-query-bar/ChangeField',
  QueryUnsafeIntegerReceived: 'compass-query-bar/QueryUnsafeIntegerReceived',
  SetQueryStarted: 'compass-query-bar/SetQueryStarted',
  SetQueryFinished: 'compass-query-bar/SetQueryFinished',
  FilterChangeStarted: 'compass-query-bar/FilterChangeStarted',
  ApplyQuery: 'compass-query-bar/ApplyQuery',
  ResetQuery: 'compass-query-bar/ResetQuery',
  ApplyFromHistoryStarted: 'compass-query-bar/ApplyFromHistoryStarted',
  ApplyFromHistoryFinished: 'compass-query-bar/ApplyFromHistoryFinished',
  RecentQueriesFetchStarted: 'compass-query-bar/RecentQueriesFetchStarted',
  RecentQueriesFetched: 'compass-query-bar/RecentQueriesFetched',
  RecentQueriesRemoved: 'compass-query-bar/RecentQueriesRemoved',
  QueryTooLargeChanged: 'compass-query-bar/QueryTooLargeChanged',
  FavoriteQueriesFetched: 'compass-query-bar/FavoriteQueriesFetched',
  InterpretStarted: 'compass-query-bar/InterpretStarted',
  InterpretFinished: 'compass-query-bar/InterpretFinished',
} as const;

type ChangeReadonlyConnectionStatusAction = {
  type: typeof QueryBarActions.ChangeReadonlyConnectionStatus;
  readonly: boolean;
};

type ToggleQueryOptionsAction = {
  type: typeof QueryBarActions.ToggleQueryOptions;
  force?: boolean;
};

export const toggleQueryOptions = (
  force?: boolean
): ToggleQueryOptionsAction => {
  return { type: QueryBarActions.ToggleQueryOptions, force };
};

type ChangeFieldTextAction = {
  type: typeof QueryBarActions.ChangeFieldText;
  name: QueryProperty;
  string: string;
  requestId: string;
};

type ChangeFieldValueAction<T = QueryProperty> = {
  type: typeof QueryBarActions.ChangeField;
  name: T;
  value: FormField<T>;
  filterDiagnostic?: FilterDiagnostic;
  requestId: string;
};

export function hasPendingFieldValidation(state: QueryBarState): boolean {
  return (
    Object.keys(state.pendingParseFieldRequestIds).length > 0 ||
    state.pendingHistoryRequestId !== null
  );
}

// Filter changes update `filter.value` right away, so only a pending text edit
// or query leaves it behind the text that is about to replace it
function isFilterValueOutdated(state: QueryBarState): boolean {
  const requestId = state.pendingParseFieldRequestIds.filter;
  return (
    requestId !== undefined && requestId !== state.lastFilterChangeRequestId
  );
}

type QueryUnsafeIntegerReceivedAction = {
  type: typeof QueryBarActions.QueryUnsafeIntegerReceived;
};

export function unsafeIntegerReceived(
  name: QueryProperty
): QueryBarThunkAction<void, QueryUnsafeIntegerReceivedAction> {
  return (dispatch) => {
    if (name === 'filter') {
      dispatch({
        type: QueryBarActions.QueryUnsafeIntegerReceived,
      });
    }
  };
}

export const openDateShortcutSettings = (): QueryBarThunkAction<void> => {
  return (_dispatch, _getState, { globalAppRegistry }) => {
    globalAppRegistry.emit('open-compass-settings', 'data');
  };
};

export const changeField = (
  name: QueryProperty,
  stringValue: string,
  conditions?: Conditions
): QueryBarThunkAction<
  Promise<void>,
  ChangeFieldTextAction | ChangeFieldValueAction
> => {
  return async (dispatch, getState, { preferences }) => {
    if (name === 'filter' && getState().queryBar.conditions !== conditions)
      return;
    const requestId = new UUID().toString();
    dispatch({
      type: QueryBarActions.ChangeFieldText,
      name,
      string: stringValue,
      requestId,
    });
    const validation =
      name === 'filter'
        ? await validateFilter(stringValue)
        : {
            value: await validateField(name, stringValue, {
              maxTimeMS: preferences.getPreferences().maxTimeMS ?? undefined,
              maxTimeMSEnvLimit: preferences.getPreferences().maxTimeMSEnvLimit,
            }),
            diagnostic: undefined,
          };
    const parsedValue =
      conditions?.unconvertedFilterText !== undefined &&
      validation.value !== false
        ? getActiveSavedFilter(conditions)
        : validation.value;
    const isValid = parsedValue !== false;
    dispatch({
      type: QueryBarActions.ChangeField,
      name,
      requestId,
      filterDiagnostic: validation.diagnostic,
      value: {
        string: stringValue,
        valid: isValid,
        value: isValid ? parsedValue : getState().queryBar.fields[name].value,
      },
    });
  };
};

function getActiveSavedFilter(conditions: Conditions): Document {
  const { original, and, ranges, disabledIndexes } = conditions;
  const included = (index: number) => !disabledIndexes.includes(index);
  if (disabledIndexes.length === ranges.length) return {};
  if (and && Array.isArray(original.value.$and)) {
    return {
      $and: original.value.$and.filter((_value: unknown, index: number) =>
        included(index)
      ),
    };
  }
  return Object.fromEntries(
    ranges
      .filter((_range, index) => included(index))
      .map(({ field }) => [field, original.value[field]])
  );
}

type ToggleConditionAction = {
  type: typeof QueryBarActions.ToggleCondition;
  conditions: Conditions;
};
type FinishConditionsAction = {
  type: typeof QueryBarActions.FinishConditions;
  restore: boolean;
};
type EnableConditionsAction = {
  type: typeof QueryBarActions.EnableConditions;
  enabled: boolean;
};
type AcknowledgeConditionFindAction = {
  type: typeof QueryBarActions.AcknowledgeConditionFind;
  applyId: number;
};

export function readConditions(state: QueryBarState) {
  if (
    !state.conditionsAvailable ||
    state.pendingParseFieldRequestIds.filter !== undefined ||
    state.pendingHistoryRequestId !== null ||
    !state.fields.filter.valid
  )
    return;
  return getConditionRanges(state.fields.filter.string);
}

export function toggleCondition(
  index: number,
  original: QueryFormFields['filter'],
  ranges: ConditionRanges
): QueryBarThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    const state = getState().queryBar;
    if (
      !state.conditionsAvailable ||
      state.pendingParseFieldRequestIds.filter !== undefined ||
      state.pendingHistoryRequestId !== null
    )
      return;
    const current = state.conditions;
    if (
      (current?.original ?? state.fields.filter) !== original ||
      (!current && !state.fields.filter.valid) ||
      !ranges.ranges[index]
    )
      return;

    const disabled = current?.disabledIndexes ?? [];
    const disabledIndexes = disabled.includes(index)
      ? disabled.filter((entry) => entry !== index)
      : [...disabled, index];
    if (!disabledIndexes.length) {
      dispatch(finishConditions(true));
      return;
    }
    const conditions = {
      ...ranges,
      original,
      unconvertedFilterText: current
        ? current.unconvertedFilterText
        : state.unconvertedFilterText,
      appliedFilter: current ? current.appliedFilter : state.appliedFilter,
      disabledIndexes,
    };
    const active = ranges.ranges
      .filter((_range, index) => !disabledIndexes.includes(index))
      .map(({ from, to }) => original.string.slice(from, to))
      .join(', ');
    const effective = active
      ? ranges.and
        ? `{ $and: [${active}] }`
        : `{ ${active} }`
      : '{}';
    dispatch({ type: QueryBarActions.ToggleCondition, conditions });
    await dispatch(changeField('filter', effective, conditions));
  };
}

export function finishConditions(restore: boolean): QueryBarThunkAction<void> {
  return (dispatch, getState) => {
    const state = getState().queryBar;
    if (
      state.conditions &&
      !isFilterValueOutdated(state) &&
      (restore || state.fields.filter.valid)
    ) {
      dispatch({ type: QueryBarActions.FinishConditions, restore });
    }
  };
}

export function isConditionBulkWriteBlocked(state: QueryBarState): boolean {
  return !!(state.conditions || state.conditionWritesNeedFind);
}

type ApplyQueryAction = {
  type: typeof QueryBarActions.ApplyQuery;
  query: BaseQuery;
  source: string;
  undoConversion?: boolean;
  appliedFilter: AppliedFilter;
};

export const applyQuery = (
  source: string,
  undoConversion = false
): QueryBarThunkAction<Promise<false | BaseQuery>, ApplyQueryAction> => {
  return async (
    dispatch,
    getState,
    {
      preferences,
      getLoadedDocuments,
      connectionInfoRef,
      queryHistory,
      fieldStore,
    }
  ) => {
    // While a field is being validated its parsed value still belongs to the
    // previous text, so applying now would run an outdated query
    if (
      hasPendingFieldValidation(getState().queryBar) ||
      (undoConversion && getState().queryBar.conditions)
    ) {
      return false;
    }
    const {
      queryBar: { fields, favoriteQueries, unconvertedFilterText },
    } = getState();
    if (!isQueryValid(fields)) {
      return false;
    }
    if (!(await isQueryFieldsValid(fields, preferences.getPreferences()))) {
      return false;
    }
    // The form was edited, reset or started parsing a new query during
    // validation, so `fields` is outdated
    if (
      getState().queryBar.fields !== fields ||
      hasPendingFieldValidation(getState().queryBar)
    ) {
      return false;
    }
    const previous = undoConversion
      ? undefined
      : getAppliedFilter(getState().queryBar);
    const skipConversion =
      getState().queryBar.conditions?.unconvertedFilterText !== undefined ||
      undoConversion ||
      fields.filter.string === unconvertedFilterText;
    const result =
      previous || skipConversion
        ? {
            query: mapFormFieldsToQuery(fields),
            convertedDates: [],
            convertedText: [],
            conversionPaths: { searching: [], excluding: [], comparing: [] },
          }
        : convertQueryForFind(fields, getLoadedDocuments, () =>
            [
              fieldStore?.getSchemaFieldsForNamespace(
                getState().queryBar.namespace
              )?._id?.type ?? [],
            ]
              .flat(3)
              .filter((type) => type !== 'Undefined')
          );
    const { query, convertedDates, convertedText, conversionPaths } = result;
    if (previous) query.filter = previous.filter;
    const explicitDates = rewriteObjectIdDates(fields.filter.string).converted;
    dispatch({
      type: QueryBarActions.ApplyQuery,
      query,
      source,
      undoConversion,
      appliedFilter: previous ?? {
        text: fields.filter.string,
        filter: query.filter,
        dates: [...new Set([...explicitDates, ...convertedDates])],
        convertedText,
        conversionPaths,
        canUndo: convertedText.length > 0 || convertedDates.length > 0,
      },
    });
    const { enableMyQueries, enableQueryHistory } =
      preferences.getPreferences();
    if (
      source === 'crud' &&
      enableQueryHistory &&
      enableMyQueries &&
      queryHistory
    ) {
      const { namespace } = getState().queryBar;
      void queryHistory
        .add({
          ...query,
          _id: new UUID().toString(),
          _lastExecuted: new Date(),
          _ns: namespace,
          _connectionId: connectionInfoRef?.current.id,
        })
        .catch(() => {
          // A local history failure must not interrupt Find.
        });
    }
    if (!enableMyQueries) return query;
    const queryAttributes = getQueryAttributes(query);
    const existingFavoriteQuery = favoriteQueries.find((favoriteQuery) => {
      return isQueryEqual(getQueryAttributes(favoriteQuery), queryAttributes);
    });
    if (existingFavoriteQuery) {
      void dispatch(updateFavoriteQuery(existingFavoriteQuery));
    } else {
      void dispatch(saveRecentQuery(query));
    }
    return query;
  };
};

type ResetQueryAction = {
  type: typeof QueryBarActions.ResetQuery;
  fields: QueryFormFields;
  source: string;
};

export const resetQuery = (
  source: string
): QueryBarThunkAction<false | Record<string, unknown>, ResetQueryAction> => {
  return (dispatch, getState) => {
    if (
      getState().queryBar.conditions ||
      isEqualDefaultQuery(getState().queryBar.fields)
    ) {
      return false;
    }
    const fields = getDefaultFormFields();
    dispatch({ type: QueryBarActions.ResetQuery, fields, source });
    return cloneDeep(DEFAULT_QUERY_VALUES);
  };
};

type SetQueryStartedAction = {
  type: typeof QueryBarActions.SetQueryStarted;
  names: QueryProperty[];
  requestId: string;
};

type SetQueryFinishedAction = {
  type: typeof QueryBarActions.SetQueryFinished;
  fields: QueryFormFields;
  requestId: string;
  savedFilter?: QueryFormFields['filter'];
};

export const setQuery = (
  query: BaseQuery
): QueryBarThunkAction<
  Promise<void>,
  SetQueryStartedAction | SetQueryFinishedAction
> => {
  return async (dispatch, getState, { preferences }) => {
    if (getState().queryBar.conditions && 'filter' in query) return;
    const requestId = new UUID().toString();
    dispatch({
      type: QueryBarActions.SetQueryStarted,
      names: QUERY_PROPERTIES.filter((name) => name in query),
      requestId,
    });
    const fields = await mapQueryToFormFields(
      preferences.getPreferences(),
      query
    );
    const savedFilter =
      fields.filter?.valid && query.filter !== undefined
        ? { ...fields.filter, value: query.filter }
        : undefined;
    dispatch({
      type: QueryBarActions.SetQueryFinished,
      fields,
      requestId,
      savedFilter,
    });
  };
};

type FilterChangeStartedAction = {
  type: typeof QueryBarActions.FilterChangeStarted;
  filter: Document;
  requestId: string;
};

export const applyFilterChange = (
  event: ChangeFilterEvent
): QueryBarThunkAction<
  Promise<void>,
  FilterChangeStartedAction | SetQueryFinishedAction
> => {
  return async (dispatch, getState, { preferences }) => {
    // Building on the outdated value would drop the pending edit once this
    // change replaces its request
    if (
      getState().queryBar.conditions ||
      isFilterValueOutdated(getState().queryBar)
    ) {
      return;
    }
    const filter = changeFilter(
      event.type,
      getState().queryBar.fields.filter.value,
      event.payload
    ) as Document;
    const requestId = new UUID().toString();
    dispatch({ type: QueryBarActions.FilterChangeStarted, filter, requestId });
    const fields = await mapQueryToFormFields(preferences.getPreferences(), {
      filter,
    });
    dispatch({ type: QueryBarActions.SetQueryFinished, fields, requestId });
  };
};

function getAppliedFilter(state: QueryBarState) {
  return state.fields.filter.string === state.appliedFilter?.text
    ? state.appliedFilter
    : undefined;
}

export const openExportToLanguage = (): QueryBarThunkAction<void> => {
  return (_dispatch, getState, { localAppRegistry }) => {
    const state = getState().queryBar;
    if (
      state.conditions &&
      (!state.fields.filter.valid || hasPendingFieldValidation(state))
    )
      return;
    const { fields } = state;
    const applied = getAppliedFilter(state);
    const converted =
      applied && (applied.dates.length || applied.convertedText.length);
    localAppRegistry?.emit(
      'open-query-export-to-language',
      {
        ...Object.fromEntries(
          Object.entries(fields).map(([key, field]) => [key, field.string])
        ),
        filter: converted
          ? toJSString(applied.filter)
          : rewriteObjectIdDates(fields.filter.string).source,
      },
      'Query'
    );
  };
};

export const openHistoryQueryElsewhere = (
  namespace: string,
  query: BaseQuery & { update?: Document },
  canUse?: () => Promise<boolean>
): QueryBarThunkAction<Promise<void>> => {
  return async (_dispatch, getState, { localAppRegistry }) => {
    if (query.update) return;
    if (canUse && !(await canUse().catch(() => false))) return;
    if (getState().queryBar.conditions) return;
    localAppRegistry?.emit('open-query-elsewhere', {
      namespace,
      query: pick(query, [
        'filter',
        'project',
        'sort',
        'collation',
        'skip',
        'limit',
        'maxTimeMS',
      ]),
      droppedHint: !isEmpty(query.hint),
    });
  };
};

export const openRecentElsewhere = (
  query: RecentQuery
): QueryBarThunkAction<Promise<void>> => {
  return (dispatch, _getState, { preferences }) =>
    dispatch(
      openHistoryQueryElsewhere(
        query._ns,
        query._connectionId === undefined ? omit(query, 'update') : query,
        () =>
          preferences.queryHistory?.has?.(query._id, 'recent') ??
          Promise.resolve(true)
      )
    );
};

export const openQueryElsewhere = (): QueryBarThunkAction<void> => {
  return (_dispatch, getState, { localAppRegistry }) => {
    const state = getState().queryBar;
    const { fields } = state;
    if (!isQueryValid(fields) || hasPendingFieldValidation(state)) return;
    const { hint, ...query } = mapFormFieldsToQuery(fields);
    localAppRegistry?.emit('open-query-elsewhere', {
      query: {
        ...pick(query, ['project', 'sort', 'collation', 'skip', 'limit']),
        filter: getAppliedFilter(state)?.filter ?? query.filter,
        ...(fields.maxTimeMS.string && { maxTimeMS: query.maxTimeMS }),
      },
      droppedHint: !isEmpty(hint),
    });
  };
};

type ApplyFromHistoryStartedAction = {
  type: typeof QueryBarActions.ApplyFromHistoryStarted;
  requestId: string;
};

type ApplyFromHistoryFinishedAction = {
  type: typeof QueryBarActions.ApplyFromHistoryFinished;
  fields: QueryFormFields;
  requestId: string;
  fieldsToRetain: QueryProperty[];
  // bulk update queries: the bulk update modal reads its
  // filter from the last applied query
  applied?: { source: string; query: BaseQuery };
};

export const applyFromHistory = (
  query: BaseQuery & { update?: Document },
  currentQueryFieldsToRetain: QueryProperty[] = [],
  canUse?: () => Promise<boolean>
): QueryBarThunkAction<
  Promise<void>,
  ApplyFromHistoryStartedAction | ApplyFromHistoryFinishedAction
> => {
  return async (dispatch, getState, { localAppRegistry, preferences }) => {
    if (
      getState().queryBar.conditions ||
      (query.update && isConditionBulkWriteBlocked(getState().queryBar))
    )
      return;
    const { update, ...savedQuery } = query;
    const fieldsToRetain = update ? [] : currentQueryFieldsToRetain;
    const requestId = new UUID().toString();
    dispatch({ type: QueryBarActions.ApplyFromHistoryStarted, requestId });
    const normalizedSort = normalizeQuerySort(savedQuery.sort);
    const sort =
      normalizedSort && typeof normalizedSort === 'object'
        ? normalizedSort
        : savedQuery.sort;
    const fields = await mapQueryToFormFields(
      preferences.getPreferences(),
      { ...DEFAULT_FIELD_VALUES, ...savedQuery, sort },
      false
    );
    if (fields.filter?.valid && savedQuery.filter !== undefined) {
      fields.filter = { ...fields.filter, value: savedQuery.filter };
    }
    let available = true;
    if (canUse) {
      try {
        available = await canUse();
      } catch {
        available = false;
      }
    }
    const state = getState().queryBar;
    if (!available) {
      if (state.pendingHistoryRequestId === requestId) {
        dispatch({
          type: QueryBarActions.ApplyFromHistoryFinished,
          fields: state.fields,
          requestId,
          fieldsToRetain: [...QUERY_PROPERTIES],
        });
      }
      return;
    }
    const isLatestRequest = state.pendingHistoryRequestId === requestId;
    const applied =
      update && isLatestRequest
        ? {
            source: 'crud',
            query: {
              ...mapFormFieldsToQuery(getDefaultFormFields()),
              ...savedQuery,
            },
          }
        : undefined;
    dispatch({
      type: QueryBarActions.ApplyFromHistoryFinished,
      fields,
      requestId,
      fieldsToRetain,
      applied,
    });

    if (isLatestRequest && query.update) {
      localAppRegistry?.emit('favorites-open-bulk-update-favorite', query);
    }
  };
};

export const applyRecentFromHistory =
  (query: RecentQuery): QueryBarThunkAction<Promise<void>> =>
  async (dispatch, getState, { preferences, connectionInfoRef }) => {
    if (
      query._ns !== getState().queryBar.namespace ||
      (query._connectionId !== undefined &&
        query._connectionId !== connectionInfoRef?.current.id)
    )
      return;
    const attributes = getQueryAttributes(
      // Such a Recent does not say where its update belongs
      query._connectionId === undefined ? omit(query, 'update') : query
    );
    if (isEmpty(attributes)) return;
    await dispatch(
      applyFromHistory(
        attributes,
        [],
        () =>
          preferences.queryHistory?.has?.(query._id, 'recent') ??
          Promise.resolve(true)
      )
    );
  };

type RecentQueriesFetchStartedAction = {
  type: typeof QueryBarActions.RecentQueriesFetchStarted;
  requestId: string;
  invalidate: boolean;
};
type RecentQueriesFetchedAction = {
  type: typeof QueryBarActions.RecentQueriesFetched;
  recents: RecentQuery[];
  requestId: string;
};
export const fetchRecents = (
  invalidate = false
): QueryBarThunkAction<
  Promise<void>,
  RecentQueriesFetchedAction | RecentQueriesFetchStartedAction
> => {
  return async (
    dispatch,
    getState,
    { recentQueryStorage, logger: { debug }, preferences, connectionInfoRef }
  ) => {
    const requestId = new UUID().toString();
    dispatch({
      type: QueryBarActions.RecentQueriesFetchStarted,
      requestId,
      invalidate,
    });
    try {
      const canLoad = () => {
        const { enableMyQueries, enableQueryHistory, queryHistoryKeepValues } =
          preferences.getPreferences();
        return enableMyQueries && enableQueryHistory && queryHistoryKeepValues;
      };
      const namespace = getState().queryBar.namespace;
      const connectionId = connectionInfoRef?.current.id;
      const loaded = canLoad()
        ? ((await recentQueryStorage?.loadAll(namespace)) ?? [])
        : [];
      const recents = canLoad()
        ? loaded.filter(
            (query) =>
              query._connectionId === undefined ||
              query._connectionId === connectionId
          )
        : [];
      dispatch({
        type: QueryBarActions.RecentQueriesFetched,
        recents,
        requestId,
      });
    } catch (e) {
      debug('Failed to fetch recent queries', e);
    }
  };
};

type RecentQueriesRemovedAction = {
  type: typeof QueryBarActions.RecentQueriesRemoved;
  id?: string;
};
/** Without an ID all Recents are gone */
export const removeRecents = (
  id?: string
): QueryBarThunkAction<void, RecentQueriesRemovedAction> => {
  return (dispatch, getState) => {
    dispatch({ type: QueryBarActions.RecentQueriesRemoved, id });
    // A load that started before the removal can still contain them
    if (getState().queryBar.recentQueryRequestId) void dispatch(fetchRecents());
  };
};

type QueryTooLargeChangedAction = {
  type: typeof QueryBarActions.QueryTooLargeChanged;
  tooLarge: boolean;
};
export const dismissQueryTooLarge = (): QueryTooLargeChangedAction => ({
  type: QueryBarActions.QueryTooLargeChanged,
  tooLarge: false,
});

export const fetchSavedQueries = (): QueryBarThunkAction<void> => {
  return (dispatch, _getState, { preferences }) => {
    // Check if My Queries feature is enabled
    const { enableMyQueries } = preferences.getPreferences();
    if (!enableMyQueries) {
      // If feature is disabled, don't fetch anything
      return;
    }

    void dispatch(fetchRecents());
    void dispatch(fetchFavorites());
  };
};

type FavoriteQueriesFetchedAction = {
  type: typeof QueryBarActions.FavoriteQueriesFetched;
  favorites: FavoriteQuery[];
};
export const fetchFavorites = (): QueryBarThunkAction<
  Promise<void>,
  FavoriteQueriesFetchedAction
> => {
  return async (
    dispatch,
    _getState,
    { favoriteQueryStorage, logger: { debug }, preferences }
  ) => {
    try {
      // Check if My Queries feature is enabled
      const { enableMyQueries } = preferences.getPreferences();
      if (!enableMyQueries) {
        // If feature is disabled, dispatch empty array
        dispatch({
          type: QueryBarActions.FavoriteQueriesFetched,
          favorites: [],
        });
        return;
      }

      const {
        queryBar: { namespace },
      } = _getState();
      const favorites = (await favoriteQueryStorage?.loadAll(namespace)) ?? [];
      dispatch({
        type: QueryBarActions.FavoriteQueriesFetched,
        favorites,
      });
    } catch (e) {
      debug('Failed to fetch favorite queries', e);
    }
  };
};

export type ExplainMode = 'visual-tree' | 'raw-output' | 'interpret';

export const explainQuery = (
  mode: ExplainMode = 'visual-tree'
): QueryBarThunkAction<void> => {
  return (_dispatch, getState, { localAppRegistry }) => {
    const state = getState().queryBar;
    if (
      state.conditions &&
      (!state.fields.filter.valid || hasPendingFieldValidation(state))
    )
      return;
    const { project, ...query } = mapFormFieldsToQuery(state.fields);
    const applied = getAppliedFilter(state);
    if (applied) query.filter = applied.filter;
    const payload = { query: { ...query, projection: project } };

    if (mode === 'interpret') {
      localAppRegistry?.emit('open-explain-plan-for-interpret', payload);
      return;
    }

    localAppRegistry?.emit('open-explain-plan-modal', {
      ...payload,
      ...(mode === 'raw-output' ? { initialViewType: 'json' as const } : {}),
    });
  };
};

export const explainQueryRawOutput = (): QueryBarThunkAction<void> =>
  explainQuery('raw-output');

export const explainQueryInterpret = (): QueryBarThunkAction<void> =>
  explainQuery('interpret');

export const saveRecentAsFavorite = (
  recentQuery: RecentQuery,
  name: string
): QueryBarThunkAction<Promise<boolean>> => {
  return async (
    dispatch,
    getState,
    { favoriteQueryStorage, logger: { debug }, preferences }
  ) => {
    try {
      const history = preferences.queryHistory;
      if (history?.has && !(await history.has(recentQuery._id, 'recent')))
        return false;
      const now = new Date();
      const { _id, _host, _lastExecuted, _ns, ...baseQuery } = recentQuery;
      const favoriteQuery: FavoriteQuery = {
        ...getQueryAttributes(baseQuery),
        _id,
        _ns,
        _lastExecuted,
        _host: _host ?? getState().queryBar.host,
        _name: name,
        _dateSaved: now,
        _dateModified: now,
      };

      // add it in the favorite
      await favoriteQueryStorage?.saveQuery(favoriteQuery, favoriteQuery._id);

      // update favorites
      void dispatch(fetchFavorites());

      // remove from recents
      void dispatch(deleteRecentQuery(_id));

      return true;
    } catch (e) {
      debug('Failed to save recent query as favorite', e);
      return false;
    }
  };
};

export const deleteRecentQuery = (
  id: string
): QueryBarThunkAction<Promise<void>> => {
  return async (
    dispatch,
    _getState,
    { recentQueryStorage, logger: { debug } }
  ) => {
    try {
      await recentQueryStorage?.delete(id);
      return dispatch(fetchRecents());
    } catch (e) {
      debug('Failed to delete recent query', e);
    }
  };
};

export const deleteFavoriteQuery = (
  id: string
): QueryBarThunkAction<Promise<void>> => {
  return async (
    dispatch,
    _getState,
    { favoriteQueryStorage, logger: { debug } }
  ) => {
    try {
      await favoriteQueryStorage?.delete(id);
      return dispatch(fetchFavorites());
    } catch (e) {
      debug('Failed to delete favorite query', e);
    }
  };
};

const saveRecentQuery = (
  query: Omit<BaseQuery, 'maxTimeMS'>
): QueryBarThunkAction<Promise<void>> => {
  return async (
    dispatch,
    getState,
    { recentQueryStorage, logger: { debug }, preferences, connectionInfoRef }
  ) => {
    const { enableQueryHistory, queryHistoryKeepValues } =
      preferences.getPreferences();
    if (!enableQueryHistory || !queryHistoryKeepValues) return;
    const connectionId = connectionInfoRef?.current.id;
    try {
      const {
        queryBar: { recentQueries, host, namespace },
      } = getState();

      const queryAttributes = getQueryAttributes(query);
      // Ignore empty or default queries
      if (isEmpty(queryAttributes)) {
        return;
      }

      // Ignore duplicate queries
      const existingQuery = recentQueries.find((recentQuery) => {
        return (
          recentQuery._connectionId === connectionId &&
          isQueryEqual(getQueryAttributes(recentQuery), queryAttributes)
        );
      });

      if (existingQuery) {
        // update the existing query's lastExecuted to move it to the top
        const updateAttributes = {
          _host: existingQuery._host ?? host,
          _lastExecuted: new Date(),
        };
        await recentQueryStorage?.updateAttributes(
          existingQuery._id,
          updateAttributes
        );
        dispatch(fetchSavedQueries());
        return;
      }

      await recentQueryStorage?.saveQuery({
        ...queryAttributes,
        _ns: namespace,
        _host: host ?? '',
        _connectionId: connectionId,
      });
      dispatch(fetchSavedQueries());
    } catch (e) {
      if (e instanceof QueryTooLargeError) {
        dispatch({
          type: QueryBarActions.QueryTooLargeChanged,
          tooLarge: true,
        });
      }
      debug('Failed to save recent query', e);
    }
  };
};

const updateFavoriteQuery = (
  query: FavoriteQuery
): QueryBarThunkAction<Promise<void>> => {
  return async (
    dispatch,
    getState,
    { favoriteQueryStorage, logger: { debug } }
  ) => {
    try {
      const {
        queryBar: { host },
      } = getState();

      const queryAttributes = getQueryAttributes(query);
      // Ignore empty or default queries
      if (isEmpty(queryAttributes)) {
        return;
      }

      const updateAttributes = {
        _host: query._host ?? host,
        _lastExecuted: new Date(),
      };
      await favoriteQueryStorage?.updateAttributes(query._id, updateAttributes);
      // update favorites
      void dispatch(fetchFavorites());
    } catch (e) {
      debug('Failed to update favorite query', e);
    }
  };
};

function withUnsafeIntegerDiagnostic<F extends FormField<unknown>>(
  state: QueryBarState,
  name: QueryProperty,
  field: F
): F {
  return {
    ...field,
    valid:
      field.valid &&
      !(name === 'filter' && field.string === state.unsafeIntegerFilterString),
  };
}

export const queryBarReducer: Reducer<QueryBarState, Action> = (
  state = INITIAL_STATE,
  action
) => {
  if (
    isAction<EnableConditionsAction>(action, QueryBarActions.EnableConditions)
  ) {
    return { ...state, conditionsAvailable: action.enabled };
  }

  if (
    isAction<ToggleConditionAction>(action, QueryBarActions.ToggleCondition)
  ) {
    return {
      ...state,
      conditions: action.conditions,
      conditionWritesNeedFind: true,
      conditionResultsStale: true,
      conditionFindRevision: undefined,
      pendingHistoryRequestId: null,
    };
  }

  if (
    isAction<FinishConditionsAction>(
      action,
      QueryBarActions.FinishConditions
    ) &&
    state.conditions
  ) {
    const { original, appliedFilter, unconvertedFilterText } = state.conditions;
    return {
      ...state,
      conditions: undefined,
      conditionResultsStale: action.restore || state.conditionResultsStale,
      conditionFindRevision: undefined,
      filterDiagnostic: undefined,
      appliedFilter: action.restore ? appliedFilter : state.appliedFilter,
      unconvertedFilterText: action.restore
        ? unconvertedFilterText
        : unconvertedFilterText === undefined
          ? undefined
          : state.fields.filter.string,
      fields: action.restore
        ? { ...state.fields, filter: original }
        : state.fields,
    };
  }

  if (
    isAction<AcknowledgeConditionFindAction>(
      action,
      QueryBarActions.AcknowledgeConditionFind
    )
  ) {
    if (
      !state.conditionWritesNeedFind ||
      action.applyId !== state.conditionFindRevision
    )
      return state;
    const applied = state.lastAppliedQuery.query.crud;
    return applied && getAppliedFilter(state) && !isFilterValueOutdated(state)
      ? {
          ...state,
          conditionResultsStale: false,
          conditionWritesNeedFind: !!state.conditions,
        }
      : state;
  }

  if (
    isAction<ChangeReadonlyConnectionStatusAction>(
      action,
      QueryBarActions.ChangeReadonlyConnectionStatus
    )
  ) {
    return {
      ...state,
      isReadonlyConnection: action.readonly,
    };
  }

  if (
    isAction<ToggleQueryOptionsAction>(
      action,
      QueryBarActions.ToggleQueryOptions
    )
  ) {
    return {
      ...state,
      expanded: action.force ?? !state.expanded,
    };
  }

  if (
    isAction<ChangeFieldTextAction>(action, QueryBarActions.ChangeFieldText)
  ) {
    return {
      ...state,
      filterDiagnostic:
        action.name === 'filter' ? undefined : state.filterDiagnostic,
      unconvertedFilterText:
        action.name === 'filter' && action.string !== state.fields.filter.string
          ? undefined
          : state.unconvertedFilterText,
      appliedFilter:
        action.name === 'filter' && action.string !== state.fields.filter.string
          ? undefined
          : state.appliedFilter,
      fields: {
        ...state.fields,
        [action.name]: {
          ...state.fields[action.name],
          string: action.string,
        },
      },
      pendingParseFieldRequestIds: {
        ...state.pendingParseFieldRequestIds,
        [action.name]: action.requestId,
      },
      pendingHistoryRequestId: null,
    };
  }

  if (
    isAction<ChangeFieldValueAction>(action, QueryBarActions.ChangeField) &&
    state.pendingParseFieldRequestIds[action.name] === action.requestId
  ) {
    return {
      ...state,
      filterDiagnostic:
        action.name === 'filter'
          ? action.filterDiagnostic
          : state.filterDiagnostic,
      fields: {
        ...state.fields,
        [action.name]: withUnsafeIntegerDiagnostic(
          state,
          action.name,
          action.value
        ),
      },
      pendingParseFieldRequestIds: omit(
        state.pendingParseFieldRequestIds,
        action.name
      ),
    };
  }

  if (
    isAction<QueryUnsafeIntegerReceivedAction>(
      action,
      QueryBarActions.QueryUnsafeIntegerReceived
    )
  ) {
    return {
      ...state,
      fields: {
        ...state.fields,
        filter: {
          ...state.fields.filter,
          valid: false,
        },
      },
      unsafeIntegerFilterString: state.fields.filter.string,
    };
  }

  if (
    isAction<SetQueryStartedAction>(action, QueryBarActions.SetQueryStarted)
  ) {
    return {
      ...state,
      filterDiagnostic: action.names.includes('filter')
        ? undefined
        : state.filterDiagnostic,
      pendingParseFieldRequestIds: {
        ...state.pendingParseFieldRequestIds,
        ...Object.fromEntries(
          action.names.map((name) => [name, action.requestId])
        ),
      },
      pendingHistoryRequestId: null,
    };
  }

  if (
    isAction<FilterChangeStartedAction>(
      action,
      QueryBarActions.FilterChangeStarted
    )
  ) {
    return {
      ...state,
      filterDiagnostic: undefined,
      fields: {
        ...state.fields,
        filter: { ...state.fields.filter, value: action.filter },
      },
      pendingParseFieldRequestIds: {
        ...state.pendingParseFieldRequestIds,
        filter: action.requestId,
      },
      pendingHistoryRequestId: null,
      lastFilterChangeRequestId: action.requestId,
    };
  }

  if (
    isAction<SetQueryFinishedAction>(action, QueryBarActions.SetQueryFinished)
  ) {
    // Fields edited, reset or set by a newer query meanwhile no longer point
    // at this request, so they keep their newer value.
    const fieldsToUpdate = QUERY_PROPERTIES.filter(
      (name) => state.pendingParseFieldRequestIds[name] === action.requestId
    );
    if (fieldsToUpdate.length === 0) {
      return state;
    }
    return {
      ...state,
      filterDiagnostic: fieldsToUpdate.includes('filter')
        ? undefined
        : state.filterDiagnostic,
      fields: {
        ...state.fields,
        ...Object.fromEntries(
          fieldsToUpdate
            .filter((name) => name in action.fields)
            .map((name) => [
              name,
              withUnsafeIntegerDiagnostic(
                state,
                name,
                (name === 'filter' && action.savedFilter) || action.fields[name]
              ),
            ])
        ),
      },
      unconvertedFilterText: fieldsToUpdate.includes('filter')
        ? action.savedFilter?.string
        : state.unconvertedFilterText,
      appliedFilter: fieldsToUpdate.includes('filter')
        ? undefined
        : state.appliedFilter,
      pendingParseFieldRequestIds: omitBy(
        state.pendingParseFieldRequestIds,
        (requestId) => requestId === action.requestId
      ),
    };
  }

  if (isAction<ApplyQueryAction>(action, QueryBarActions.ApplyQuery)) {
    const applyId = (state.applyId + 1) % Number.MAX_SAFE_INTEGER;
    return {
      ...state,
      appliedFilter: action.appliedFilter,
      unconvertedFilterText: action.undoConversion
        ? state.fields.filter.string
        : state.unconvertedFilterText,
      lastAppliedQuery: {
        source: action.source,
        query: {
          ...state.lastAppliedQuery.query,
          [action.source]: action.query,
        },
      },
      applyId,
      conditionFindRevision:
        state.conditionWritesNeedFind && action.source === 'crud'
          ? applyId
          : undefined,
    };
  }

  if (isAction<ResetQueryAction>(action, QueryBarActions.ResetQuery)) {
    return {
      ...state,
      filterDiagnostic: undefined,
      appliedFilter: undefined,
      unconvertedFilterText: undefined,
      conditionFindRevision: undefined,
      fields: action.fields,
      pendingParseFieldRequestIds: {},
      pendingHistoryRequestId: null,
      lastAppliedQuery: {
        source: action.source,
        query: {
          ...state.lastAppliedQuery.query,
          [action.source]: null,
        },
      },
    };
  }

  if (
    isAction<ApplyFromHistoryStartedAction>(
      action,
      QueryBarActions.ApplyFromHistoryStarted
    )
  ) {
    return {
      ...state,
      pendingHistoryRequestId: action.requestId,
    };
  }

  if (
    isAction<ApplyFromHistoryFinishedAction>(
      action,
      QueryBarActions.ApplyFromHistoryFinished
    )
  ) {
    // Any newer edit, reset or query selection made while the history query
    // was parsed cancels it.
    if (state.pendingHistoryRequestId !== action.requestId) {
      return state;
    }
    // Retained fields are taken from the current state rather than parsed
    // with the history query, so an edit still being validated is kept
    const fields = {
      ...action.fields,
      ...pick(state.fields, action.fieldsToRetain),
    };
    return {
      ...state,
      filterDiagnostic: action.fieldsToRetain.includes('filter')
        ? state.filterDiagnostic
        : undefined,
      expanded: state.expanded || doesQueryHaveExtraOptionsSet(fields),
      unconvertedFilterText: action.fieldsToRetain.includes('filter')
        ? state.unconvertedFilterText
        : fields.filter.string,
      appliedFilter: action.fieldsToRetain.includes('filter')
        ? state.appliedFilter
        : undefined,
      fields,
      pendingParseFieldRequestIds: pick(
        state.pendingParseFieldRequestIds,
        action.fieldsToRetain
      ),
      pendingHistoryRequestId: null,
      lastAppliedQuery: action.applied
        ? {
            source: action.applied.source,
            query: {
              ...state.lastAppliedQuery.query,
              [action.applied.source]: action.applied.query,
            },
          }
        : state.lastAppliedQuery,
    };
  }

  if (
    isAction<AIQuerySucceededAction>(
      action,
      AIQueryActionTypes.AIQuerySucceeded
    )
  ) {
    if (state.conditions) return state;
    return {
      ...state,
      filterDiagnostic: undefined,
      expanded: state.expanded || doesQueryHaveExtraOptionsSet(action.fields),
      appliedFilter: undefined,
      unconvertedFilterText: undefined,
      fields: action.fields,
      pendingParseFieldRequestIds: {},
      pendingHistoryRequestId: null,
    };
  }

  if (
    isAction<RecentQueriesFetchStartedAction>(
      action,
      QueryBarActions.RecentQueriesFetchStarted
    )
  ) {
    return {
      ...state,
      recentQueryRequestId: action.requestId,
      recentQueries: action.invalidate ? [] : state.recentQueries,
    };
  }

  if (
    isAction<RecentQueriesFetchedAction>(
      action,
      QueryBarActions.RecentQueriesFetched
    )
  ) {
    if (action.requestId !== state.recentQueryRequestId) return state;
    return {
      ...state,
      recentQueryRequestId: undefined,
      recentQueries: action.recents,
    };
  }

  if (
    isAction<RecentQueriesRemovedAction>(
      action,
      QueryBarActions.RecentQueriesRemoved
    )
  ) {
    const recentQueries = action.id
      ? state.recentQueries.filter(({ _id }) => _id !== action.id)
      : [];
    return recentQueries.length === state.recentQueries.length
      ? state
      : { ...state, recentQueries };
  }

  if (
    isAction<QueryTooLargeChangedAction>(
      action,
      QueryBarActions.QueryTooLargeChanged
    )
  ) {
    return { ...state, queryTooLargeToKeep: action.tooLarge };
  }

  if (
    isAction<FavoriteQueriesFetchedAction>(
      action,
      QueryBarActions.FavoriteQueriesFetched
    )
  ) {
    return {
      ...state,
      favoriteQueries: action.favorites,
    };
  }

  if (isAction<Action>(action, QueryBarActions.InterpretStarted)) {
    return { ...state, isInterpretLoading: true };
  }

  if (isAction<Action>(action, QueryBarActions.InterpretFinished)) {
    return { ...state, isInterpretLoading: false };
  }

  return state;
};
