import {
  openToast,
  showConfirmation,
  ConfirmationModalVariant,
} from '@mongodb-js/compass-components';
import type { SavedPipeline } from '@mongodb-js/my-queries-storage';
import type { AnyAction } from 'redux';
import { createId } from './id';
import {
  getPipelineFromBuilderState,
  getPipelineStringFromBuilderState,
  mapPipelineModeToEditorViewType,
  updatePipelinePreview,
} from './pipeline-builder/builder-helpers';
import { collationStringChanged } from './collation-string';
import type { PipelineBuilder } from './pipeline-builder/pipeline-builder';
import type { PipelineBuilderThunkAction } from '.';

const PREFIX = 'aggregations/saved-pipeline';

export const SAVED_PIPELINE_ADD = `${PREFIX}/ADD` as const;
export const PIPELINE_SAVED = `${PREFIX}/PIPELINE_SAVED` as const;
export const RESTORE_PIPELINE = `${PREFIX}/RESTORE_PIPELINE` as const;

export interface SavedPipelineAddAction {
  type: typeof SAVED_PIPELINE_ADD;
  pipelines: SavedPipeline[];
}
export type RestorePipelineAction = ReturnType<typeof restorePipeline>;
export type SavedPipelineAction =
  SavedPipelineAddAction | RestorePipelineAction;

export type SavedPipelineState = {
  pipelines: SavedPipeline[];
  isLoaded: boolean;
};

export const INITIAL_STATE: SavedPipelineState = {
  pipelines: [],
  isLoaded: false,
};

const addSavedPipeline = (
  state: SavedPipelineState,
  action: SavedPipelineAddAction
) => {
  return { ...state, pipelines: action.pipelines, isLoaded: true };
};

const doRestoreSavedPipeline = (state: SavedPipelineState) => {
  return { ...state, isListVisible: false };
};

const MAPPINGS: {
  [Type in SavedPipelineAction['type']]: (
    state: SavedPipelineState,
    action: SavedPipelineAction & { type: Type }
  ) => SavedPipelineState;
} = {
  [SAVED_PIPELINE_ADD]: addSavedPipeline,
  [RESTORE_PIPELINE]: doRestoreSavedPipeline,
};

export default function reducer(
  state: SavedPipelineState = INITIAL_STATE,
  action: AnyAction
) {
  const fn = MAPPINGS[action.type as SavedPipelineAction['type']];
  return fn ? fn(state, action as any) : state;
}

export const savedPipelineAdd = (
  pipelines: SavedPipeline[]
): SavedPipelineAddAction => ({
  type: SAVED_PIPELINE_ADD,
  pipelines,
});

export const getSavedPipelines =
  (): PipelineBuilderThunkAction<void> => (dispatch, getState) => {
    if (!getState().savedPipeline.isLoaded) {
      dispatch(updatePipelineList());
    }
  };

/**
 * Update the pipeline list.
 */
export const updatePipelineList =
  (): PipelineBuilderThunkAction<void> =>
  (dispatch, getState, { pipelineStorage, logger: { debug } }) => {
    const state = getState();
    pipelineStorage
      ?.loadAll()
      .then((pipelines: SavedPipeline[]) => {
        const thisNamespacePipelines = pipelines.filter(
          ({ namespace }) => namespace === state.namespace
        );
        dispatch(savedPipelineAdd(thisNamespacePipelines));
      })
      .catch((err) => {
        debug('Failed to load pipelines', err);
      });
  };

function restorePipeline(
  pipelineData: SavedPipeline,
  pipelineBuilder: PipelineBuilder
) {
  return {
    type: RESTORE_PIPELINE,
    stages: pipelineBuilder.stages,
    pipelineText: pipelineBuilder.source,
    pipeline: pipelineBuilder.pipeline,
    syntaxErrors: pipelineBuilder.syntaxError,
    storedOptions: {
      id: pipelineData.id,
      name: pipelineData.name,
      collationString: pipelineData.collationString,
      comments: pipelineData.comments,
      autoPreview: pipelineData.autoPreview,
    },
  };
}

/**
 * Restore pipeline by an ID
 */
export const openStoredPipeline = (
  pipelineData: SavedPipeline,
  updatePreview = true
): PipelineBuilderThunkAction<Promise<void>> => {
  return async (dispatch, getState, { pipelineBuilder, logger: { debug } }) => {
    try {
      await pipelineBuilder.reset(pipelineData.pipelineText);
      dispatch(restorePipeline(pipelineData, pipelineBuilder));
      await dispatch(
        collationStringChanged(pipelineData.collationString ?? '', {
          restore: true,
        })
      );
      if (updatePreview) {
        dispatch(updatePipelinePreview());
      }
      if (pipelineBuilder.syntaxError.length > 0) {
        let shortName = pipelineData.name.slice(0, 20);
        if (shortName.length < pipelineData.name.length) {
          shortName += '…';
        }
        openToast('restore-pipeline-with-errors', {
          title: "Can't parse pipeline source to stages",
          description: `Loaded pipeline "${shortName}" contains syntax errors`,
          variant: 'warning',
          timeout: 10000,
        });
      }
    } catch (e: unknown) {
      debug(e);
    }
  };
};

