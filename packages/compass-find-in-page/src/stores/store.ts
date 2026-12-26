import { createStore, applyMiddleware } from 'redux';
import thunk from 'redux-thunk';
import { ipcRenderer } from '@mongodb-js/hadron-ipc';

import reducer, { toggleStatus, setSearchTerm } from '../modules';

export function activatePlugin() {
  return createFindInPageStore(ipcRenderer);
}

type FindCommandIPC = {
  on(event: 'app:find', listener: () => void): void;
  off(event: 'app:find', listener: () => void): void;
  call(
    method: 'app:stop-find-in-page',
    action: 'clearSelection'
  ): Promise<unknown>;
};

export function createFindInPageStore(ipc: FindCommandIPC | undefined) {
  const store = createStore(reducer, applyMiddleware(thunk));

  const onAppFind = () => {
    if (!window.dispatchEvent(new Event('app:find', { cancelable: true })))
      return;
    if (store.getState().enabled) {
      void ipc?.call('app:stop-find-in-page', 'clearSelection');
      store.dispatch(setSearchTerm(''));
    }
    store.dispatch(toggleStatus());
  };

  ipc?.on('app:find', onAppFind);

  return {
    store,
    deactivate() {
      ipc?.off('app:find', onAppFind);
    },
  };
}
