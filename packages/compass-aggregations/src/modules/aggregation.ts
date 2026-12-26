import HadronDocument from '@mongodb-js/hadron-document';
import type { Action, Reducer } from 'redux';
import type { AggregateOptions, Document, MongoServerError } from 'mongodb';
import {
  openToast,
  showConfirmation,
  ConfirmationModalVariant,
} from '@mongodb-js/compass-components';
import toNS from '@mongodb-js/mongodb-ns';
import {
  getProductionProtection,
  type ConnectionInfoRef,
} from '@mongodb-js/compass-connections/provider';
import { DEFAULT_MAX_TIME_MS } from '../constants';
import { aggregatePipeline } from '../utils/cancellable-aggregation';
import {
  getDestinationNamespaceFromStage,
  getStageOperator,
  isOutputStage,
} from '../utils/stage';
import { isAction } from '../utils/is-action';
import { runPipelineConfirmationDescription } from '../utils/modal-descriptions';
import type { DataService } from '../modules/data-service';
import type { WorkspaceChangedAction } from './workspace';
import { ActionTypes as WorkspaceActionTypes } from './workspace';
import type { NewPipelineConfirmedAction } from './is-new-pipeline-confirm';
import { ActionTypes as ConfirmNewPipelineActions } from './is-new-pipeline-confirm';
import {
  getPipelineFromBuilderState,
  mapPipelineModeToEditorViewType,
} from './pipeline-builder/builder-helpers';
import { fetchExplainForPipeline } from './insights';
import { getCollationForExecution, isCollationReady } from './collation-string';
import type { PipelineBuilderThunkAction } from '.';

// Used in the `comment` on the aggregate command to help identify
// the operation in server logs and currentOp.
export const RUN_AGGREGATION_COMMENT = 'Run aggregation';

const WRITE_STAGE_LINK = {
  $merge:
    'https://www.mongodb.com/docs/manual/reference/operator/aggregation/merge/',
  $out: 'https://www.mongodb.com/docs/manual/reference/operator/aggregation/out/',
};

export const WriteOperation = {
  Alter: 'altering',
  Create: 'creating',
  Overwrite: 'overwriting',
  Unknown: 'writing to',
} as const;

export const ActionTypes = {
  RunAggregation: 'compass-aggeregations/runAggregation',
  AggregationStarted: 'compass-aggregations/aggregationStarted',
  AggregationFinished: 'compass-aggregations/aggregationFinished',
  AggregationFailed: 'compass-aggregations/aggregationFailed',
  AggregationCancelledByUser: 'compass-aggregations/aggregationCancelledByUser',
  LastPageReached: 'compass-aggregations/lastPageReached',
  ResultViewTypeChanged: 'compass-aggregations/resultViewTypeChanged',
} as const;

type PreviousPageData = {
  page: number;
  isLast: boolean;
  documents: HadronDocument[];
};

export type RunAggregation = {
  type: typeof ActionTypes.RunAggregation;
  pipeline: Document[];
};

export type AggregationStartedAction = {
  type: typeof ActionTypes.AggregationStarted;
  abortController: AbortController;
};

export type AggregationFinishedAction = {
  type: typeof ActionTypes.AggregationFinished;
  documents: HadronDocument[];
  page: number;
  isLast: boolean;
};

export type AggregationError = {
  message: string;
  info?: Record<string, unknown>;
};

export type AggregationFailedAction = {
  type: typeof ActionTypes.AggregationFailed;
  error: AggregationError;
  page: number;
};

export type AggregationCancelledAction = {
  type: typeof ActionTypes.AggregationCancelledByUser;
};

export type LastPageReachedAction = {
  type: typeof ActionTypes.LastPageReached;
  page: number;
};

export type ResultViewTypeChangedAction = {
  type: typeof ActionTypes.ResultViewTypeChanged;
  viewType: 'document' | 'json';
};

export type Actions =
  | RunAggregation
  | AggregationStartedAction
  | AggregationFinishedAction
  | AggregationFailedAction
  | AggregationCancelledAction
  | LastPageReachedAction
  | ResultViewTypeChangedAction;

export type State = {
  pipeline: Document[];
  documents: HadronDocument[];
  page: number;
  limit: number;
  isLast: boolean;
  loading: boolean;
  abortController?: AbortController;
  error?: AggregationError;
  previousPageData?: PreviousPageData;
  resultsViewType: 'document' | 'json';
};

export const INITIAL_STATE: State = {
  pipeline: [],
  documents: [],
  page: 1,
  limit: 20,
  isLast: false,
  loading: false,
  resultsViewType: 'document',
};

