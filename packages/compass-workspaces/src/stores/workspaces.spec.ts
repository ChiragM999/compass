import { EventEmitter } from 'node:events';
import React from 'react';
import { expect } from 'chai';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import type { Workspace, WorkspaceTab } from '@mongodb-js/workspace-info';
import {
  createPluginTestHelpers,
  render,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { ConfirmationModalArea } from '@mongodb-js/compass-components';
import WorkspacesPlugin from '../index';
import type { activateWorkspacePlugin } from '../index';
import type { ConnectionInfo } from '../../../connection-info/dist';
import { setTabDestroyHandler } from '../components/workspace-close-handler';
import * as workspacesSlice from './workspaces';
import { _bulkTabsClose } from './workspaces';

type WorkspacesStore = ReturnType<typeof activateWorkspacePlugin>['store'];

describe('tabs behavior', function () {
  function configureStore() {
    const { activatePluginWithConnections } = createPluginTestHelpers(
      WorkspacesPlugin.withMockServices({
        instancesManager: new TestMongoDBInstanceManager(),
      }),
      { onActiveWorkspaceTabChange: () => undefined }
    );
    const result = activatePluginWithConnections();
    return result.plugin.store;
  }

  function openTabs(
    store: WorkspacesStore,
    connectionNamespaces: Record<ConnectionInfo['id'], string[]> = {
      connection1: ['test.foo', 'test.bar', 'test.buz'],
    }
  ) {
    for (const connectionId in connectionNamespaces) {
      connectionNamespaces[connectionId].forEach((namespace) => {
        store.dispatch(
          openWorkspace(
            { type: 'Collection', namespace, connectionId },
            {
              newTab: true,
            }
          )
        );
      });
    }
  }

  const {
    openWorkspace,
    openTabFromCurrent,
    selectTab,
    selectNextTab,
    selectPrevTab,
    moveTab,
    closeTab,
    collectionRenamed,
    collectionRemoved,
    databaseRemoved,
    connectionDisconnected,
    collectionSubtabSelected,
    openFallbackWorkspace: openFallbackTab,
    getActiveTab,
    duplicateTab,
    closeAllOtherTabs,
  } = workspacesSlice;

  it('keeps an explicit empty split until merged or filled', async function () {
    const store = configureStore();
    openTabs(store, { a: ['a.one'] });
    const first = store.getState().activeTabId;
    const { toggleSplit, selectSide, setSplitRatio } = workspacesSlice;
    store.dispatch(toggleSplit());
    store.dispatch(selectSide('left'));
    expect(store.getState().activeTabId).to.equal(first);
    store.dispatch(selectSide('right'));
    store.dispatch(setSplitRatio(0.6));
    expect(store.getState().activeTabIdByGroup).to.deep.equal([first, null]);
    expect(store.getState().activeTabId).to.equal(null);
    expect(store.getState().activeGroup).to.equal(1);
    store.dispatch(toggleSplit());
    expect(store.getState().activeTabId).to.equal(first);
    expect(store.getState().split).to.equal(null);
    store.dispatch(toggleSplit());
    store.dispatch(
      openWorkspace({
        type: 'Collection',
        namespace: 'a.one',
        connectionId: 'a',
      })
    );
    expect(store.getState().tabs.map((t) => t.group)).to.have.members([0, 1]);
    expect(getActiveTab(store.getState())?.group).to.equal(1);
    await store.dispatch(
      closeTab(workspacesSlice.getActiveTabIndex(store.getState()))
    );
    expect(store.getState().split).to.equal(null);
    expect(store.getState().activeTabId).to.equal(first);
    store.dispatch(toggleSplit());
    store.dispatch(openTabFromCurrent());
    expect(getActiveTab(store.getState())?.group).to.equal(1);
    expect(store.getState().tabs).to.have.length(2);
  });

  describe('REVIEW 12c: focused empty group', function () {
    function emptyRightWithTwoLeft() {
      const store = configureStore();
      openTabs(store, { a: ['a.one'] });
      const { toggleSplit, selectSide } = workspacesSlice;
      store.dispatch(toggleSplit());
      store.dispatch(selectSide('left'));
      store.dispatch(
        openWorkspace(
          { type: 'Collection', namespace: 'b.two', connectionId: 'b' },
          { newTab: true }
        )
      );
      store.dispatch(selectSide('right'));
      const s = store.getState();
      expect(s.split?.emptyGroup).to.equal(1);
      expect(s.activeGroup).to.equal(1);
      expect(s.activeTabId).to.equal(null);
      expect(s.tabs.filter((t) => t.group === 0)).to.have.length(2);
      return store;
    }

    it('keeps focus in the empty group when a background left tab is closed', async function () {
      const store = emptyRightWithTwoLeft();
      // Click X on the non-selected left tab
      const s = store.getState();
      const leftSelected = s.activeTabIdByGroup[0];
      const other = s.tabs.findIndex(
        (t) => t.group === 0 && t.id !== leftSelected
      );
      await store.dispatch(closeTab(other));
      expect(store.getState().split?.emptyGroup).to.equal(1);
      expect(store.getState().activeGroup).to.equal(1);
      expect(store.getState().activeTabId).to.equal(null);
    });

    it('keeps focus in the empty group when a left tab connection disconnects', function () {
      const store = emptyRightWithTwoLeft();
      store.dispatch(connectionDisconnected('a'));
      expect(store.getState().split?.emptyGroup).to.equal(1);
      expect(store.getState().activeGroup).to.equal(1);
      expect(store.getState().activeTabId).to.equal(null);
    });

    it('keeps focus in the empty group when a left collection is dropped', function () {
      const store = emptyRightWithTwoLeft();
      store.dispatch(collectionRemoved('a', 'a.one'));
      expect(store.getState().split?.emptyGroup).to.equal(1);
      expect(store.getState().activeGroup).to.equal(1);
      expect(store.getState().activeTabId).to.equal(null);
    });

    it('opens the next sidebar click in the empty group after a background close', async function () {
      const store = emptyRightWithTwoLeft();
      const s = store.getState();
      const leftSelected = s.activeTabIdByGroup[0];
      const other = s.tabs.findIndex(
        (t) => t.group === 0 && t.id !== leftSelected
      );
      await store.dispatch(closeTab(other));
      store.dispatch(
        openWorkspace({
          type: 'Collection',
          namespace: 'b.three',
          connectionId: 'b',
        })
      );
      // Expected: b.three opens in the empty right group, b.two survives
      expect(
        store
          .getState()
          .tabs.map((t) => ('namespace' in t ? t.namespace : null))
      ).to.include('b.two');
      expect(getActiveTab(store.getState())?.group).to.equal(1);
    });
  });

  it('opens a link on the right from either side', function () {
    const store = configureStore();
    openTabs(store, { a: ['a.one', 'a.two'] });
    const openLink = (namespace: string) => {
      store.dispatch(
        openWorkspace(
          { type: 'Collection', namespace, connectionId: 'a' },
          { splitView: true, newTab: true }
        )
      );
      const { tabs, activeTabIdByGroup, activeTabId } = store.getState();
      expect(activeTabId).to.equal(activeTabIdByGroup[1]);
      return activeTabIdByGroup.map((id, group) => {
        const tab = tabs.find((tab) => tab.id === id);
        expect(tab?.group).to.equal(group);
        return tab && 'namespace' in tab ? tab.namespace : null;
      });
    };
    expect(openLink('a.three')).to.deep.equal(['a.two', 'a.three']);
    // The other tabs stay where they are
    expect(store.getState().tabs.map(({ group }) => group)).to.deep.equal([
      0, 0, 1,
    ]);
    expect(openLink('a.four')).to.deep.equal(['a.three', 'a.four']);
    store.dispatch(workspacesSlice.selectSide('left'));
    expect(openLink('a.five')).to.deep.equal(['a.three', 'a.five']);
  });

  for (const newTab of [false, true]) {
    it(`${newTab ? 'opens another' : 'reuses the equal'} tab beside with newTab ${newTab}`, function () {
      const store = configureStore();
      openTabs(store, { a: ['a.one', 'a.two'] });
      store.dispatch(
        openWorkspace(
          { type: 'Collection', namespace: 'a.one', connectionId: 'a' },
          { splitView: true, newTab }
        )
      );
      expect(store.getState().tabs).to.have.length(newTab ? 3 : 2);
    });
  }

  it('keeps the surviving group selected through disconnect and close all', function () {
    const store = configureStore();
    openTabs(store, { a: ['a.one', 'a.two'], b: ['b.one'] });
    store.dispatch(workspacesSlice.toggleSplit());
    store.dispatch(duplicateTab(2));
    const right = store.getState().activeTabId;
    expect(getActiveTab(store.getState())?.group).to.equal(1);
    store.dispatch(workspacesSlice.selectSide('left'));
    store.dispatch(connectionDisconnected('a'));
    expect(store.getState().split).to.equal(null);
    expect(store.getState().activeGroup).to.equal(0);
    expect(store.getState().activeTabId).to.equal(right);
    expect(store.getState().activeTabIdByGroup).to.deep.equal([right, null]);
    store.dispatch(connectionDisconnected('b'));
    expect(store.getState().tabs).to.be.empty;
    expect(store.getState().activeTabId).to.equal(null);
    expect(store.getState().activeTabIdByGroup).to.deep.equal([null, null]);
  });

  it('reopens a closed tab in the newly focused group', async function () {
    const store = configureStore();
    openTabs(store);
    store.dispatch(openWorkspace({ type: 'My Queries' }, { newTab: true }));
    store.dispatch(workspacesSlice.splitTab(2, 'right'));
    await store.dispatch(closeTab(3));
    store.dispatch(workspacesSlice.selectSide('right'));
    store.dispatch(workspacesSlice.reopenClosedTab());
    const state = store.getState();
    expect(getActiveTab(state)?.type).to.equal('My Queries');
    expect(getActiveTab(state)?.group).to.equal(1);
    expect(state.activeTabIdByGroup[1]).to.equal(state.activeTabId);
  });

  it('forgets closed tabs when their connection points to another server', async function () {
    const { activatePluginWithConnections } = createPluginTestHelpers(
      WorkspacesPlugin.withMockServices({
        instancesManager: new TestMongoDBInstanceManager(),
      }),
      { onActiveWorkspaceTabChange: () => undefined }
    );
    const connection = {
      id: 'shop',
      connectionOptions: { connectionString: 'mongodb://one' },
    };
    const { plugin, connectionsStore } = activatePluginWithConnections(
      undefined,
      { connections: [connection] }
    );
    const { actions } = connectionsStore;
    await actions.connect(connection);
    openTabs(plugin.store, { shop: ['shop.orders'], other: ['shop.orders'] });
    await plugin.store.dispatch(closeTab(1));
    await plugin.store.dispatch(closeTab(0));

    await actions.disconnect('shop');
    await actions.connect(connection);
    expect(plugin.store.getState().closedTabs).to.have.length(2);

    await actions.disconnect('shop');
    await actions.connect({
      ...connection,
      connectionOptions: { connectionString: 'mongodb://two' },
    });
    expect(
      plugin.store.getState().closedTabs.map(({ tab }) => tab)
    ).to.have.nested.property('[0].connectionId', 'other');
    expect(plugin.store.getState().closedTabs).to.have.length(1);
  });

  it('keeps tabs with unsaved work when the connection closes unexpectedly', async function () {
    const { activatePluginWithConnections } = createPluginTestHelpers(
      WorkspacesPlugin.withMockServices({
        instancesManager: new TestMongoDBInstanceManager(),
      }),
      { onActiveWorkspaceTabChange: () => undefined }
    );
    const connection = {
      id: 'shop',
      connectionOptions: { connectionString: 'mongodb://one' },
    };
    const { plugin, connectionsStore, getDataServiceForConnection } =
      activatePluginWithConnections(undefined, { connections: [connection] });
    await connectionsStore.actions.connect(connection);
    openTabs(plugin.store, { shop: ['shop.orders', 'shop.customers'] });
    openTabs(plugin.store, { other: ['shop.orders'] });
    const [unsaved, , other] = plugin.store.getState().tabs;
    const cleanup = setTabDestroyHandler('close', unsaved.id, () => false);
    try {
      const dataService: unknown = getDataServiceForConnection('shop');
      if (!(dataService instanceof EventEmitter)) {
        throw new Error('Expected a mock that emits events');
      }
      dataService.emit('close');
      expect(plugin.store.getState().tabs).to.deep.equal([unsaved, other]);
      expect(connectionsStore.getState().connections.byId.shop.status).to.equal(
        'connected'
      );
    } finally {
      cleanup();
    }
  });

  it('restores to group one without changing the selected workspace', function () {
    const store = configureStore();
    openTabs(store);
    const active = store.getState().activeTabId;
    store.dispatch({
      type: workspacesSlice.WorkspacesActions.RestoreWorkspaces,
      tabs: [{ type: 'My Queries' }, { type: 'Welcome' }],
    });
    expect(store.getState().tabs).to.have.length(5);
    expect(store.getState().tabs.every((tab) => tab.group === 0)).to.be.true;
    expect(store.getState().activeTabIdByGroup).to.deep.equal([active, null]);
  });

  it('cycles in strip order and merges left before right', function () {
    const store = configureStore();
    openTabs(store);
    const [a, b, c] = store.getState().tabs;
    store.dispatch(selectTab(1));
    store.dispatch(workspacesSlice.toggleSplit());
    expect(store.getState().activeTabIdByGroup).to.deep.equal([c.id, b.id]);
    store.dispatch(selectNextTab());
    expect(store.getState().activeTabId).to.equal(b.id);
    store.dispatch(workspacesSlice.selectSide('left'));
    store.dispatch(selectNextTab());
    expect(store.getState().activeTabId).to.equal(a.id);
    store.dispatch(selectPrevTab());
    expect(store.getState().activeTabId).to.equal(c.id);
    store.dispatch(workspacesSlice.endSplit());
    expect(store.getState().tabs.map((t) => t.id)).to.deep.equal([
      a.id,
      c.id,
      b.id,
    ]);
    expect(store.getState().tabs.every((t) => t.group === 0)).to.be.true;
  });
  it('opens in the focused group, moves tabs and collapses an empty group', async function () {
    const store = configureStore();
    openTabs(store);
    store.dispatch(workspacesSlice.toggleSplit());
    store.dispatch(openWorkspace({ type: 'My Queries' }, { newTab: true }));
    expect(getActiveTab(store.getState())?.group).to.equal(1);
    store.dispatch(workspacesSlice.splitTab(3, 'left'));
    expect(getActiveTab(store.getState())?.group).to.equal(0);
    await store.dispatch(closeTab(2));
    expect(store.getState().split).to.equal(null);
    expect(store.getState().tabs.every((t) => t.group === 0)).to.be.true;
  });
  describe('openWorkspace', function () {
    it('should open a tab and make it active', function () {
      const store = configureStore();
      store.dispatch(openWorkspace({ type: 'My Queries' }));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(1);
      expect(state).to.have.nested.property('tabs[0].type', 'My Queries');
      expect(state).to.have.property('activeTabId', state.tabs[0].id);
    });

    it('should open the workspace over existing tab by default', function () {
      const store = configureStore();
      for (const ns of ['foo', 'bar', 'buz', 'bla']) {
        store.dispatch(
          openWorkspace({
            type: 'Collections',
            namespace: ns,
            connectionId: 'abc',
          })
        );
      }
      expect(store.getState()).to.have.property('tabs').have.lengthOf(1);
    });

    it('should open the workspace in new tab if any `replace` handlers returned `false`', function () {
      const store = configureStore();
      for (const ns of ['foo', 'bar', 'buz', 'bla']) {
        store.dispatch(
          openWorkspace({
            type: 'Collections',
            namespace: ns,
            connectionId: 'abc',
          })
        );
        setTabDestroyHandler('replace', store.getState().activeTabId!, () => {
          return false;
        });
      }
      expect(store.getState()).to.have.property('tabs').have.lengthOf(4);
    });

    it('when `newTab` is `true` should open a workspace in new tab even if another exists', function () {
      const store = configureStore();
      store.dispatch(openWorkspace({ type: 'My Queries' }));
      store.dispatch(openWorkspace({ type: 'My Queries' }, { newTab: true }));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(2);
      expect(state).to.have.nested.property('tabs[0].type', 'My Queries');
      expect(state).to.have.nested.property('tabs[1].type', 'My Queries');
      expect(state).to.have.property('activeTabId', state.tabs[1].id);
    });

    it('when the connection differs from the active tab, it should open a workspace in new tab', function () {
      const store = configureStore();
      store.dispatch(
        openWorkspace({ type: 'Databases', connectionId: 'connectionA' })
      );
      store.dispatch(
        openWorkspace({ type: 'Databases', connectionId: 'connectionB' })
      );
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(2);
      expect(state).to.have.nested.property('tabs[0].type', 'Databases');
      expect(state).to.have.nested.property('tabs[1].type', 'Databases');
      expect(state).to.have.property('activeTabId', state.tabs[1].id);
    });

    it('should select already opened tab when trying to open a new one with the same attributes', function () {
      const store = configureStore();
      openTabs(store);
      const currentState1 = store.getState();

      // opening literally the same tab, state is not changed
      store.dispatch(
        openWorkspace({
          type: 'Collection',
          namespace: 'test.buz',
          connectionId: 'connection1',
        })
      );

      expect(store.getState()).to.eq(currentState1);

      // opening "My Queries" so that the current active workspace type is
      // different
      store.dispatch(openWorkspace({ type: 'My Queries' }));
      const currentState2 = store.getState();

      // opening an existing tab changes the active id, but doesn't change the
      // tabs array
      store.dispatch(
        openWorkspace({
          type: 'Collection',
          namespace: 'test.foo',
          connectionId: 'connection1',
        })
      );
      expect(store.getState()).to.have.property('tabs', currentState2.tabs);
      expect(store.getState()).to.have.property(
        'activeTabId',
        currentState2.tabs[0].id
      );
    });

    it('should not change any state when opening a workspace for the active tab even if other similar workspaces are open', function () {
      const store = configureStore();
      openTabs(store, { connection1: ['db.coll', 'db.coll', 'db.coll'] });
      const currentState = store.getState();
      store.dispatch(
        openWorkspace({
          type: 'Collection',
          namespace: 'db.coll',
          connectionId: 'connection1',
        })
      );
      expect(store.getState()).to.eq(currentState);
    });
  });

  describe('openTabFromCurrent', function () {
    it('should open a tab that copies current active tab', function () {
      const store = configureStore();
      openTabs(store);
      const currentActiveTab = workspacesSlice.getActiveTab(store.getState());
      store.dispatch(openTabFromCurrent());
      const state = store.getState();
      const newActiveTab = workspacesSlice.getActiveTab(state);
      expect(newActiveTab).to.not.eq(currentActiveTab);
      expect(state).to.have.property('tabs').have.lengthOf(4);
      expect(state).to.have.nested.property(
        'tabs[3].namespace',
        (currentActiveTab as any)?.namespace
      );
      expect(state).to.have.property('activeTabId', newActiveTab?.id);
    });
  });

  describe('selectTab', function () {
    it('should select tab by index', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(selectTab(0));
      const state = store.getState();
      expect(state).to.have.property('activeTabId', state.tabs[0].id);
      store.dispatch(selectTab(0));
      expect(store.getState()).to.eq(state);
    });
  });

  describe('selectNextTab', function () {
    it('should select next tab', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(selectNextTab());
      const state1 = store.getState();
      expect(state1).to.have.property('activeTabId', state1.tabs[0].id);
      store.dispatch(selectNextTab());
      const state2 = store.getState();
      expect(state2).to.have.property('activeTabId', state2.tabs[1].id);
      store.dispatch(selectNextTab());
      const state3 = store.getState();
      expect(state3).to.have.property('activeTabId', state3.tabs[2].id);
      store.dispatch(selectNextTab());
      const state4 = store.getState();
      expect(state4).to.have.property('activeTabId', state4.tabs[0].id);
    });
  });

  describe('selectPrevTab', function () {
    it('should select previous tab', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(selectPrevTab());
      const state1 = store.getState();
      expect(state1).to.have.property('activeTabId', state1.tabs[1].id);
      store.dispatch(selectPrevTab());
      const state2 = store.getState();
      expect(state2).to.have.property('activeTabId', state2.tabs[0].id);
      store.dispatch(selectPrevTab());
      const state3 = store.getState();
      expect(state3).to.have.property('activeTabId', state3.tabs[2].id);
      store.dispatch(selectPrevTab());
      const state4 = store.getState();
      expect(state4).to.have.property('activeTabId', state4.tabs[1].id);
    });
  });

  describe('moveTab', function () {
    it('should move tab from one index to another and preserve active tab id', function () {
      const store = configureStore();
      openTabs(store);
      const currentActiveTab = workspacesSlice.getActiveTab(store.getState());
      store.dispatch(moveTab(2, 0));
      const state = store.getState();
      expect(state).to.have.property('activeTabId', currentActiveTab?.id);
      expect(state).to.have.nested.property('tabs[0]', currentActiveTab);
    });
  });

  describe('closeTab', function () {
    it('should close tab and make another tab active if needed', async function () {
      const store = configureStore();
      openTabs(store);
      const currentActiveTab = workspacesSlice.getActiveTab(store.getState());
      // closing inactive tab
      await store.dispatch(closeTab(0));
      const state1 = store.getState();
      expect(state1).to.have.property('tabs').have.lengthOf(2);
      // active tab didn't change
      expect(state1).to.have.property('activeTabId', currentActiveTab?.id);
      // closing active tab
      await store.dispatch(closeTab(1));
      const state2 = store.getState();
      expect(state2).to.have.property('tabs').have.lengthOf(1);
      // another tab was selected
      expect(state2)
        .to.have.property('activeTabId')
        .not.eq(currentActiveTab?.id);
    });

    it('says what is lost with a data modeling tab', async function () {
      const store = configureStore();
      store.dispatch(openWorkspace({ type: 'Data Modeling' }));
      const [tab] = store.getState().tabs;
      const cleanup = setTabDestroyHandler('close', tab.id, () => false);
      render(React.createElement(ConfirmationModalArea));
      try {
        const closing = store.dispatch(closeTab(0));
        const dialog = await screen.findByTestId('confirm-tab-close');
        expect(dialog).to.contain.text(
          'A running analysis will stop and unsaved diagram changes will be lost.'
        );
        userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await closing;
        expect(store.getState().tabs).to.deep.equal([tab]);
      } finally {
        cleanup();
      }
    });
  });

  describe('collectionRenamed', function () {
    it('should not change state if no tabs were renamed', function () {
      const store = configureStore();
      openTabs(store);
      const state = store.getState();
      store.dispatch(collectionRenamed('connection1', 'foo.bar', 'foo.buz'));
      expect(store.getState()).to.eq(state);
    });

    it('should replace applicable tabs with the new namespace', function () {
      const store = configureStore();
      openTabs(store);
      const tabToRename = store
        .getState()
        .tabs.find(
          (tab) => tab.type === 'Collection' && tab.namespace === 'test.foo'
        );
      store.dispatch(
        collectionRenamed('connection1', 'test.foo', 'test.new-foo')
      );
      const state = store.getState();
      expect(
        state.tabs.find(
          (tab) => tab.type === 'Collection' && tab.namespace === 'test.foo'
        )
      ).to.not.exist;
      const renamed = state.tabs.find(
        (tab) => tab.type === 'Collection' && tab.namespace === 'test.new-foo'
      );
      expect(renamed).to.exist;
      expect(renamed).to.not.eq(tabToRename);
    });
  });

  describe('collectionRemoved', function () {
    it('should not change state if no tabs were removed', function () {
      const store = configureStore();
      openTabs(store);
      const state = store.getState();
      store.dispatch(collectionRenamed('connection1', 'foo.bar', 'foo.buz'));
      expect(store.getState()).to.eq(state);
    });

    it('should remove all tabs with matching namespace', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(collectionRemoved('connection1', 'test.foo'));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(2);
      expect(
        state.tabs.find(
          (tab) => tab.type === 'Collection' && tab.namespace === 'test.foo'
        )
      ).to.not.exist;
    });
  });

  describe('databaseRemoved', function () {
    it('should not change state if no tabs were removed', function () {
      const store = configureStore();
      openTabs(store);
      const state = store.getState();

      store.dispatch(databaseRemoved('connection1', 'blah'));
      expect(store.getState()).to.eq(state);
    });

    it('should remove all tabs with matching namespace', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(
        openWorkspace({
          type: 'Collections',
          connectionId: '1',
          namespace: 'test',
        })
      );
      store.dispatch(openWorkspace({ type: 'My Queries' }));
      const myQueriesTab = workspacesSlice.getActiveTab(store.getState());
      store.dispatch(databaseRemoved('connection1', 'test'));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(1);
      expect(state).to.have.property('tabs').deep.eq([myQueriesTab]);
    });

    it('should remove all tabs completely if all of them match namespace', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(databaseRemoved('connection1', 'test'));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(0);
      expect(state).to.have.property('tabs').deep.eq([]);
      expect(state).to.have.property('activeTabId', null);
    });
  });

  describe('connectionDisconnected', function () {
    it('should not change state if no tabs were removed', function () {
      const store = configureStore();
      openTabs(store);
      const state = store.getState();
      store.dispatch(connectionDisconnected('otherConnection'));
      expect(store.getState()).to.eq(state);
    });

    it('should remove all tabs with matching connection', function () {
      const store = configureStore();
      openTabs(store, {
        connectionA: ['dbA', 'dbA.coll'],
        connectionB: ['dbB', 'dbB.coll'],
      });
      store.dispatch(connectionDisconnected('connectionA'));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(2);
      expect(state).to.have.nested.property('tabs[0].namespace', 'dbB');
      expect(state).to.have.nested.property('tabs[1].namespace', 'dbB.coll');
    });

    it('when the active tab is removed, it should make the next tab active', function () {
      const store = configureStore();
      const connectionId = 'connectionA';
      const connectionTab: Pick<
        Workspace<'Databases'>,
        'type' | 'connectionId'
      > = {
        type: 'Databases',
        connectionId,
      };
      store.dispatch(openWorkspace(connectionTab));
      store.dispatch(openWorkspace({ type: 'My Queries' }, { newTab: true }));
      store.dispatch(selectPrevTab());

      expect(getActiveTab(store.getState())).to.have.property(
        'type',
        'Databases'
      );
      expect(getActiveTab(store.getState())).to.have.property(
        'connectionId',
        connectionId
      );

      store.dispatch(connectionDisconnected(connectionId));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(1);
      expect(getActiveTab(state)).to.have.property('type', 'My Queries');
    });

    it('should remove all tabs completely if all of them belong to the connection', function () {
      const store = configureStore();
      openTabs(store);
      store.dispatch(connectionDisconnected('connection1'));
      const state = store.getState();
      expect(state).to.have.property('tabs').have.lengthOf(0);
      expect(state).to.have.property('tabs').deep.eq([]);
      expect(state).to.have.property('activeTabId', null);
    });
  });

  describe('collectionSubtabSelected', function () {
    it('should select collection subtab', function () {
      const store = configureStore();
      openTabs(store);

      const activeTabId = store.getState().activeTabId;

      store.getState().tabs.forEach(({ id }, index) => {
        store.dispatch(collectionSubtabSelected(id, 'Indexes'));
        expect(store.getState().tabs[index]).to.have.property(
          'subTab',
          'Indexes'
        );

        expect(
          store.getState().activeTabId,
          'it does not change active tab id'
        ).to.equal(activeTabId);
      });
    });
  });

  describe('openFallbackTab', function () {
    it('should replace the tab with a fallback namespace', function () {
      const store = configureStore();

      store.dispatch(
        openWorkspace({
          type: 'Collection',
          connectionId: '1',
          namespace: 'foo.bar',
        })
      );
      expect(store.getState().tabs).to.have.lengthOf(1);
      expect(getActiveTab(store.getState())).to.have.property(
        'type',
        'Collection'
      );
      expect(getActiveTab(store.getState())).to.have.property(
        'namespace',
        'foo.bar'
      );

      // Replace collection tab with collections list one
      store.dispatch(openFallbackTab(getActiveTab(store.getState())!, 'foo'));
      expect(store.getState().tabs).to.have.lengthOf(1);
      expect(getActiveTab(store.getState())).to.have.property(
        'type',
        'Collections'
      );
      expect(getActiveTab(store.getState())).to.have.property(
        'namespace',
        'foo'
      );

      // Replace collections list tab with the databases list
      store.dispatch(openFallbackTab(getActiveTab(store.getState())!, null));
      expect(store.getState().tabs).to.have.lengthOf(1);
      expect(getActiveTab(store.getState())).to.have.property(
        'type',
        'Databases'
      );
      expect(getActiveTab(store.getState())).to.not.have.property('namespace');
    });
  });

  describe('duplicateTab', function () {
    it('should duplicate tab by index', function () {
      const store = configureStore();
      openTabs(store);
      const tabCountBefore = store.getState().tabs.length;

      store.dispatch(duplicateTab(1));
      const state = store.getState();
      expect(state)
        .to.have.property('tabs')
        .have.lengthOf(tabCountBefore + 1);
      const { id: existingTabId, ...existingTabState } = state.tabs[1];
      const { id: newTabId, ...newTabState } = state.tabs[2];
      // We expect their ids to differ
      expect(existingTabId).to.not.equal(newTabId);
      // but other properties should be the same
      expect(existingTabState).to.deep.equal(newTabState);
    });
  });

  describe('closeAllOtherTabs', function () {
    it('should close all other tabs by index', async function () {
      const store = configureStore();
      openTabs(store);
      const stateBefore = store.getState();
      expect(stateBefore.tabs.length).to.be.greaterThan(1);

      await store.dispatch(closeAllOtherTabs(1));
      const state = store.getState();
      expect(state.tabs.length).to.equal(1);
      expect(state).to.have.property('activeTabId', stateBefore.tabs[1].id);
      expect(state.tabs[0]).deep.equal(stateBefore.tabs[1]);
    });
  });
});

