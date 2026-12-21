import type { Action, Reducer, AnyAction } from 'redux';
import type { ThunkAction } from 'redux-thunk';
import { ObjectId } from 'bson';
import type { ShellRuntime } from '../modules/shell-runtime';
import { createWorkerRuntime } from '../modules/worker-runtime';
import type { ShellPluginExtraArgs } from '../plugin';

/**
 * @internal exported for testing purposes
 */
export const RuntimeMap = new Map<string, ShellRuntime>();

const MAX_HISTORY_LENGTH = 1000;
let sharedHistory: string[] | undefined;
let historyLoad: Promise<string[]> | undefined;
let historyWrite = Promise.resolve();

type State = {
  // Reference to the shell runtime stored by id
  runtimeId: string | null;
  history: string[] | null;
  input: string;
  isOperationInProgress: boolean;
};

type ShellPluginThunkAction<R, A extends AnyAction = AnyAction> = ThunkAction<
  R,
  State,
  ShellPluginExtraArgs,
  A
>;

const ActionTypes = {
  RuntimeCreated: 'compass-shell/RuntimeCreated',
  RuntimeDestroyed: 'compass-shell/RuntimeDestroyed',
  HistoryLoaded: 'compass-shell/HistoryLoaded',
  HistorySaved: 'compass-shell/HistorySaved',
  InputChanged: 'compass-shell/InputChanged',
  OperationChanged: 'compass-shell/OperationChanged',
} as const;

type RuntimeCreatedAction = {
  type: typeof ActionTypes.RuntimeCreated;
  id: string;
};

type RuntimeDestroyedAction = { type: typeof ActionTypes.RuntimeDestroyed };

type HistoryLoadedAction = {
  type: typeof ActionTypes.HistoryLoaded;
  history: string[];
};

type HistorySavedAction = {
  type: typeof ActionTypes.HistorySaved;
  history: string[];
};

export function isAction<A extends AnyAction>(
  action: AnyAction,
  type: A['type']
): action is A {
  return action.type === type;
}

export function shellInputChanged(input: string) {
  return { type: ActionTypes.InputChanged, input };
}

export function shellOperationChanged(isOperationInProgress: boolean) {
  return { type: ActionTypes.OperationChanged, isOperationInProgress };
}

export const initialShellState: State = {
  runtimeId: null,
  history: null,
  input: '',
  isOperationInProgress: false,
};

const reducer: Reducer<State, Action> = (state = initialShellState, action) => {
  if (isAction<RuntimeCreatedAction>(action, ActionTypes.RuntimeCreated)) {
    return {
      ...state,
      runtimeId: action.id,
    };
  }
  if (isAction<RuntimeDestroyedAction>(action, ActionTypes.RuntimeDestroyed)) {
    return {
      ...state,
      runtimeId: null,
      isOperationInProgress: false,
    };
  }
  if (
    isAction<ReturnType<typeof shellInputChanged>>(
      action,
      ActionTypes.InputChanged
    )
  ) {
    return { ...state, input: action.input };
  }
  if (
    isAction<ReturnType<typeof shellOperationChanged>>(
      action,
      ActionTypes.OperationChanged
    )
  ) {
    return { ...state, isOperationInProgress: action.isOperationInProgress };
  }
  if (isAction<HistoryLoadedAction>(action, ActionTypes.HistoryLoaded)) {
    return {
      ...state,
      history: action.history,
    };
  }
  if (isAction<HistorySavedAction>(action, ActionTypes.HistorySaved)) {
    return {
      ...state,
      history: action.history,
    };
  }
  return state;
};

export function createAndStoreRuntime(
  dataService: ShellPluginExtraArgs['dataService'],
  track: ShellPluginExtraArgs['track'],
  connectionInfo: ShellPluginExtraArgs['connectionInfo'],
  deviceId: string
) {
  const id = new ObjectId().toString();
  const runtime = createWorkerRuntime(
    dataService,
    track,
    connectionInfo,
    deviceId
  );
  RuntimeMap.set(id, runtime);
  return { id, runtime };
}

export function createRuntime(): ShellPluginThunkAction<
  void,
  RuntimeCreatedAction
> {
  return (
    dispatch,
    getState,
    { dataService, track, connectionInfo, deviceId }
  ) => {
    // Do not allow to re-create runtime multiple times if it already exists
    if (RuntimeMap.get(getState().runtimeId ?? '')) {
      return;
    }
    const { id } = createAndStoreRuntime(
      dataService,
      track,
      connectionInfo,
      deviceId
    );
    dispatch({ type: ActionTypes.RuntimeCreated, id });
  };
}

export function destroyCurrentRuntime(): ShellPluginThunkAction<
  void,
  RuntimeDestroyedAction
> {
  return (dispatch, getState) => {
    const id = getState().runtimeId ?? '';
    const runtime = RuntimeMap.get(id);
    void runtime?.terminate();
    RuntimeMap.delete(id);
    dispatch({ type: ActionTypes.RuntimeDestroyed });
  };
}

export function loadHistory(): ShellPluginThunkAction<
  Promise<void>,
  HistoryLoadedAction
> {
  return async (dispatch, _getState, { historyStorage }) => {
    if (!sharedHistory) {
      historyLoad ??= historyStorage.load().finally(() => {
        historyLoad = undefined;
      });
      const loaded = await historyLoad;
      sharedHistory ??= loaded;
    }
    dispatch({ type: ActionTypes.HistoryLoaded, history: sharedHistory });
  };
}

export function saveHistory(
  newHistory: string[]
): ShellPluginThunkAction<void, HistorySavedAction> {
  return (dispatch, getState, { historyStorage }) => {
    const previous = getState().history ?? [];
    const [entry] = newHistory;
    if (
      entry !== undefined &&
      (newHistory.length > previous.length ||
        newHistory.some((command, index) => command !== previous[index]))
    ) {
      // The REPL reports its local snapshot after prepending one sanitized entry.
      const history = [entry, ...(sharedHistory ?? previous)].slice(
        0,
        MAX_HISTORY_LENGTH
      );
      sharedHistory = history;
      historyWrite = historyWrite
        .then(() => historyStorage.save(history))
        .catch(() => {
          // ignore saving errors
        });
    }
    dispatch({ type: ActionTypes.HistorySaved, history: newHistory });
  };
}

export const selectRuntimeById = (state: State) => {
  return RuntimeMap.get(state.runtimeId ?? '') ?? null;
};

export type RootState = State;

export default reducer;