function getAggregationError(
  error: Error & Partial<Pick<MongoServerError, 'errInfo'>>
): AggregationError {
  return {
    message: error.message,
    info: error.errInfo,
  };
}

const reducer: Reducer<State, Action> = (state = INITIAL_STATE, action) => {
  if (
    isAction<WorkspaceChangedAction>(
      action,
      WorkspaceActionTypes.WorkspaceChanged
    ) ||
    isAction<NewPipelineConfirmedAction>(
      action,
      ConfirmNewPipelineActions.NewPipelineConfirmed
    )
  ) {
    return INITIAL_STATE;
  }
  if (isAction<RunAggregation>(action, ActionTypes.RunAggregation)) {
    return {
      ...state,
      pipeline: action.pipeline,
    };
  }
  if (
    isAction<AggregationStartedAction>(action, ActionTypes.AggregationStarted)
  ) {
    return {
      ...state,
      loading: true,
      error: undefined,
      documents: [],
      abortController: action.abortController,
      previousPageData: {
        page: state.page,
        documents: state.documents,
        isLast: state.isLast,
      },
    };
  }
  if (
    isAction<AggregationFinishedAction>(action, ActionTypes.AggregationFinished)
  ) {
    return {
      ...state,
      isLast: action.isLast,
      page: action.page,
      documents: action.documents,
      loading: false,
      abortController: undefined,
      error: undefined,
      previousPageData: undefined,
    };
  }
  if (
    isAction<AggregationFailedAction>(action, ActionTypes.AggregationFailed)
  ) {
    return {
      ...state,
      documents: [],
      loading: false,
      abortController: undefined,
      error: action.error,
      page: action.page,
      previousPageData: undefined,
    };
  }
  if (
    isAction<AggregationCancelledAction>(
      action,
      ActionTypes.AggregationCancelledByUser
    )
  ) {
    return {
      ...state,
      loading: false,
      abortController: undefined,
      documents: state.previousPageData?.documents || [],
      page: state.previousPageData?.page || 1,
      isLast: state.previousPageData?.isLast || false,
      previousPageData: undefined,
    };
  }
  if (isAction<LastPageReachedAction>(action, ActionTypes.LastPageReached)) {
    return {
      ...state,
      isLast: true,
      loading: false,
      abortController: undefined,
      previousPageData: undefined,
      page: action.page,
    };
  }
  if (
    isAction<ResultViewTypeChangedAction>(
      action,
      ActionTypes.ResultViewTypeChanged
    )
  ) {
    return {
      ...state,
      resultsViewType: action.viewType,
    };
  }
  return state;
};

// The cached list of collections can be older than a change in another window
const getTypeOfOutWrite = async (
  dataService: DataService,
  destinationNamespace: string | null
) => {
  if (!destinationNamespace) {
    return WriteOperation.Overwrite;
  }
  const { database, collection } = toNS(destinationNamespace);
  try {
    return (await dataService.collectionInfo(database, collection))
      ? WriteOperation.Overwrite
      : WriteOperation.Create;
  } catch {
    return WriteOperation.Unknown;
  }
};

const confirmWriteOperationIfNeeded = async ({
  dataService,
  namespace,
  pipeline,
  connectionInfo,
}: {
  dataService: DataService;
  namespace: string;
  pipeline: Document[];
  connectionInfo: ConnectionInfoRef['current'];
}) => {
  const lastStageOperator = getStageOperator(pipeline[pipeline.length - 1]);
  let typeOfWrite;

  if (lastStageOperator !== '$out' && lastStageOperator !== '$merge') {
    return true;
  }

  const destinationNamespace = getDestinationNamespaceFromStage(
    namespace,
    pipeline[pipeline.length - 1]
  );

  if (lastStageOperator === '$out') {
    typeOfWrite = await getTypeOfOutWrite(dataService, destinationNamespace);
  } else {
    typeOfWrite = WriteOperation.Alter;
  }

  return await showConfirmation({
    variant:
      typeOfWrite === WriteOperation.Overwrite ||
      typeOfWrite === WriteOperation.Unknown
        ? ConfirmationModalVariant.Danger
        : ConfirmationModalVariant.Default,
    title: 'A write operation will occur',
    description: runPipelineConfirmationDescription({
      typeOfWrite,
      mayReplaceCollection:
        typeOfWrite === WriteOperation.Create ||
        typeOfWrite === WriteOperation.Unknown,
      stage: {
        name: lastStageOperator,
        link: WRITE_STAGE_LINK[lastStageOperator],
      },
      ns: destinationNamespace,
    }),
    warning:
      getProductionProtection(connectionInfo.id) !== 'off'
        ? `Production connection "${connectionInfo.title}" · ${destinationNamespace ?? `Source: ${namespace}`}`
        : undefined,
    buttonText: 'Yes, run pipeline',
    'data-testid': `write-operation-confirmation-modal`,
  });
};

