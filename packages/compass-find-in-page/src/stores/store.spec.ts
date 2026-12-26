import { EventEmitter } from 'node:events';
import { expect } from 'chai';
import { activatePlugin, createFindInPageStore } from './store';

describe('CompassFindInPageStore [Store]', function () {
  it("should have an initial state of {status: 'enabled'}", function () {
    const { store } = activatePlugin();
    expect(store.getState()).to.be.deep.equal({
      searching: false,
      searchTerm: '',
      enabled: false,
    });
  });
  it('opens Find in Page when no active view handles the native Find command', function () {
    const ipc = Object.assign(new EventEmitter(), {
      call: () => Promise.resolve(),
    });
    const plugin = createFindInPageStore(ipc);
    try {
      ipc.emit('app:find');
      expect(plugin.store.getState().enabled).to.equal(true);
    } finally {
      plugin.deactivate();
    }
  });
});
