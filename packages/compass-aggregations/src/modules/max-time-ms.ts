import type { Action, Reducer } from 'redux';
import { capMaxTimeMSAtPreferenceLimit } from '@mongodb-js/compass-preferences-model/provider';
import { isAction } from '../utils/is-action';
import type { NewPipelineConfirmedAction } from './is-new-pipeline-confirm';
import { ActionTypes as ConfirmNewPipelineActions } from './is-new-pipeline-confirm';
import type { PipelineBuilderThunkAction } from '.';
import { updatePipelinePreview } from './pipeline-builder/builder-helpers';

export const MAX_TIME_MS_CHANGED =
  'aggregations/max-time-ms/MAX_TIME_MS_CHANGED' as const;
export interface MaxTimeMSChangedAction {
  type: typeof MAX_TIME_MS_CHANGED;
  maxTimeMS: number;
}

type State = number | null;

export const INITIAL_STATE: State = null;

const reducer: Reducer<State, Action> = (state = INITIAL_STATE, action) => {
  if (isAction<MaxTimeMSChangedAction>(action, MAX_TIME_MS_CHANGED)) {
    return action.maxTimeMS;
  }
  if (
    isAction<NewPipelineConfirmedAction>(
      action,
      ConfirmNewPipelineActions.NewPipelineConfirmed
    )
  ) {
    return INITIAL_STATE;
  }
  return state;
};

export const maxTimeMSChanged = (
  value: number | null,
  updatePreview = true
): PipelineBuilderThunkAction<void> => {
  return (dispatch, getState, { preferences }) => {
    const maxTimeMS = capMaxTimeMSAtPreferenceLimit(preferences, value);
    const changed = getState().maxTimeMS !== maxTimeMS;
    dispatch({
      type: MAX_TIME_MS_CHANGED,
      maxTimeMS,
    });
    if (changed && updatePreview) {
      dispatch(updatePipelinePreview());
    }
  };
};

export default reducer;
