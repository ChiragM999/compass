import { applyMiddleware, createStore } from 'redux';
import type { ConnectionsService } from '@mongodb-js/compass-connections/provider';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import thunk from 'redux-thunk';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import reducer, { connectionDisconnected } from '../modules';
import { FieldStoreContext } from './context';

export function activatePlugin(
  _initialProps: unknown,
  { connections, logger }: { connections: ConnectionsService; logger: Logger },
  { on, cleanup }: ActivateHelpers
) {
  const pending = new Map<string, AbortController>();
  let disposed = false;
  function getConnectionSignal(connectionId: string) {
    if (
      disposed ||
      connections.getConnectionById(connectionId)?.status === 'disconnected'
    ) {
      return AbortSignal.abort();
    }
    let controller = pending.get(connectionId);
    if (!controller) {
      controller = new AbortController();
      pending.set(connectionId, controller);
    }
    return controller.signal;
  }
  const store = Object.assign(
    createStore(
      reducer,
      applyMiddleware(thunk.withExtraArgument({ logger, getConnectionSignal }))
    ),
    { getConnectionSignal }
  );
  on(connections, 'disconnected', (connectionInfoId: string) => {
    pending.get(connectionInfoId)?.abort();
    pending.delete(connectionInfoId);
    store.dispatch(connectionDisconnected(connectionInfoId));
  });

  return {
    store,
    deactivate() {
      disposed = true;
      for (const controller of pending.values()) {
        controller.abort();
      }
      pending.clear();
      cleanup();
    },
    context: FieldStoreContext,
  };
}
