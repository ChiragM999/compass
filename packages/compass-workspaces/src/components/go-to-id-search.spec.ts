import React from 'react';
import { Provider } from 'react-redux';
import type { AnyAction } from 'redux';
import {
  createPluginTestHelpers,
  render,
  screen,
} from '@mongodb-js/testing-library-compass';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import { Binary, Decimal128, Int32, Long, ObjectId, UUID } from 'bson';
import { expect } from 'chai';
import { spy, stub, useFakeTimers } from 'sinon';
import WorkspacesPlugin from '../index';
import { WorkspacesStoreContext } from '../stores/context';
import { openWorkspace, type WorkspacesState } from '../stores/workspaces';
import {
  GoToIdSearch,
  getCachedSearchDatabase,
  getIdForms,
  getIdSearchDatabase,
  getSearchableCollections,
  searchIdBatch,
  unwrapId,
  waitForCollectionNames,
} from './go-to-id-search';

describe('Find an ID anywhere', function () {
  const id = '65F0c1a2b3c4d5e6f7a8b9c0';
  const objectId = new ObjectId(id);

  it('skips system collections and collections without a supported known type', function () {
    const names = getSearchableCollections([
      { name: 'items', type: 'collection', inferred_from_privileges: false },
      {
        name: 'visibleByGrant',
        type: 'collection',
        inferred_from_privileges: true,
      },
      {
        name: 'system.views',
        type: 'collection',
        inferred_from_privileges: false,
      },
      { name: 'events', type: 'timeseries', inferred_from_privileges: false },
      { name: 'latest', type: 'view', inferred_from_privileges: false },
      { name: 'unknown', type: '', inferred_from_privileges: false },
      {
        name: 'oplog.rs',
        type: 'collection',
        oplog: true,
        inferred_from_privileges: false,
      },
      {
        name: 'special',
        type: 'collection',
        special: true,
        inferred_from_privileges: false,
      },
    ]);
    expect(names).to.deep.equal(['items']);
    expect(
      getIdSearchDatabase({
        type: 'Collections',
        namespace: 'local',
        id: 'local',
        connectionId: 'test',
        group: 0,
      })
    ).to.equal(undefined);
  });

  it('requires the ID index and matches returned IDs by exact BSON type and value', async function () {
    const find = spy(
      (
        ...[namespace]: Parameters<
          Parameters<typeof searchIdBatch>[0]['dataService']['find']
        >
      ) =>
        Promise.resolve(
          namespace.endsWith('.text')
            ? [{ _id: id }, { _id: id.toLowerCase() }]
            : [{ _id: id }, { _id: objectId }]
        )
    );
    const onResult = spy();
    await searchIdBatch({
      dataService: { find },
      database: 'shop',
      names: ['text', 'both'],
      id,
      maxTimeMS: 1000,
      signal: new AbortController().signal,
      onResult,
    });
    expect(find.callCount).to.equal(2);
    expect(find.firstCall.args.slice(0, 3)).to.deep.equal([
      'shop.text',
      { _id: { $in: [id, objectId] } },
      {
        projection: { _id: 1 },
        limit: 2,
        hint: { _id: 1 },
        maxTimeMS: 1000,
      },
    ]);
    expect(onResult.firstCall.args[0]).to.deep.equal({
      name: 'text',
      matches: [id],
      limitReached: true,
    });
    expect(onResult.secondCall.args[0]).to.deep.equal({
      name: 'both',
      matches: [id, objectId],
      limitReached: false,
    });
  });

  it('takes an id out of a pasted constructor and spaces', function () {
    const uuid = '7d3f9a52-6c1b-4e0f-8a2d-1b5c9e7f3a60';
    for (const [input, expected] of [
      [` ${id}\n`, id],
      [`ObjectId("${id}")`, id],
      [` new ObjectId( '${id}' ) `, id],
      [`UUID("${uuid}")`, uuid],
      ['ObjectId("order-1")', 'ObjectId("order-1")'],
      [' order 1 ', 'order 1'],
    ]) {
      expect(unwrapId(input)).to.equal(expected);
    }
  });

  it('searches the forms a text can mean, at most two', function () {
    const uuid = '7d3f9a52-6c1b-4e0f-8a2d-1b5c9e7f3a60';
    expect(getIdForms(id)).to.deep.equal([id, objectId]);
    expect(getIdForms(uuid)).to.deep.equal([uuid, new UUID(uuid)]);
    expect(getIdForms('42')).to.deep.equal(['42', 42]);
    expect(getIdForms('-1.5')).to.deep.equal(['-1.5', -1.5]);
    expect(getIdForms('9007199254740993')).to.deep.equal([
      '9007199254740993',
      Long.fromString('9007199254740993'),
    ]);
    for (const text of [
      'order-1',
      '007',
      '1e3',
      '0x10',
      '+1',
      '99999999999999999999',
    ]) {
      expect(getIdForms(text)).to.deep.equal([text]);
    }
    for (const digits of ['1'.repeat(24), '1'.repeat(32)])
      expect(getIdForms(digits)).to.have.length(2);
  });

  it('finds number and UUID ids in the types the server returns', async function () {
    const uuid = new UUID();
    const other = new Binary(new Uint8Array(16), Binary.SUBTYPE_UUID);
    const search = async (id: string, _id: unknown) => {
      const onResult = spy();
      const find = stub().resolves([{ _id }]);
      await searchIdBatch({
        dataService: { find },
        database: 'shop',
        names: ['items'],
        id,
        maxTimeMS: 2000,
        signal: new AbortController().signal,
        onResult,
      });
      expect(find.firstCall.args[1]).to.deep.equal({
        _id: { $in: getIdForms(id) },
      });
      return onResult.firstCall.args[0].matches;
    };
    for (const _id of [
      42,
      new Int32(42),
      Long.fromNumber(42),
      Decimal128.fromString('42'),
    ]) {
      expect(await search('42', _id)).to.deep.equal([42]);
    }
    expect(await search('42', '42')).to.deep.equal(['42']);
    expect(await search(uuid.toString(), uuid)).to.deep.equal([uuid]);
    expect(
      await search(
        uuid.toString(),
        new Binary(uuid.buffer, Binary.SUBTYPE_UUID)
      )
    ).to.deep.equal([uuid]);
    expect(await search(uuid.toString(), other)).to.deep.equal([]);
  });

  it('ignores collated string matches whose text differs', async function () {
    const onResult = spy();
    await searchIdBatch({
      dataService: { find: () => Promise.resolve([{ _id: id.toLowerCase() }]) },
      database: 'shop',
      names: ['text'],
      id,
      maxTimeMS: 2000,
      signal: new AbortController().signal,
      onResult,
    });
    expect(onResult.firstCall.args[0]).to.deep.equal({
      name: 'text',
      matches: [],
      limitReached: false,
    });
  });

  it('waits for metadata and releases the listener on completion, timeout or cancellation', async function () {
    const clock = useFakeTimers();
    try {
      const manager = new TestMongoDBInstanceManager();
      const instance = manager.getMongoDBInstanceForConnection();
      const database = instance.databases.add({
        _id: 'shop',
        collectionsStatus: 'fetching',
      });
      stub(manager, 'listMongoDBInstances').returns(
        new Map([['lab', instance]])
      );
      expect(getCachedSearchDatabase(manager, 'lab', 'shop')).to.equal(
        database
      );
      const off = spy(database, 'off');
      const controller = new AbortController();
      const finished = spy();
      const waiting = waitForCollectionNames(
        database,
        2000,
        controller.signal
      ).then(finished);
      await clock.tickAsync(1000);
      expect(finished.called).to.equal(false);
      database.set({ collectionsStatus: 'ready' });
      await waiting;
      expect(off.callCount).to.equal(1);

      database.set({ collectionsStatus: 'fetching' });
      const timeout = waitForCollectionNames(database, 2000, controller.signal);
      await clock.tickAsync(2000);
      await timeout;
      expect(off.callCount).to.equal(2);

      const cancelled = waitForCollectionNames(
        database,
        2000,
        controller.signal
      );
      controller.abort();
      await cancelled;
      expect(off.callCount).to.equal(3);
    } finally {
      clock.restore();
    }
  });

  it('aborts three active reads and ignores their late replies', async function () {
    const stop = new AbortController();
    const signals: AbortSignal[] = [];
    const resolutions: (() => void)[] = [];
    const onResult = spy();
    const search = searchIdBatch({
      dataService: {
        find(_namespace, filter, _options, executionOptions) {
          expect(filter).to.deep.equal({ _id: { $in: [' A text ID '] } });
          if (executionOptions?.abortSignal)
            signals.push(executionOptions.abortSignal);
          return new Promise((resolve) => resolutions.push(() => resolve([])));
        },
      },
      database: 'shop',
      names: ['one', 'two', 'three', 'four'],
      id: ' A text ID ',
      maxTimeMS: 2000,
      signal: stop.signal,
      onResult,
    });
    expect(signals).to.have.length(3);
    stop.abort();
    expect(signals.every((signal) => signal.aborted)).to.equal(true);
    resolutions.forEach((resolve) => resolve());
    await search;
    expect(onResult.callCount).to.equal(0);
    expect(signals).to.have.length(3);
  });

  it('counts a timed-out collection as failed', async function () {
    const clock = useFakeTimers();
    try {
      const onResult = spy();
      const search = searchIdBatch({
        dataService: {
          find(_namespace, _filter, _options, executionOptions) {
            return new Promise((_resolve, reject) => {
              executionOptions?.abortSignal?.addEventListener('abort', reject);
            });
          },
        },
        database: 'shop',
        names: ['slow'],
        id,
        maxTimeMS: 2000,
        signal: new AbortController().signal,
        onResult,
      });
      await clock.tickAsync(1999);
      expect(onResult.callCount).to.equal(0);
      await clock.tickAsync(1);
      await search;
      expect(onResult.firstCall.args).to.deep.equal([null]);
    } finally {
      clock.restore();
    }
  });

  it('says which forms were searched', async function () {
    const manager = new TestMongoDBInstanceManager();
    const instance = manager.getMongoDBInstanceForConnection();
    const database = instance.databases.add({
      _id: 'shop',
      collectionsStatus: 'ready',
    });
    database.collections.add({ _id: 'shop.items', type: 'collection' });
    stub(manager, 'listMongoDBInstances').returns(new Map([['lab', instance]]));
    const connection = {
      id: 'lab',
      connectionOptions: { connectionString: 'mongodb://lab' },
    };
    const { activatePluginWithConnections } = createPluginTestHelpers(
      WorkspacesPlugin.withMockServices({ instancesManager: manager }),
      { onActiveWorkspaceTabChange: () => undefined }
    );
    const find = stub().resolves([]);
    const { plugin, connectionsStore, getDataServiceForConnection } =
      activatePluginWithConnections(undefined, {
        connections: [connection],
        connectFn: () => ({ find }),
      });
    await connectionsStore.actions.connect(connection);
    const { store } = plugin;
    store.dispatch(
      openWorkspace({
        type: 'Collection',
        connectionId: 'lab',
        namespace: 'shop.items',
      })
    );
    const scope = {
      tabId: store.getState().tabs[0].id,
      connectionId: 'lab',
      connectionTitle: 'Lab',
      database: 'shop',
      dataService: getDataServiceForConnection('lab'),
    };
    render(
      React.createElement(Provider<AnyAction, WorkspacesState>, {
        store,
        context: WorkspacesStoreContext,
        children: React.createElement(GoToIdSearch, {
          id: '42',
          scope,
          onClose: () => undefined,
        }),
      })
    );
    expect(
      await screen.findByText(
        'Found in 0 of 1 collections. Searched as text and number'
      )
    ).to.be.visible;
    expect(find.callCount).to.equal(1);
  });
});
