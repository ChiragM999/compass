import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { expect } from 'chai';
import sinon from 'sinon';
import React from 'react';
import {
  createDefaultConnectionInfo,
  render,
} from '@mongodb-js/testing-library-compass';
import {
  getProductionProtection,
  lockProduction,
  prepareProductionRemoval,
  prepareProductionUnlock,
  setProductionProtection,
} from '../provider';
import {
  addUnexpectedCloseHandler,
  getDataServiceForConnection,
} from './connections-store-redux';

const LOCKED = /Writes are locked for this production connection/;
const UNLOCK_DURATION_MS = 15 * 60 * 1000;

describe('Production connection protection', function () {
  let production: ReturnType<typeof createDefaultConnectionInfo>;
  let storageKey: string;

  beforeEach(function () {
    production = createDefaultConnectionInfo();
    storageKey = `COMPASS_PRODUCTION_CONNECTION:${production.id}`;
  });

  afterEach(function () {
    sinon.restore();
    lockProduction(production.id);
    window.localStorage.removeItem(storageKey);
  });

  function setup(enableProductionProtection = true) {
    const write = sinon.stub().resolves();
    const aggregate = sinon.stub().resolves([{ _id: 1 }]);
    const aggregateCursor = sinon.spy(async function* () {
      yield await Promise.resolve({ _id: 1 });
    });
    const { connectionsStore } = render(<div />, {
      preferences: { enableProductionProtection },
      connectFn: () => ({
        insertMany: write,
        bulkWrite: write,
        dropDatabase: write,
        createIndex: write,
        updateSearchIndex: write,
        previewUpdate: write,
        async renameCollection() {
          await write();
        },
        stopStreamProcessor: write,
        aggregate,
        aggregateCursor,
      }),
    });
    return {
      actions: connectionsStore.actions,
      write,
      aggregate,
      aggregateCursor,
    };
  }

  it('blocks writes on marked connections and allows reads and explicit retries', async function () {
    const { actions, write } = setup();
    const other = createDefaultConnectionInfo();
    await actions.connect(production);
    await actions.connect(other);
    const service = getDataServiceForConnection(production.id);

    setProductionProtection(production.id, true);
    expect(window.localStorage.getItem(storageKey)).to.be.a('string');
    await assert.rejects(service.insertMany('db.items', [{ _id: 1 }]), LOCKED);
    await assert.rejects(service.bulkWrite('db.items', [], {}), LOCKED);
    await assert.rejects(service.dropDatabase('db'), LOCKED);
    await assert.rejects(service.createIndex('db.items', { x: 1 }, {}), LOCKED);
    await assert.rejects(
      service.updateSearchIndex('db.items', 'x', {}),
      LOCKED
    );
    await assert.rejects(service.previewUpdate('db.items', {}, {}), LOCKED);
    await assert.rejects(service.stopStreamProcessor('stream'), LOCKED);
    expect(await service.aggregate('db.items', [])).to.deep.equal([{ _id: 1 }]);
    expect(write.callCount).to.equal(0);

    await getDataServiceForConnection(other.id).insertMany('db.items', []);
    prepareProductionUnlock(production.id)();
    expect(getProductionProtection(other.id)).to.equal('off');
    expect(write.callCount).to.equal(1);
    await service.insertMany('db.items', [{ _id: 1 }]);
    expect(write.callCount).to.equal(2);
  });

  it('keeps guarded methods stable when a spy is installed and restored', async function () {
    const { actions, write } = setup();
    const { id } = production;
    await actions.connect(production);
    const service = getDataServiceForConnection(id);
    const original: unknown = Reflect.get(service, 'renameCollection');
    expect(Reflect.get(service, 'renameCollection')).to.equal(original);

    const rename = sinon.spy(service, 'renameCollection');
    expect(Reflect.get(service, 'renameCollection')).to.equal(rename);
    setProductionProtection(id, true);
    await assert.rejects(service.renameCollection('db.items', 'copy'), LOCKED);
    expect(write.callCount).to.equal(0);

    prepareProductionUnlock(id)();
    await service.renameCollection('db.items', 'copy');
    expect(rename.callCount).to.equal(2);
    expect(write.callCount).to.equal(1);

    rename.restore();
    expect(Reflect.get(service, 'renameCollection')).to.equal(original);
  });

  it('blocks write aggregation and checks cursors at creation and consumption', async function () {
    const { actions, aggregate, aggregateCursor } = setup();
    await actions.connect(production);
    const { id } = production;
    const service = getDataServiceForConnection(id);
    const out = [{ $out: 'copy' }];
    const merge = [{ $merge: 'copy' }];
    setProductionProtection(id, true);

    await assert.rejects(service.aggregate('db.items', out), LOCKED);
    await assert.rejects(service.aggregate('db.items', merge), LOCKED);
    const createdWhileLocked = service.aggregateCursor('db.items', out);
    prepareProductionUnlock(id)();
    await assert.rejects(createdWhileLocked.next(), LOCKED);

    const deferredWrite = service.aggregateCursor('db.items', merge);
    lockProduction(id);
    await assert.rejects(deferredWrite.next(), LOCKED);
    expect(aggregate.callCount).to.equal(0);
    expect(aggregateCursor.callCount).to.equal(0);

    const read = service.aggregateCursor('db.items', [
      { $project: { out: { $literal: { $out: 'value' } } } },
    ]);
    expect(await read.next()).to.deep.equal({ value: { _id: 1 }, done: false });
    await read.return(undefined);
  });

  it('expires an unlock at the deadline even when its timer has not run', async function () {
    const { actions, write } = setup();
    await actions.connect(production);
    const { id } = production;
    const service = getDataServiceForConnection(id);
    setProductionProtection(id, true);

    const clock = sinon.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    try {
      prepareProductionUnlock(id)();
      const deadline = Date.now() + UNLOCK_DURATION_MS;
      expect(getProductionProtection(id)).to.equal(deadline);
      await service.insertMany('db.items', []);
      clock.setSystemTime(deadline);
      await assert.rejects(service.insertMany('db.items', []), LOCKED);
      expect(write.callCount).to.equal(1);
    } finally {
      lockProduction(id);
      clock.restore();
    }
  });

  it('checks markers from other windows and revokes the local unlock on a change', async function () {
    const { actions, write } = setup();
    await actions.connect(production);
    const { id } = production;
    const service = getDataServiceForConnection(id);
    window.localStorage.setItem(storageKey, 'previous-marker');
    await assert.rejects(service.insertMany('db.items', []), LOCKED);
    prepareProductionUnlock(id)();

    window.localStorage.setItem(storageKey, 'replacement-marker');
    await assert.rejects(service.insertMany('db.items', []), LOCKED);
    prepareProductionUnlock(id)();

    window.dispatchEvent(
      new window.StorageEvent('storage', {
        key: storageKey,
        oldValue: 'previous-marker',
        newValue: 'replacement-marker',
        storageArea: window.localStorage,
      })
    );
    await assert.rejects(service.insertMany('db.items', []), LOCKED);
    expect(write.callCount).to.equal(0);
  });

  it('rejects an unlock confirmed after another window removes and re-marks Production', async function () {
    const { actions, write } = setup();
    const { id } = production;
    await actions.connect(production);
    setProductionProtection(id, true);
    const confirm = prepareProductionUnlock(id);

    window.localStorage.removeItem(storageKey);
    window.localStorage.setItem(storageKey, 'replacement-marker');

    expect(confirm).to.throw(/Production protection changed/);
    const service = getDataServiceForConnection(id);
    await assert.rejects(service.insertMany('db.items', []), LOCKED);
    expect(write.callCount).to.equal(0);
  });

  it('keeps Production protection when removal is confirmed for a replaced marker', function () {
    setup();
    const { id } = production;
    setProductionProtection(id, true);
    const confirm = prepareProductionRemoval(id);

    window.localStorage.removeItem(storageKey);
    window.localStorage.setItem(storageKey, 'replacement-marker');

    expect(confirm).to.throw(/Production protection changed/);
    expect(window.localStorage.getItem(storageKey)).to.equal(
      'replacement-marker'
    );
    expect(getProductionProtection(id)).to.equal('locked');
  });

  it('rejects both confirmations if the marker cannot be read', async function () {
    const { actions } = setup();
    const { id } = production;
    await actions.connect(production);
    setProductionProtection(id, true);
    const confirmUnlock = prepareProductionUnlock(id);
    const confirmRemoval = prepareProductionRemoval(id);
    const read = sinon
      .stub(window.Storage.prototype, 'getItem')
      .throws(new Error('Disk error'));

    expect(confirmUnlock).to.throw(/Disk error/);
    expect(confirmRemoval).to.throw(/Disk error/);

    read.restore();
    expect(getProductionProtection(id)).to.equal('locked');
  });

  it('retains the saved marker but rejects stale unlocks and writes after reconnecting', async function () {
    const { actions } = setup();
    const { id } = production;
    setProductionProtection(id, true);
    expect(() => prepareProductionUnlock(id)).to.throw(
      /Connect before unlocking/
    );

    await actions.connect(production);
    const oldService = getDataServiceForConnection(id);
    const confirm = prepareProductionUnlock(id);
    prepareProductionUnlock(id)();
    await actions.disconnect(id);
    expect(getProductionProtection(id)).to.equal('locked');
    await actions.connect(production);
    expect(confirm).to.throw(/connection changed/);
    prepareProductionUnlock(id)();
    await assert.rejects(
      oldService.insertMany('db.items', []),
      /connection is closed/
    );
  });

  it('relocks on transport close even if a tab with unsaved work stays open', async function () {
    const { actions } = setup();
    await actions.connect(production);
    const { id } = production;
    const service = getDataServiceForConnection(id);
    const removeHandler = addUnexpectedCloseHandler(() => true);
    try {
      setProductionProtection(id, true);
      prepareProductionUnlock(id)();
      const confirm = prepareProductionUnlock(id);
      assert(service instanceof EventEmitter);
      service.emit('close');

      expect(getProductionProtection(id)).to.equal('locked');
      expect(confirm).to.throw(/connection changed/);
      await assert.rejects(
        service.insertMany('db.items', []),
        /connection is closed/
      );
    } finally {
      removeHandler();
    }
  });

  it('reports persistence failure without changing the protection state', function () {
    setup();
    setProductionProtection(production.id, true);
    const confirm = prepareProductionRemoval(production.id);
    sinon
      .stub(window.Storage.prototype, 'removeItem')
      .throws(new Error('Disk error'));
    expect(confirm).to.throw(/Could not save production protection/);
    expect(getProductionProtection(production.id)).to.equal('locked');
  });

  it('leaves web connections unaffected by desktop protection markers', async function () {
    const { actions, write } = setup(false);
    window.localStorage.setItem(storageKey, '1');
    await actions.connect(production);

    expect(getProductionProtection(production.id)).to.equal('off');
    await getDataServiceForConnection(production.id).insertMany('db.items', []);
    expect(write.callCount).to.equal(1);
  });
});