export const runAggregation = (): PipelineBuilderThunkAction<Promise<void>> => {
  return async (
    dispatch,
    getState,
    { pipelineBuilder, dataService, track, connectionInfoRef }
  ) => {
    const state = getState();
    if (!state.collationString.isParsing && !state.collationString.isValid) {
      return;
    }
    let pipeline;
    try {
      pipeline = await getPipelineFromBuilderState(state, pipelineBuilder);
    } catch (error) {
      dispatch({
        type: ActionTypes.AggregationFailed,
        error: getAggregationError(
          error instanceof Error ? error : new Error(String(error))
        ),
        page: 1,
      });
      return;
    }

    if (
      !(await confirmWriteOperationIfNeeded({
        dataService,
        namespace: getState().namespace,
        pipeline,
        connectionInfo: connectionInfoRef.current,
      }))
    ) {
      return;
    }

    if (pipelineBuilder.isDisposed) {
      return;
    }
    pipelineBuilder.stopPreview();

    void dispatch(fetchExplainForPipeline());
    dispatch({
      type: ActionTypes.RunAggregation,
      pipeline,
    });
    track(
      'Aggregation Executed',
      () => ({
        num_stages: pipeline.length,
        editor_view_type: mapPipelineModeToEditorViewType(getState()),
        stage_operators: pipeline.map((stage) => getStageOperator(stage)),
      }),
      connectionInfoRef.current
    );
    return dispatch(fetchAggregationData());
  };
};

export const fetchPrevPage = (): PipelineBuilderThunkAction<
  Promise<void>,
  Actions
> => {
  return async (dispatch, getState) => {
    const {
      aggregation: { page },
    } = getState();
    if (page <= 1) {
      return;
    }
    return dispatch(fetchAggregationData(page - 1));
  };
};

export const fetchNextPage = (): PipelineBuilderThunkAction<
  Promise<void>,
  Actions
> => {
  return async (dispatch, getState) => {
    const {
      aggregation: { isLast, page },
    } = getState();
    if (isLast) {
      return;
    }
    return dispatch(fetchAggregationData(page + 1));
  };
};

export const retryAggregation = (): PipelineBuilderThunkAction<
  Promise<void>,
  Actions
> => {
  return async (
    dispatch,
    getState,
    { dataService, connectionInfoRef, pipelineBuilder }
  ) => {
    const {
      namespace,
      aggregation: { page, pipeline },
    } = getState();
    const connectionInfo = connectionInfoRef.current;
    if (
      getProductionProtection(connectionInfo.id) !== 'off' &&
      isOutputStage(getStageOperator(pipeline[pipeline.length - 1]))
    ) {
      const confirmed = await confirmWriteOperationIfNeeded({
        dataService,
        namespace,
        pipeline,
        connectionInfo,
      });
      const latest = getState();
      if (
        !confirmed ||
        pipelineBuilder.isDisposed ||
        latest.namespace !== namespace ||
        latest.aggregation.pipeline !== pipeline
      ) {
        return;
      }
    }
    return dispatch(fetchAggregationData(page));
  };
};

export const cancelAggregation = (): PipelineBuilderThunkAction<
  void,
  Actions
> => {
  return (dispatch, getState, { track, connectionInfoRef }) => {
    track('Aggregation Canceled', {}, connectionInfoRef.current);
    const {
      aggregation: { abortController },
    } = getState();
    _abortAggregation(abortController);
    // In order to avoid the race condition between user cancel and cancel triggered
    // in fetchAggregationData, we dispatch ActionTypes.AggregationCancelledByUser here.
    dispatch({
      type: ActionTypes.AggregationCancelledByUser,
    });
  };
};

const _abortAggregation = (controller?: AbortController): void => {
  controller?.abort();
};

