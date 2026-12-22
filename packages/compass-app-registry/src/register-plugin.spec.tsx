import { EventEmitter } from 'node:events';
import React, { StrictMode, createContext, useContext } from 'react';
import { render, screen, waitFor } from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import { createStore } from 'redux';
import { connect } from 'react-redux';
import {
  AppRegistryProvider,
  registerCompassPlugin,
  createActivateHelpers,
  createServiceLocator,
} from './';

describe('registerCompassPlugin', function () {
  it('allows registering plugins with a reflux-ish store', function () {
    const component = sinon.stub().callsFake(() => <></>);
    const activate = sinon.stub().returns({ store: { state: { foo: 'bar' } } });
    const Plugin = registerCompassPlugin({
      name: 'refluxish',
      component,
      activate,
    });
    expect(Plugin.displayName).to.equal('refluxish');
    render(
      <AppRegistryProvider>
        <Plugin />
      </AppRegistryProvider>
    );
    expect(activate).to.have.been.calledOnce;
    expect(activate.firstCall.args[0]).to.deep.equal({});
    expect(activate.firstCall.args[1]).to.have.property('localAppRegistry');
    expect(activate.firstCall.args[1]).to.have.property('globalAppRegistry');
    expect(component).to.have.been.calledOnceWith({
      store: { state: { foo: 'bar' } },
      actions: undefined,
      foo: 'bar',
    });
  });

  it('allows registering plugins with a proper reflux store', function () {
    const component = sinon.stub().callsFake(() => <></>);
    const store = { state: { foo: 'bar' } };
    const activate = sinon.stub().returns({ store });
    const Plugin = registerCompassPlugin({
      name: 'reflux',
      component,
      activate,
    });
    expect(Plugin.displayName).to.equal('reflux');
    render(
      <AppRegistryProvider>
        <Plugin />
      </AppRegistryProvider>
    );
    expect(activate).to.have.been.calledOnce;
    expect(activate.firstCall.args[0]).to.deep.equal({});
    expect(activate.firstCall.args[1]).to.have.property('localAppRegistry');
    expect(activate.firstCall.args[1]).to.have.property('globalAppRegistry');
    expect(component).to.have.been.calledOnceWith({
      store,
      actions: undefined,
      foo: 'bar',
    });
  });

  for (const updateBeforeSubscription of [true, false]) {
    it(
      updateBeforeSubscription
        ? 'reads a Reflux update published before subscribing'
        : 'does not render twice when the Reflux state is unchanged',
      function () {
        type State = { status: string };
        const listeners = new Set<(state: State) => void>();
        const store = {
          state: { status: 'fetching' },
          listen(listener: (state: State) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        };
        const renderStatus = sinon.spy();
        const Plugin = registerCompassPlugin({
          name: 'RefluxStatus',
          component({ status }: Partial<State>) {
            renderStatus(status);
            return <p>{status}</p>;
          },
          activate: () => ({ store, deactivate() {} }),
        });
        function UpdateBeforeSubscription() {
          React.useLayoutEffect(() => {
            // Reflux stores can mutate the same state object.
            store.state.status = 'ready';
            for (const listener of listeners) {
              listener(store.state);
            }
          }, []);
          return null;
        }

        const { unmount } = render(
          <AppRegistryProvider>
            <Plugin />
            {updateBeforeSubscription && <UpdateBeforeSubscription />}
          </AppRegistryProvider>
        );

        if (updateBeforeSubscription) {
          expect(screen.getByText('ready')).to.exist;
          expect(
            renderStatus.getCalls().map((call) => call.args[0])
          ).to.deep.equal(['fetching', 'ready']);
        } else {
          expect(screen.getByText('fetching')).to.exist;
          expect(renderStatus).to.have.been.calledOnce;
        }
        unmount();
        expect(listeners.size).to.equal(0);
      }
    );
  }

  it('allows registering plugins with a redux store', async function () {
    const connector = connect(({ counter }) => ({ counter }));
    const component = sinon.stub().callsFake(() => <></>);
    const store = createStore(
      (state: { counter: number } | undefined, action: { type: 'inc' }) => {
        state ??= { counter: 0 };
        if (action.type === 'inc') return { counter: state.counter + 1 };
        return state;
      }
    );
    const activate = sinon.stub().returns({ store });
    const Plugin = registerCompassPlugin({
      name: 'redux',
      component: connector(component),
      activate,
    });
    expect(Plugin.displayName).to.equal('redux');
    render(
      <AppRegistryProvider>
        <Plugin />
      </AppRegistryProvider>
    );
    expect(activate).to.have.been.calledOnce;
    expect(activate.firstCall.args[0]).to.deep.equal({});
    expect(activate.firstCall.args[1]).to.have.property('localAppRegistry');
    expect(activate.firstCall.args[1]).to.have.property('globalAppRegistry');
    expect(component).to.have.been.calledWith({
      counter: 0,
      dispatch: store.dispatch,
    });
    store.dispatch({ type: 'inc' });
    await waitFor(() => {
      expect(component).to.have.been.calledWith({
        counter: 1,
        dispatch: store.dispatch,
      });
    });
  });

  it('allows registering a plugin with external services dependencies', function () {
    const dummy = { value: 'blah' };
    const blahContext = createContext(dummy);
    const useBlah = createServiceLocator(() => useContext(blahContext));

    const connector = connect();
    const component = sinon.stub().callsFake(() => <></>);
    const store = createStore(() => ({}));
    const activate = sinon.stub().returns({ store });
    const Plugin = registerCompassPlugin(
      {
        name: 'service1',
        component: connector(component),
        activate,
      },
      {
        blah: useBlah,
      }
    );
    expect(Plugin.displayName).to.equal('service1');
    render(
      <AppRegistryProvider>
        <Plugin />
      </AppRegistryProvider>
    );
    expect(activate.firstCall.args[1]).to.have.property('blah', dummy);
  });

  it('runs activate / deactivate only once (even in StrictMode)', function () {
    const deactivate = sinon.spy();
    const activate = sinon.stub().returns({ store: { state: {} }, deactivate });
    const Plugin = registerCompassPlugin({
      name: 'FooPlugin',
      component: function Component() {
        return <></>;
      },
      activate,
    });

    const { unmount } = render(
      <StrictMode>
        <AppRegistryProvider>
          <Plugin />
        </AppRegistryProvider>
      </StrictMode>
    );
    expect(activate, 'Expected activate() to have been called once').to.have
      .been.calledOnce;

    unmount();
    expect(deactivate, 'Expected deactivate() to have been called once').to.have
      .been.calledOnce;
  });
});

describe('ActivateHelpers', function () {
  describe('on', function () {
    it('should subscribe to event emitter', function () {
      const helpers = createActivateHelpers();
      const emitter = new EventEmitter();
      expect(emitter.listenerCount('foo')).to.eq(0);
      helpers.on(emitter, 'foo', () => {});
      expect(emitter.listenerCount('foo')).to.eq(1);
    });
  });

  describe('cleanup', function () {
    it('should remove listeners registered with on', function () {
      const helpers = createActivateHelpers();
      const emitter = new EventEmitter();
      helpers.on(emitter, 'foo', () => {});
      helpers.cleanup();
      expect(emitter.listenerCount('foo')).to.eq(0);
    });
  });

  describe('addCleanup', function () {
    it('should add custom cleanup function and call it when cleanup is called', function () {
      const helpers = createActivateHelpers();
      const cleanupFn = sinon.spy();
      helpers.addCleanup(cleanupFn);
      helpers.cleanup();
      expect(cleanupFn).to.have.been.calledOnce;
    });
  });
});