describe('_bulkTabsClose', function () {
  it('Scenario 1: Active tab is not closed', function () {
    const { tabs, activeTabId } = _bulkTabsClose({
      state: {
        tabs: [
          { group: 0, type: 'Databases', connectionId: 'abc', id: 'abc_dbs' },
          { group: 0, type: 'Databases', connectionId: 'bcd', id: 'bcd_dbs' },
          { group: 0, type: 'My Queries', id: 'active' },
        ],
        activeTabId: 'active',
        previousActiveTabId: null,
        split: null,
        activeGroup: 0,
        activeTabIdByGroup: [null, null],
        collectionInfo: {},
        databaseInfo: {},
        closedTabs: [],
      },
      isToBeClosed: (tab: WorkspaceTab) => tab.type === 'Databases',
    });

    expect(tabs).to.deep.equal([
      { group: 0, type: 'My Queries', id: 'active' },
    ]);
    expect(activeTabId).to.equal('active');
  });

  it('Scenario 2: Active tab is closed, the very next becomes active', function () {
    const { tabs, activeTabId } = _bulkTabsClose({
      state: {
        tabs: [
          {
            group: 0,
            type: 'Collections',
            connectionId: 'abc',
            id: 'abc_db_collections',
            namespace: 'db',
          },
          { group: 0, type: 'My Queries', id: 'active' },
          { group: 0, type: 'Databases', connectionId: 'abc', id: 'next_tab' },
          { group: 0, type: 'Databases', connectionId: 'bcd', id: 'bcd_dbs' },
        ],
        activeTabId: 'active',
        previousActiveTabId: null,
        split: null,
        activeGroup: 0,
        activeTabIdByGroup: [null, null],
        collectionInfo: {},
        databaseInfo: {},
        closedTabs: [],
      },
      isToBeClosed: (tab: WorkspaceTab) => tab.type === 'My Queries',
    });

    expect(tabs).to.deep.equal([
      {
        group: 0,
        type: 'Collections',
        connectionId: 'abc',
        id: 'abc_db_collections',
        namespace: 'db',
      },
      { group: 0, type: 'Databases', connectionId: 'abc', id: 'next_tab' },
      { group: 0, type: 'Databases', connectionId: 'bcd', id: 'bcd_dbs' },
    ]);
    expect(activeTabId).to.equal('next_tab');
  });

  it('Scenario 3: Active tab is closed & all the tabs after it are closed', function () {
    const { tabs, activeTabId } = _bulkTabsClose({
      state: {
        tabs: [
          {
            group: 0,
            type: 'Collections',
            connectionId: 'abc',
            id: 'abc_db_collections',
            namespace: 'db',
          },
          { group: 0, type: 'My Queries', id: 'last_remaining' },
          { group: 0, type: 'Databases', connectionId: 'abc', id: 'active' },
          { group: 0, type: 'Databases', connectionId: 'bcd', id: 'bcd_dbs' },
        ],
        activeTabId: 'active',
        previousActiveTabId: null,
        split: null,
        activeGroup: 0,
        activeTabIdByGroup: [null, null],
        collectionInfo: {},
        databaseInfo: {},
        closedTabs: [],
      },
      isToBeClosed: (tab: WorkspaceTab) => tab.type === 'Databases',
    });

    expect(tabs).to.deep.equal([
      {
        group: 0,
        type: 'Collections',
        connectionId: 'abc',
        id: 'abc_db_collections',
        namespace: 'db',
      },
      { group: 0, type: 'My Queries', id: 'last_remaining' },
    ]);
    expect(activeTabId).to.equal('last_remaining');
  });

  it('Scenario 4: All the tabs are closed', function () {
    const { tabs, activeTabId } = _bulkTabsClose({
      state: {
        tabs: [
          { group: 0, type: 'My Queries', id: 'queries' },
          { group: 0, type: 'Databases', connectionId: 'abc', id: 'abc_dbs' },
          { group: 0, type: 'Databases', connectionId: 'bcd', id: 'bcd_dbs' },
        ],
        activeTabId: 'active',
        previousActiveTabId: null,
        split: null,
        activeGroup: 0,
        activeTabIdByGroup: [null, null],
        collectionInfo: {},
        databaseInfo: {},
        closedTabs: [],
      },
      isToBeClosed: () => true,
    });

    expect(tabs).to.have.length(0);
    expect(activeTabId).to.equal(null);
  });
});
