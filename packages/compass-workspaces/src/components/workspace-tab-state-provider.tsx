import { useInitialValue } from '@mongodb-js/compass-components';
import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReactReduxContextValue, TypedUseSelectorHook } from 'react-redux';
import { Provider, createSelectorHook, createStoreHook } from 'react-redux';
import type { AnyAction } from 'redux';
import { createStore } from 'redux';

type TabState = Record<string, Record<string, unknown>>;

const SET_STATE = 'compass-workspaces/workspace-tab-state-provider/SET_STATE';

const CLEANUP_TAB_STATE =
  'compass-workspaces/workspace-tab-state-provider/CLEANUP_TAB_STATE';

const RESET = 'compass-workspaces/workspace-tab-state-provider/RESET';

function createTabStore() {
  return createStore(
    (state: TabState = Object.create(null), action: AnyAction) => {
      if (action.type === SET_STATE) {
        return {
          ...state,
          [action.tabId]: {
            ...state[action.tabId],
            [action.stateId]: action.value,
          },
        };
      }
      if (action.type === CLEANUP_TAB_STATE) {
        if (!Object.prototype.hasOwnProperty.call(state, action.tabId)) {
          return state;
        }
        const next = { ...state };
        delete next[action.tabId];
        return next;
      }
      if (action.type === RESET) {
        return Object.create(null);
      }
      return state;
    }
  );
}

type TabStateStore = ReturnType<typeof createTabStore>;

/**
 * Exported for testing purposes only
 * @internal
 */
export const tabStateStore = createTabStore();

export function cleanupTabState(tabId: string) {
  tabStateStore.dispatch({ type: CLEANUP_TAB_STATE, tabId });
}

export function reset() {
  tabStateStore.dispatch({ type: RESET });
}

export const TabStateStoreContext = React.createContext<
  ReactReduxContextValue<TabState>
>(
  // @ts-expect-error react-redux types are a mess
  null
);

const WorkspaceTabIdContext = React.createContext<string | null>(null);

/**
 * Exported for testing purposes only
 * @internal
 */
export const TabStoreProvider: React.FunctionComponent<{
  children?: React.ReactNode;
}> = ({ children }) => {
  return (
    <Provider context={TabStateStoreContext} store={tabStateStore}>
      {children}
    </Provider>
  );
};

export const WorkspaceTabStateProvider = ({
  id,
  children,
}: {
  id: string;
  children: React.ReactChild;
}) => {
  return (
    <WorkspaceTabIdContext.Provider value={id}>
      <TabStoreProvider>{children}</TabStoreProvider>
    </WorkspaceTabIdContext.Provider>
  );
};

export function useOptionalWorkspaceTabId() {
  const tabId = useContext(WorkspaceTabIdContext);
  return tabId || (process.env.NODE_ENV === 'test' ? 'test-tab-id' : null);
}

export function useWorkspaceTabId() {
  const tabId = useOptionalWorkspaceTabId();
  if (!tabId) {
    throw new Error(
      'Trying to get tab id from React context, but getting `null`. Are you using workspace scoped hooks outside of workspace tab React rendering tree?'
    );
  }
  return tabId;
}

const useStore: () => TabStateStore = createStoreHook(TabStateStoreContext);

const useSelector: TypedUseSelectorHook<TabState> =
  createSelectorHook(TabStateStoreContext);

type SetState<S> = (newState: S | ((prevState: S) => S)) => void;

function hasTabState(state: TabState, tabId: string, key: string) {
  return (
    Object.prototype.hasOwnProperty.call(state, tabId) &&
    Object.prototype.hasOwnProperty.call(state[tabId], key)
  );
}

function isStateCallback<S, Args extends unknown[]>(
  value: S | ((...args: Args) => S)
): value is (...args: Args) => S {
  return typeof value === 'function';
}

function selectTabState<S>(state: TabState, tabId: string, key: string) {
  return state[tabId]?.[key] as S;
}

/**
 * useSelector but with a state fallback for testing environment
 */
function useTabStateSelector<S>(
  select: (state: TabState) => S,
  store: TabStateStore
): S {
  try {
    return useSelector(select);
  } catch (err) {
    // This will throw when Redux provider is not available in the React
    // context. In that case, if we are in the test environment we'll set up our
    // own state update listener to make sure that we can still update the local
    // state of the component. This breaks rules of hooks, but in this scenario
    // the hooks are always called in the same order even when under condition
    if (
      process.env.NODE_ENV === 'test' &&
      /could not find react-redux context value/.test((err as Error).message)
    ) {
      /* eslint-disable react-hooks/rules-of-hooks */
      const [, forceUpdate] = useState({});
      useEffect(() => {
        return store.subscribe(() => {
          forceUpdate({});
        });
      }, [store]);
      return select(store.getState());
      /* eslint-enable react-hooks/rules-of-hooks */
    }
    throw err;
  }
}

/**
 * Helper hook to make it easier to manage UI state scoped to the single
 * workspace tab even when it unmounts in React tree. This hook IS NOT SUPPOSED
 * to be used for anything but UI-only state, everything else needs to be part
 * of the corresponding workspace plugin redux stores.
 *
 * @param key Unique state key
 * @param initialState Initial state or a function that returns initial state.
 *                     Only the first initial state value will be set if
 *                     multiple hooks are using the same key
 */
export function useTabState<S>(
  key: string,
  initialState: S | (() => S)
): [S, SetState<S>] {
  const initialKey = useInitialValue(key);
  const initialTabId = useInitialValue(useWorkspaceTabId());
  const initialStore = useInitialValue(
    (() => {
      try {
        // eslint-disable-next-line react-hooks/rules-of-hooks
        return useStore();
      } catch (err) {
        // This will throw when Redux provider is not available in the React
        // context. In that case, if we are in the test environment we'll create a
        // new store instance to make sure that state changes are not actually
        // persisted between test suites but the tests are still able to run
        if (
          process.env.NODE_ENV === 'test' &&
          /could not find react-redux context value/.test(
            (err as Error).message
          )
        ) {
          return createTabStore();
        }
        throw err;
      }
    })()
  );
  const setState: SetState<S> = useCallback(
    (newState) => {
      const current = initialStore.getState();
      if (!hasTabState(current, initialTabId, initialKey)) return;
      const newVal = isStateCallback<S, [S]>(newState)
        ? newState(selectTabState<S>(current, initialTabId, initialKey))
        : newState;
      initialStore.dispatch({
        type: SET_STATE,
        tabId: initialTabId,
        stateId: initialKey,
        value: newVal,
      });
    },
    [initialKey, initialStore, initialTabId]
  );
  const [firstValue] = useState(() => {
    if (!hasTabState(initialStore.getState(), initialTabId, initialKey)) {
      initialStore.dispatch({
        type: SET_STATE,
        tabId: initialTabId,
        stateId: initialKey,
        value: isStateCallback<S, []>(initialState)
          ? initialState()
          : initialState,
      });
    }
    return selectTabState<S>(initialStore.getState(), initialTabId, initialKey);
  });

  // Cleanup precedes unmount. Keep the last committed reference until the
  // subscriber leaves, distinguishing a missing key from an explicit undefined.
  const lastValue = useRef(firstValue);
  const select = useCallback(
    (current: TabState) =>
      hasTabState(current, initialTabId, initialKey)
        ? selectTabState<S>(current, initialTabId, initialKey)
        : lastValue.current,
    [initialTabId, initialKey]
  );
  const state = useTabStateSelector(select, initialStore);
  useLayoutEffect(() => {
    lastValue.current = state;
  }, [state]);
  return [state, setState];
}
