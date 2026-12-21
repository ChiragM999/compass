import {
  act,
  renderHook,
  waitFor,
  cleanup as cleanupHooks,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import {
  cleanupTabState,
  useTabState,
  tabStateStore,
  TabStoreProvider,
  reset as resetTabState,
} from './workspace-tab-state-provider';

describe('useTabState', function () {
  afterEach(function () {
    cleanupHooks();
    resetTabState();
  });

  it('should set initial state value if provided', function () {
    const { result } = renderHook(
      () => {
        useTabState('test', 1);
        // Testing that only first initial state is used by passing a different
        // initial state value
        return useTabState('test', 2);
      },
      { wrapper: TabStoreProvider }
    );
    expect(result.current[0]).to.eq(1);
    expect(tabStateStore.getState()).to.deep.eq({ 'test-tab-id': { test: 1 } });
  });

  it('should update the state when setState is called', async function () {
    const { result } = renderHook(() => useTabState('test', 1), {
      wrapper: TabStoreProvider,
    });

    result.current[1](2);
    await waitFor(() => {
      expect(result.current[0]).to.eq(2);
    });
    expect(tabStateStore.getState()).to.deep.eq({ 'test-tab-id': { test: 2 } });
  });

  it("should not re-render if value haven't changed", async function () {
    let renderCount = 0;

    const { result } = renderHook(
      () => {
        ++renderCount;
        return useTabState<unknown>('test', 1);
      },
      {
        wrapper: TabStoreProvider,
      }
    );

    result.current[1](1);
    result.current[1](1);
    result.current[1](1);

    expect(renderCount).to.eq(1);

    renderCount = 0;

    // Same when value reference doesn't change
    const obj = { foo: 'bar' };

    result.current[1](obj);
    result.current[1](obj);
    result.current[1](obj);

    await waitFor(() => {
      expect(renderCount).to.eq(1);
    });
  });

  it('keeps the last reference without rendering when cleanup precedes unmount', function () {
    let renders = 0;
    const { result, rerender } = renderHook(
      () => {
        renders++;
        const [value, set] = useTabState('widths', { width: 1 });
        return { value, width: value.width, set };
      },
      { wrapper: TabStoreProvider }
    );
    const next = { width: 2 };
    act(() => result.current.set(next));
    const before = tabStateStore.getState();
    const count = renders;
    act(() => cleanupTabState('test-tab-id'));
    expect(renders).to.equal(count);
    expect(result.current.value).to.equal(next);
    expect(before['test-tab-id'].widths).to.equal(next);
    expect(tabStateStore.getState()).to.deep.equal({});
    rerender();
    expect(result.current.value).to.equal(next);
    expect(result.current.width).to.equal(2);
  });

  it('ignores stale direct and functional writes without notifying subscribers', function () {
    const { result } = renderHook(() => useTabState('key', 1), {
      wrapper: TabStoreProvider,
    });
    const set = result.current[1];
    act(() => cleanupTabState('test-tab-id'));
    let notifications = 0;
    const unsubscribe = tabStateStore.subscribe(() => {
      notifications++;
    });
    try {
      act(() => {
        set(2);
        set(() => {
          throw new Error('late updater');
        });
      });
      expect(notifications).to.equal(0);
      expect(tabStateStore.getState()).to.deep.equal({});
    } finally {
      unsubscribe();
    }
  });

  it('shares one initialization and preserves explicit undefined for both readers', function () {
    const { result, rerender } = renderHook(
      () => {
        const first = useTabState<number | undefined>('key', () => 1);
        const second = useTabState<number | undefined>('key', () => {
          throw new Error('second initializer');
        });
        return { first, second };
      },
      { wrapper: TabStoreProvider }
    );
    expect(result.current.second[0]).to.equal(1);
    act(() => result.current.first[1](undefined));
    expect(result.current.second[0]).to.equal(undefined);
    act(() =>
      result.current.second[1]((value) => (value === undefined ? 3 : 4))
    );
    expect(result.current.first[0]).to.equal(3);
    act(() => result.current.second[1](undefined));
    act(() => cleanupTabState('test-tab-id'));
    rerender();
    expect(result.current.first[0]).to.equal(undefined);
    expect(result.current.second[0]).to.equal(undefined);
  });

  it('allows a fresh mount to initialize a cleaned tab id again', function () {
    const first = renderHook(() => useTabState('key', 1), {
      wrapper: TabStoreProvider,
    });
    act(() => cleanupTabState('test-tab-id'));
    first.unmount();
    const second = renderHook(() => useTabState('key', 2), {
      wrapper: TabStoreProvider,
    });
    expect(second.result.current[0]).to.equal(2);
  });

  it('ignores unknown cleanups and preserves mounted values across reset', function () {
    const { result, rerender } = renderHook(() => useTabState('key', 1), {
      wrapper: TabStoreProvider,
    });
    const before = tabStateStore.getState();
    act(() => cleanupTabState('unknown'));
    expect(tabStateStore.getState()).to.equal(before);
    act(() => result.current[1](2));
    act(() => resetTabState());
    act(() => result.current[1](3));
    rerender();
    expect(result.current[0]).to.equal(2);
    expect(tabStateStore.getState()).to.deep.equal({});
  });
});