const fetchAggregationData = (
  page = 1
): PipelineBuilderThunkAction<Promise<void>> => {
  return async (
    dispatch,
    getState,
    {
      preferences,
      logger: { log, mongoLogId },
      track,
      connectionInfoRef,
      connectionScopedAppRegistry,
      pipelineBuilder,
    }
  ) => {
    const {
      namespace,
      maxTimeMS,
      dataService: { dataService },
      aggregation: { limit, abortController: _abortController, pipeline },
      collationString,
      aggregationWorkspaceId,
    } = getState();

    if (!dataService) {
      return;
    }

    // Cancel the existing aggregate
    _abortAggregation(_abortController);

    const abortController = new AbortController();
    const signal = abortController.signal;
    dispatch({ type: ActionTypes.AggregationStarted, abortController });

    const lastStage = pipeline[pipeline.length - 1];
    const lastStageOperator = getStageOperator(lastStage) ?? '';
    const isMergeOrOut = ['$merge', '$out'].includes(lastStageOperator);
    const outputToastId = `output-pipeline-${aggregationWorkspaceId}`;
    const outputNamespace =
      getDestinationNamespaceFromStage(namespace, lastStage) ?? namespace;

    try {
      const collation = await getCollationForExecution(collationString);
      const options: AggregateOptions = {
        maxTimeMS: maxTimeMS ?? DEFAULT_MAX_TIME_MS,
        collation: collation ?? undefined,
        comment: RUN_AGGREGATION_COMMENT,
      };

      const documents = await aggregatePipeline({
        dataService,
        preferences,
        signal,
        namespace,
        pipeline,
        options,
        ...(!isMergeOrOut && {
          skip: (page - 1) * limit,
          limit: limit + 1,
        }),
      });

      if (getState().aggregation.abortController !== abortController) {
        return;
      }
      if (isMergeOrOut) {
        connectionScopedAppRegistry.emit(
          'agg-pipeline-out-executed',
          getDestinationNamespaceFromStage(
            namespace,
            pipeline[pipeline.length - 1]
          )
        );
        if (pipelineBuilder.isDisposed) {
          openToast(outputToastId, {
            title: `${lastStageOperator} finished`,
            description: `The results were written to ${outputNamespace}.`,
            variant: 'success',
            timeout: 10000,
          });
        }
      }

      if (documents.length === 0) {
        dispatch({ type: ActionTypes.LastPageReached, page });
      } else {
        dispatch({
          type: ActionTypes.AggregationFinished,
          documents: documents
            .slice(0, limit)
            .map((doc) => new HadronDocument(doc)),
          page,
          isLast: documents.length <= limit,
        });
      }
    } catch (e) {
      // User cancel is handled in cancelAggregation
      if (
        dataService.isCancelError(e) ||
        getState().aggregation.abortController !== abortController
      ) {
        return;
      }
      const error = e instanceof Error ? e : new Error(String(e));
      // The tab that would show the error is closed
      if (isMergeOrOut && pipelineBuilder.isDisposed) {
        openToast(outputToastId, {
          title: `${lastStageOperator} to ${outputNamespace} failed`,
          description: error.message,
          variant: 'warning',
        });
      }
      dispatch({
        type: ActionTypes.AggregationFailed,
        error: getAggregationError(error),
        page,
      });
      if ('codeName' in error && error.codeName === 'MaxTimeMSExpired') {
        track(
          'Aggregation Timed Out',
          { max_time_ms: maxTimeMS ?? null },
          connectionInfoRef.current
        );
      }
      log.warn(
        mongoLogId(1001000106),
        'Aggregations',
        'Failed to run aggregation',
        { message: error.message }
      );
    }
  };
};

export const exportAggregationResults = (): PipelineBuilderThunkAction<
  Promise<void>
> => {
  return async (
    _dispatch,
    getState,
    { pipelineBuilder, connectionScopedAppRegistry }
  ) => {
    const {
      namespace,
      maxTimeMS,
      countDocuments: { count },
      collationString,
    } = getState();

    if (!isCollationReady(collationString)) {
      return;
    }
    const [pipeline, collation] = await Promise.all([
      getPipelineFromBuilderState(getState(), pipelineBuilder),
      getCollationForExecution(collationString),
    ]);

    const options: AggregateOptions = {
      maxTimeMS: maxTimeMS ?? DEFAULT_MAX_TIME_MS,
      allowDiskUse: true,
      collation: collation ?? undefined,
    };

    connectionScopedAppRegistry.emit('open-export', {
      namespace,
      aggregation: {
        stages: pipeline,
        options,
      },
      origin: 'aggregations-toolbar',
      count,
    });
  };
};

export const changeViewType = (newViewType: 'document' | 'json') => {
  return {
    type: ActionTypes.ResultViewTypeChanged,
    viewType: newViewType,
  };
};

export const expandPipelineResults = (): PipelineBuilderThunkAction<void> => {
  return (dispatch, getState) => {
    const {
      aggregation: { documents },
    } = getState();

    documents.forEach((doc) => doc.expand());
  };
};

export const collapsePipelineResults = (): PipelineBuilderThunkAction<void> => {
  return (dispatch, getState) => {
    const {
      aggregation: { documents },
    } = getState();

    documents.forEach((doc) => doc.collapse());
  };
};

export default reducer;