const pendingSaves = new Map<string, Promise<boolean>>();

/**
 * Save the current state of your pipeline
 */
export const saveCurrentPipeline =
  (): PipelineBuilderThunkAction<Promise<void>> =>
  async (
    dispatch,
    getState,
    {
      pipelineBuilder,
      pipelineStorage,
      track,
      connectionInfoRef,
      globalAppRegistry,
      logger: { debug },
    }
  ) => {
    if (getState().id === '') {
      dispatch(createId());
    }

    const {
      id,
      name,
      namespace,
      comments,
      autoPreview,
      collationString: { text },
      dataService,
    } = getState();

    const savedPipeline = {
      id,
      name,
      namespace,
      comments,
      autoPreview,
      collationString: text,
      pipelineText: getPipelineStringFromBuilderState(
        getState(),
        pipelineBuilder
      ),
      host:
        dataService.dataService?.getConnectionString().hosts.join(',') ?? null,
    };

    const hasBrokenDisabledStage =
      getState().pipelineBuilder.pipelineMode === 'builder-ui' &&
      pipelineBuilder.stages.some(
        (stage) => stage.disabled && stage.syntaxError
      );
    const previousSave = pendingSaves.get(id);
    const write = async () => {
      await previousSave?.catch(() => {});
      return Boolean(await pipelineStorage?.createOrUpdate(id, savedPipeline));
    };
    const save = write();
    pendingSaves.set(id, save);
    let saved = false;
    let isLatestSave = false;
    try {
      saved = await save;
    } catch (error) {
      debug('Failed to save pipeline', error);
    } finally {
      isLatestSave = pendingSaves.get(id) === save;
      if (isLatestSave) {
        pendingSaves.delete(id);
      }
    }
    if (!saved) {
      openToast('save-pipeline-failed', {
        title: "Couldn't save pipeline",
        variant: 'warning',
        timeout: 10000,
      });
      return;
    }

    const current = getState();
    if (
      isLatestSave &&
      current.id === id &&
      current.name === name &&
      current.collationString.text === text &&
      current.comments === comments &&
      current.autoPreview === autoPreview &&
      getPipelineStringFromBuilderState(current, pipelineBuilder) ===
        savedPipeline.pipelineText
    ) {
      dispatch({ type: PIPELINE_SAVED });
    }
    if (hasBrokenDisabledStage) {
      openToast('save-pipeline-with-disabled-errors', {
        title: 'Disabled stage contains syntax errors',
        description:
          'The stage was saved as a comment and may not reopen as a stage.',
        variant: 'warning',
        timeout: 10000,
      });
    }
    globalAppRegistry.emit('agg-pipeline-saved', { name });

    const stagesLength = await getPipelineFromBuilderState(
      getState(),
      pipelineBuilder,
      true
    ).then(
      (stages) => stages.length,
      // For the case where pipeline contains syntax errors
      () => undefined
    );

    track(
      'Aggregation Saved',
      {
        id: savedPipeline.id,
        num_stages: stagesLength,
        editor_view_type: mapPipelineModeToEditorViewType(getState()),
      },
      connectionInfoRef.current
    );

    dispatch(updatePipelineList());
  };

export const confirmOpenPipeline =
  (pipelineData: SavedPipeline): PipelineBuilderThunkAction<void> =>
  async (dispatch, getState, { track, connectionInfoRef }) => {
    const isModified = getState().isModified;
    const connectionInfo = connectionInfoRef.current;
    if (isModified) {
      track('Screen', { name: 'restore_pipeline_modal' }, connectionInfo);
      const confirmed = await showConfirmation({
        title: 'Are you sure you want to open this pipeline?',
        description:
          'Opening this project will abandon unsaved changes to the current pipeline you are building.',
        buttonText: 'Open Pipeline',
      });
      if (!confirmed) {
        return;
      }
    }
    track(
      'Aggregation Opened',
      {
        id: pipelineData.id,
        editor_view_type: mapPipelineModeToEditorViewType(getState()),
        screen: 'aggregations',
      },
      connectionInfo
    );
    void dispatch(openStoredPipeline(pipelineData));
  };

export const confirmDeletePipeline =
  (pipelineId: string): PipelineBuilderThunkAction<void> =>
  async (dispatch, getState, { pipelineStorage, track, connectionInfoRef }) => {
    const connectionInfo = connectionInfoRef.current;
    track('Screen', { name: 'delete_pipeline_modal' }, connectionInfo);
    const confirmed = await showConfirmation({
      title: 'Are you sure you want to delete this pipeline?',
      description:
        'Deleting this pipeline will remove it from your saved pipelines.',
      buttonText: 'Delete Pipeline',
      variant: ConfirmationModalVariant.Danger,
    });
    if (!confirmed) {
      return;
    }
    track(
      'Aggregation Deleted',
      {
        id: pipelineId,
        editor_view_type: mapPipelineModeToEditorViewType(getState()),
        screen: 'aggregations',
      },
      connectionInfo
    );
    await pipelineStorage?.delete(pipelineId);
    dispatch(updatePipelineList());
  };
