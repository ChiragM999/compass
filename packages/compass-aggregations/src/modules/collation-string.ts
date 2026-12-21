import type { CollationOptions } from 'mongodb';
import { parse, ParseMode } from '@mongodb-js/shell-bson-parser';
import type { AnyAction } from 'redux';
import { isObject } from 'lodash';
import { isAction } from '../utils/is-action';
import type { NewPipelineConfirmedAction } from './is-new-pipeline-confirm';
import { ActionTypes as ConfirmNewPipelineActions } from './is-new-pipeline-confirm';
import type { PipelineBuilderThunkAction } from '.';
import { updatePipelinePreview } from './pipeline-builder/builder-helpers';

/**
 * Collation string changed action.
 */
const COLLATION_STRING_CHANGED =
  'aggregations/collation/COLLATION_STRING_CHANGED' as const;
const COLLATION_STRING_PARSED =
  'aggregations/collation/COLLATION_STRING_PARSED' as const;

type CollationStringChangedAction = {
  type: typeof COLLATION_STRING_CHANGED;
  collationString: string;
  restore?: boolean;
};

export function isCollationEdit(action: AnyAction): boolean {
  return (
    isAction<CollationStringChangedAction>(action, COLLATION_STRING_CHANGED) &&
    !action.restore
  );
}

type CollationStringParsedAction = {
  type: typeof COLLATION_STRING_PARSED;
  collationState: CollationStringState;
};

export type CollationStringState = {
  text: string;
  value: CollationOptions | null;
  isValid: boolean;
  isParsing: boolean;
};

/**
 * The collation string initial state.
 */
export const INITIAL_STATE: CollationStringState = {
  text: '',
  value: null,
  isValid: true,
  isParsing: false,
};

async function getCollationStateFromString(
  collationString: string
): Promise<CollationStringState> {
  if (collationString.trim() === '') {
    return {
      text: collationString,
      value: null,
      isValid: true,
      isParsing: false,
    };
  }

  try {
    const collation = await parse(collationString, {
      mode: ParseMode.Loose,
    });
    const isValid = isObject(collation) && !Array.isArray(collation);
    return {
      text: collationString,
      value: isValid ? (collation as CollationOptions) : null,
      isValid,
      isParsing: false,
    };
  } catch {
    return {
      text: collationString,
      value: null,
      isValid: false,
      isParsing: false,
    };
  }
}

export function isCollationReady(state: CollationStringState): boolean {
  return !state.isParsing && state.isValid;
}

export async function getCollationForExecution(
  collationState: CollationStringState
): Promise<CollationOptions | null> {
  const parsed = collationState.isParsing
    ? await getCollationStateFromString(collationState.text)
    : collationState;
  if (!parsed.isValid) {
    throw new Error('Invalid collation');
  }
  return parsed.value;
}

/**
 * Reducer function for handle collation string state changes.
 */
export default function reducer(
  state: CollationStringState = INITIAL_STATE,
  action: AnyAction
): CollationStringState {
  if (
    isAction<CollationStringChangedAction>(action, COLLATION_STRING_CHANGED)
  ) {
    return {
      ...state,
      text: action.collationString,
      isParsing: true,
    };
  }
  if (isAction<CollationStringParsedAction>(action, COLLATION_STRING_PARSED)) {
    return action.collationState;
  }
  if (
    isAction<NewPipelineConfirmedAction>(
      action,
      ConfirmNewPipelineActions.NewPipelineConfirmed
    )
  ) {
    return { ...INITIAL_STATE };
  }
  return state;
}

/**
 * Action creator for collation string changed event.
 */
export const collationStringChanged = (
  value: string,
  options: { updatePreview?: boolean; restore?: boolean } = {}
): PipelineBuilderThunkAction<
  Promise<void>,
  CollationStringChangedAction | CollationStringParsedAction
> => {
  return async (dispatch, getState) => {
    dispatch({
      type: COLLATION_STRING_CHANGED,
      collationString: value,
      restore: options.restore,
    });
    const change = getState().collationString;
    const collationState = await getCollationStateFromString(value);
    if (getState().collationString !== change) {
      return;
    }
    dispatch({ type: COLLATION_STRING_PARSED, collationState });
    if (options.updatePreview) {
      dispatch(updatePipelinePreview());
    }
  };
};
