import { expect } from 'chai';
import { type Document, ObjectId, UUID } from 'bson';
import sinon from 'sinon';
import { waitFor } from '@mongodb-js/testing-library-compass';
import { openToast } from '@mongodb-js/compass-components';
import type { DataService } from '@mongodb-js/compass-connections/provider';
import type {
  StaticModel,
  Edit,
  MongoDBDataModelDescription,
  Relationship,
} from '../services/data-model-storage';
import {
  type DataModelingStore,
  setupStore,
  testConnections,
} from '../../test/setup-store';
import { noopDataModelStorageService } from '../provider';
import {
  cancelAnalysis,
  getModelFromReanalysis,
  redoAnalysis,
  retryAnalysis,
  retrySave,
  skipAnalysisCollection,
  startAnalysis,
} from './analysis-process';
import { analyzeAutomaticSample } from './automatic-sampling';
import { copyAnalysisLog } from './analysis-log';
import {
  addNewFieldToCollection,
  createNewRelationship,
  deleteCollection,
  deleteRelationship,
  openDiagram,
  updateRelationship,
  selectCurrentModelFromState,
  selectIsSaveFailed,
} from './diagram';
import type { DataModelingStoreServices } from '.';

const mockSchema = {
  bsonType: 'object',
  required: ['_id'],
  properties: {
    _id: {
      bsonType: 'objectId',
    },
  },
};
function getMockedCollection(ns: string) {
  return {
    ns,
    position: {
      x: Math.floor(Math.random() * 100),
      y: Math.floor(Math.random() * 100),
    },
    schema: mockSchema,
  };
}

function getMockedRelationship(
  sourceNs: string,
  targetNs: string
): Relationship {
  return {
    id: new UUID().toString(),
    relationship: [
      {
        ns: sourceNs,
        cardinality: 1,
        fields: ['_id'],
      },
      {
        ns: targetNs,
        cardinality: 1,
        fields: ['_id'],
      },
    ],
    isInferred: false,
  };
}

const model: StaticModel = {
  collections: [
    {
      ns: 'db.collection1',
      indexes: [],
      displayPosition: [1, 1],
      shardKey: {},
      fieldData: mockSchema,
    },
    {
      ns: 'db.collection2',
      indexes: [],
      displayPosition: [2, 2],
      shardKey: {},
      fieldData: mockSchema,
    },
    {
      ns: 'db.collection3',
      indexes: [],
      displayPosition: [3, 3],
      shardKey: {},
      fieldData: mockSchema,
    },
  ],
  relationships: [getMockedRelationship('db.collection1', 'db.collection2')],
};

const mockDiagram: MongoDBDataModelDescription = {
  id: 'diagram-id',
  name: 'diagram-name',
  connectionId: 'connection-id',
  database: 'db',
  createdAt: '2023-10-01T00:00:00.000Z',
  updatedAt: '2023-10-05T00:00:00.000Z',
  edits: [{ type: 'SetModel', model } as Edit],
};

describe('analysis-process', function () {
  context('getModelFromReanalysis', function () {
    let store: DataModelingStore;
    beforeEach(function () {
      store = setupStore();
      store.dispatch(openDiagram(mockDiagram));
    });
    context('relationships', function () {
      it('should retain deletes', async function () {
        store.dispatch(deleteRelationship(model.relationships[0].id));
        const currentModel = selectCurrentModelFromState(store.getState());
        const relationships = [
          getMockedRelationship('db.collection3', 'db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          [
            getMockedCollection('db.collection1'),
            getMockedCollection('db.collection2'),
            getMockedCollection('db.collection3'),
            getMockedCollection('db.collection4'),
          ],
          [...model.relationships, ...relationships]
        );
        expect(newModel.collections).to.have.lengthOf(4);
        expect(newModel.relationships).to.deep.equal(relationships);
      });
      it('should retain any edits', async function () {
        store.dispatch(
          updateRelationship({
            ...model.relationships[0],
            relationship: [
              model.relationships[0].relationship[0],
              {
                ...model.relationships[0].relationship[1],
                ns: 'db.collection3',
              },
            ],
          })
        );
        const currentModel = selectCurrentModelFromState(store.getState());
        const relationships = [
          getMockedRelationship('db.collection3', 'db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          [
            getMockedCollection('db.collection1'),
            getMockedCollection('db.collection2'),
            getMockedCollection('db.collection3'),
            getMockedCollection('db.collection4'),
          ],
          [...model.relationships, ...relationships]
        );
        expect(newModel.collections).to.have.lengthOf(4);
        expect(newModel.relationships).to.deep.equal([
          {
            ...model.relationships[0],
            relationship: [
              model.relationships[0].relationship[0],
              {
                ...model.relationships[0].relationship[1],
                ns: 'db.collection3',
              },
            ],
          },
          ...relationships,
        ]);
      });
      it('should not include a relation that was added in SetModel and then removed', async function () {
        store.dispatch(deleteRelationship(model.relationships[0].id));
        const currentModel = selectCurrentModelFromState(store.getState());
        const relationships = [
          // Let's add it back
          getMockedRelationship(
            model.relationships[0].relationship[0].ns!,
            model.relationships[0].relationship[1].ns!
          ),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          [
            getMockedCollection('db.collection1'),
            getMockedCollection('db.collection2'),
            getMockedCollection('db.collection3'),
          ],
          [...model.relationships, ...relationships]
        );
        expect(newModel.collections).to.have.lengthOf(3);
        expect(newModel.relationships).to.deep.equal([]);
      });
      it('should retain a relation that was added after SetModel edit', async function () {
        store.dispatch(
          createNewRelationship({
            localNamespace: 'db.collection6',
            foreignNamespace: 'db.collection7',
            localFields: ['fieldA'],
            foreignFields: ['fieldB'],
          })
        );
        const currentModel = selectCurrentModelFromState(store.getState());
        const relationships = [
          getMockedRelationship('db.collection3', 'db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          [
            getMockedCollection('db.collection1'),
            getMockedCollection('db.collection2'),
            getMockedCollection('db.collection3'),
            getMockedCollection('db.collection4'),
          ],
          [...model.relationships, ...relationships]
        );
        expect(newModel.collections).to.have.lengthOf(4);
        // Added via dispatch (createNewRelationship)
        const indexOfAddedRelation = newModel.relationships.findIndex(
          (rel) =>
            rel.relationship[0].ns === 'db.collection6' &&
            rel.relationship[1].ns === 'db.collection7'
        );

        expect(indexOfAddedRelation).to.be.greaterThan(-1);
        const otherRelationships = newModel.relationships.filter(
          (_, idx) => idx !== indexOfAddedRelation
        );

        expect(otherRelationships).to.deep.equal([
          ...model.relationships,
          ...relationships,
        ]);
      });
    });
    context('collections', function () {
      it('should retain deletes - when user does not select deleted collection', async function () {
        store.dispatch(deleteCollection(model.collections[2].ns));
        const currentModel = selectCurrentModelFromState(store.getState());
        const collections = [
          getMockedCollection('db.collection1'),
          getMockedCollection('db.collection2'),
          // db.collection3 is deleted one
          getMockedCollection('db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          collections,
          model.relationships
        );
        expect(newModel.relationships).to.deep.equal(model.relationships);

        expect(newModel.collections.map((c) => c.ns)).to.have.members(
          collections.map((c) => c.ns)
        );
      });
      it('should include collection when user reselects it after deleting', async function () {
        store.dispatch(deleteCollection(model.collections[2].ns));
        const currentModel = selectCurrentModelFromState(store.getState());
        const collections = [
          getMockedCollection('db.collection1'),
          getMockedCollection('db.collection2'),
          getMockedCollection('db.collection3'),
          getMockedCollection('db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          collections,
          model.relationships
        );
        expect(newModel.relationships).to.deep.equal(model.relationships);

        expect(newModel.collections.map((c) => c.ns)).to.have.members(
          collections.map((c) => c.ns)
        );
      });
      it('should retain any edits', async function () {
        store.dispatch(
          addNewFieldToCollection(model.collections[0].ns, 'diagram')
        );
        const currentModel = selectCurrentModelFromState(store.getState());
        const newFields = Object.keys(
          currentModel.collections.find((c) => c.ns === model.collections[0].ns)
            ?.fieldData?.properties || {}
        );

        const collections = [
          getMockedCollection('db.collection1'),
          getMockedCollection('db.collection2'),
          getMockedCollection('db.collection3'),
          getMockedCollection('db.collection4'),
        ];
        const newModel = await getModelFromReanalysis(
          currentModel,
          collections,
          model.relationships
        );
        expect(newModel.relationships).to.deep.equal(model.relationships);
        expect(newModel.collections).to.have.lengthOf(4);

        const updateCollectionFields = Object.keys(
          newModel.collections.find((c) => c.ns === model.collections[0].ns)
            ?.fieldData?.properties || {}
        );
        expect(updateCollectionFields).to.deep.equal(newFields);
      });
    });
  });
});

describe('analysis runs', function () {
  const options = {
    automaticallyInferRelations: false,
    samplingOptions: { allDocuments: false, sampleSize: 100 },
  };
  const connectionId = testConnections[0].id;
  const database = 'db';
  const document = { _id: 1, privateField: 'sample-value-to-exclude' };

  function createStore(
    sample: DataService['sample'],
    services: Partial<DataModelingStoreServices> = {},
    isConnected = () => true
  ) {
    return setupStore(services, testConnections, openToast, {
      sample,
      isConnected,
    });
  }

  function start(store: DataModelingStore, collections = ['orders']) {
    return store.dispatch(
      startAnalysis('Diagram', connectionId, database, collections, options)
    );
  }

  function deferred<T>() {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  const getLog = (store: DataModelingStore) => {
    const log = store.getState().analysisProgress.log;
    if (!log) throw new Error('No analysis log');
    return log;
  };

  it('keeps the fixed-size request for sampling options created before Automatic', async function () {
    const sample = sinon.stub().resolves([document]);
    const store = createStore(sample);
    await start(store);
    expect(sample.calledOnce).to.be.true;
    expect(sample.firstCall.args.slice(0, 2)).to.deep.equal([
      'db.orders',
      { size: 100 },
    ]);
    expect(getLog(store).outcome).to.equal('finished');
  });

  it('leaves one unreadable collection out and keeps values out of the log and Copy', async function () {
    const save = sinon.stub().resolves(true);
    const store = createStore(
      async (ns) => {
        if (ns.endsWith('.private')) {
          throw Object.assign(new Error('raw-driver-filter-to-exclude'), {
            code: 13,
          });
        }
        return await Promise.resolve([document]);
      },
      { dataModelStorage: { ...noopDataModelStorageService, save } }
    );

    await start(store, ['orders', 'private']);
    expect(
      selectCurrentModelFromState(store.getState()).collections.map(
        ({ ns }) => ns
      )
    ).to.deep.equal(['db.orders']);
    const log = getLog(store);
    expect(log.outcome).to.equal('finished');
    expect(log.problems).to.deep.equal([
      { name: 'private', reason: 'permission' },
    ]);
    expect(log.queries).to.equal(2);
    const copy = copyAnalysisLog(log);
    expect(copy).to.contain('No permission to read this collection');
    for (const value of [
      'sample-value-to-exclude',
      'raw-driver-filter-to-exclude',
    ]) {
      expect(copy).not.to.contain(value);
      expect(JSON.stringify(log)).not.to.contain(value);
    }
    expect(save.calledOnce).to.be.true;
  });

  it('leaves out a fixed sample that never answers within 60 seconds', async function () {
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const waiting = deferred<Document[]>();
    const started = deferred<AbortSignal | undefined>();
    const store = createStore(
      (ns, _sample, readOptions, executionOptions) => {
        expect(readOptions?.maxTimeMS).to.equal(60_000);
        if (ns.endsWith('.stalled')) {
          started.resolve(executionOptions?.abortSignal);
          return waiting.promise;
        }
        return Promise.resolve([document]);
      },
      { layout: () => Promise.resolve({ nodes: [], edges: [] }) }
    );
    try {
      const pending = start(store, ['orders', 'stalled']);
      const signal = await started.promise;
      await clock.tickAsync(10_000);
      expect(getLog(store).active).to.deep.include({
        name: 'stalled',
        started: 0,
        detail: 'Waiting for the server',
        waitingSince: 0,
      });
      expect(signal?.aborted).to.be.false;
      await clock.tickAsync(50_000);
      await pending;
      expect(signal?.aborted).to.be.true;
      expect(getLog(store).outcome).to.equal('finished');
      expect(getLog(store).problems).to.deep.equal([
        { name: 'stalled', reason: 'readTimeout' },
      ]);
      expect(copyAnalysisLog(getLog(store))).to.contain(
        'No answer from the server within 60 s. Left out of the diagram.'
      );
      expect(
        selectCurrentModelFromState(store.getState()).collections.map(
          ({ ns }) => ns
        )
      ).to.deep.equal(['db.orders']);
    } finally {
      waiting.resolve([]);
      clock.restore();
    }
  });

  it('gives All documents five minutes before leaving out a stalled collection', async function () {
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const waiting = deferred<Document[]>();
    const started = deferred<AbortSignal | undefined>();
    const store = setupStore({}, testConnections, openToast, {
      isConnected: () => true,
      sample: () => Promise.reject(new Error('Expected find')),
      find: (_ns, _filter, readOptions, executionOptions) => {
        expect(readOptions?.maxTimeMS).to.equal(300_000);
        started.resolve(executionOptions?.abortSignal);
        return waiting.promise;
      },
    });
    try {
      const pending = store.dispatch(
        startAnalysis('Diagram', connectionId, database, ['stalled'], {
          ...options,
          samplingOptions: { allDocuments: true, sampleSize: 100 },
        })
      );
      const signal = await started.promise;
      await clock.tickAsync(60_000);
      expect(signal?.aborted).to.be.false;
      await clock.tickAsync(240_000);
      await pending;
      expect(signal?.aborted).to.be.true;
      expect(getLog(store).outcome).to.equal('failed');
      expect(getLog(store).problems).to.deep.equal([
        { name: 'stalled', reason: 'allDocumentsTimeout' },
      ]);
      expect(copyAnalysisLog(getLog(store))).to.contain(
        'stalled: Reading took longer than 5 minutes. Left out of the diagram. Use a fixed number instead.\n'
      );
    } finally {
      waiting.resolve([]);
      clock.restore();
    }
  });

  for (const action of ['skip', 'cancel', 'timeout']) {
    it(`unblocks a waiting Automatic read on ${action}`, async function () {
      const clock = sinon.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'Date'],
      });
      const waiting = deferred<Document[]>();
      const started = deferred<AbortSignal | undefined>();
      const save = sinon.stub().resolves(true);
      const store = setupStore(
        {
          dataModelStorage: { ...noopDataModelStorageService, save },
          layout: () => Promise.resolve({ nodes: [], edges: [] }),
        },
        testConnections,
        openToast,
        {
          isConnected: () => true,
          sample: () => Promise.reject(new Error('Expected cursor')),
          estimatedCount: () => Promise.resolve(100_000),
          sampleCursor: async function* (
            ns,
            _sample,
            readOptions,
            executionOptions
          ) {
            expect(readOptions?.maxTimeMS).to.equal(60_000);
            if (ns.endsWith('.stalled')) {
              started.resolve(executionOptions?.abortSignal);
              yield* await waiting.promise;
            } else {
              yield await Promise.resolve(document);
            }
          },
        }
      );
      try {
        const pending = store.dispatch(
          startAnalysis(
            'Diagram',
            connectionId,
            database,
            ['orders', 'stalled'],
            {
              ...options,
              samplingOptions: { ...options.samplingOptions, automatic: true },
            }
          )
        );
        await clock.tickAsync(200);
        const signal = await started.promise;
        if (action === 'skip')
          store.dispatch(skipAnalysisCollection('stalled'));
        if (action === 'cancel') store.dispatch(cancelAnalysis());
        await clock.tickAsync(action === 'timeout' ? 60_000 : 1_000);
        await pending;
        expect(signal?.aborted).to.be.true;
        if (action === 'cancel') {
          expect(getLog(store).outcome).to.equal('canceled');
          expect(save.called).to.be.false;
        } else {
          expect(getLog(store).outcome).to.equal('finished');
          expect(save.calledOnce).to.be.true;
          if (action === 'skip') expect(getLog(store).skipped).to.equal(1);
          else
            expect(getLog(store).problems).to.deep.equal([
              { name: 'stalled', reason: 'readTimeout' },
            ]);
          expect(
            selectCurrentModelFromState(store.getState()).collections.map(
              ({ ns }) => ns
            )
          ).to.deep.equal(['db.orders']);
        }
      } finally {
        waiting.resolve([]);
        clock.restore();
      }
    });
  }

  it('logs one link count per source collection without dropping inferred links', async function () {
    const id = new ObjectId();
    const store = setupStore(
      { layout: () => Promise.resolve({ nodes: [], edges: [] }) },
      testConnections,
      openToast,
      {
        isConnected: () => true,
        sample: (ns) =>
          Promise.resolve(
            ns === 'db.users'
              ? [{ _id: id }]
              : ns === 'db.orders'
                ? [{ _id: new ObjectId(), buyerId: id, ownerId: id }]
                : [{ _id: new ObjectId(), customerId: id }]
          ),
        indexes: (ns) =>
          Promise.resolve(
            ns === 'db.users'
              ? [
                  {
                    ns,
                    name: '_id_',
                    key: { _id: 1 },
                    version: 2,
                    fields: [{ field: '_id', value: 1 }],
                    type: 'regular',
                    cardinality: 'single',
                    properties: [],
                    extra: {},
                    size: 0,
                    relativeSize: 0,
                    buildProgress: {},
                  },
                ]
              : []
          ),
        find: () => Promise.resolve([{ _id: id }]),
      }
    );

    await store.dispatch(
      startAnalysis(
        'Diagram',
        connectionId,
        database,
        ['orders', 'users', 'invoices'],
        {
          ...options,
          automaticallyInferRelations: true,
        }
      )
    );
    const log = getLog(store);
    const linkLines = log.lines
      .map(({ text }) => text)
      .filter((line) => /: \d+ links?$/.test(line));
    expect(linkLines).to.have.members(['orders: 2 links', 'invoices: 1 link']);
    expect(log.lines.some(({ text }) => text.includes('links to'))).to.be.false;
    expect(
      selectCurrentModelFromState(store.getState()).relationships
    ).to.have.lengthOf(3);
  });

  it('finishes with partial links when an index lookup exceeds the deadline', async function () {
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const waiting = deferred<Awaited<ReturnType<DataService['indexes']>>>();
    const started = deferred<AbortSignal | undefined>();
    const id = new ObjectId();
    const store = setupStore(
      { layout: () => Promise.resolve({ nodes: [], edges: [] }) },
      testConnections,
      openToast,
      {
        isConnected: () => true,
        sample: (ns) =>
          Promise.resolve(
            ns.endsWith('.users')
              ? [{ _id: id }]
              : [{ _id: new ObjectId(), userId: id }]
          ),
        indexes: (ns, lookupOptions, executionOptions) => {
          expect(lookupOptions?.maxTimeMS).to.equal(60_000);
          if (!ns.endsWith('.users')) return Promise.resolve([]);
          started.resolve(executionOptions?.abortSignal);
          return waiting.promise;
        },
      }
    );
    try {
      const pending = store.dispatch(
        startAnalysis('Diagram', connectionId, database, ['orders', 'users'], {
          ...options,
          automaticallyInferRelations: true,
        })
      );
      await clock.tickAsync(1_000);
      const signal = await started.promise;
      expect(signal?.aborted).to.be.false;
      await clock.tickAsync(60_000);
      await pending;
      expect(signal?.aborted).to.be.true;
      expect(getLog(store).outcome).to.equal('finished');
      expect(getLog(store).problems).to.deep.include({
        name: 'users',
        reason: 'linkDeadline',
      });
      expect(
        selectCurrentModelFromState(store.getState()).collections
      ).to.have.lengthOf(2);
    } finally {
      waiting.resolve([]);
      clock.restore();
    }
  });

  it('ignores a still-pending collection from a failed run after retry', async function () {
    let connected = true;
    const old = deferred<Document[]>();
    const failing = deferred<Document[]>();
    const retry = deferred<Document[]>();
    let attempt = 0;
    const sample: DataService['sample'] = (ns) => {
      if (attempt) return retry.promise;
      return ns.endsWith('.old') ? old.promise : failing.promise;
    };
    const save = sinon.stub().resolves(true);
    const store = createStore(
      sample,
      { dataModelStorage: { ...noopDataModelStorageService, save } },
      () => connected
    );
    const run = start(store, ['orders', 'old']);

    connected = false;
    failing.resolve([document]);
    await run;
    const failed = getLog(store);
    expect(failed.outcome).to.equal('failed');
    expect(failed.failure).to.equal('Connection lost.');

    connected = true;
    attempt++;
    const nextRun = store.dispatch(retryAnalysis());
    const retryId = getLog(store).id;
    expect(retryId).not.to.equal(failed.id);
    old.resolve([{ _id: 2, oldOnly: true }]);
    await old.promise;
    expect(getLog(store).id).to.equal(retryId);
    expect(save.called).to.be.false;
    retry.resolve([document]);
    await nextRun;
    expect(getLog(store).outcome).to.equal('finished');
    expect(save.calledOnce).to.be.true;
    expect(JSON.stringify(store.getState().diagram)).not.to.contain('oldOnly');
  });

  it('does not publish or save a layout that finishes after cancellation', async function () {
    const gate = deferred<void>();
    const started = deferred<void>();
    const layout: NonNullable<
      DataModelingStoreServices['layout']
    > = async () => {
      started.resolve(undefined);
      await gate.promise;
      return { nodes: [], edges: [] };
    };
    const save = sinon.stub().resolves(true);
    const store = createStore(() => Promise.resolve([document]), {
      layout,
      dataModelStorage: { ...noopDataModelStorageService, save },
    });
    const run = start(store);
    await started.promise;
    store.dispatch(cancelAnalysis());
    gate.resolve(undefined);
    await run;
    expect(getLog(store).outcome).to.equal('canceled');
    expect(store.getState().diagram).to.be.null;
    expect(save.called).to.be.false;
  });

  it('retries a failed save with the open diagram and without sampling again', async function () {
    const save = sinon.stub();
    save.onFirstCall().resolves(false);
    save.onSecondCall().rejects(new Error('secret save error'));
    save.onThirdCall().resolves(true);
    const sample = sinon.stub().resolves([document]);
    const store = createStore(sample, {
      dataModelStorage: { ...noopDataModelStorageService, save },
    });
    await start(store);
    const diagram = store.getState().diagram;
    expect(diagram).to.exist;
    expect(getLog(store).save).to.equal('failed');
    await store.dispatch(retrySave());
    expect(getLog(store).save).to.equal('failed');
    expect(copyAnalysisLog(getLog(store))).not.to.contain('secret save error');
    await store.dispatch(retrySave());
    expect(getLog(store).save).to.equal('saved');
    expect(store.getState().diagram).to.equal(diagram);
    expect(sample.calledOnce).to.be.true;
    expect(save.callCount).to.equal(3);
  });

  it('asks before the tab goes away while an analysis runs or a save failed', async function () {
    const onTabClose = sinon.stub().returns(() => undefined);
    const onTabReplace = sinon.stub().returns(() => undefined);
    const save = sinon.stub().resolves(false);
    const sampling = deferred<Document[]>();
    const store = createStore(() => sampling.promise, {
      dataModelStorage: { ...noopDataModelStorageService, save },
      workspaces: { onTabClose, onTabReplace },
    });
    const canClose = () => {
      const answers = [onTabClose, onTabReplace].map((register): unknown =>
        register.firstCall.args[0]()
      );
      expect(answers[0]).to.equal(answers[1]);
      return answers[0];
    };
    expect(canClose()).to.be.true;
    const run = start(store);
    expect(canClose()).to.be.false;
    sampling.resolve([document]);
    await run;
    expect(getLog(store).outcome).to.equal('finished');
    expect(canClose()).to.be.false;
    save.resolves(true);
    await store.dispatch(retrySave());
    expect(canClose()).to.be.true;

    const canceled = start(store);
    expect(canClose()).to.be.false;
    store.dispatch(cancelAnalysis());
    await canceled;
    expect(canClose()).to.be.true;
  });

  it('lets later saves clear and set the failed save of an analysis', async function () {
    const save = sinon.stub().resolves(false);
    const store = createStore(() => Promise.resolve([document]), {
      dataModelStorage: { ...noopDataModelStorageService, save },
    });
    await start(store);
    expect(selectIsSaveFailed(store.getState())).to.be.true;

    save.resolves(true);
    store.dispatch(addNewFieldToCollection('db.orders', 'diagram'));
    await waitFor(() => expect(getLog(store).save).to.equal('saved'));
    expect(selectIsSaveFailed(store.getState())).to.be.false;

    save.rejects(new Error('disk full'));
    store.dispatch(addNewFieldToCollection('db.orders', 'diagram'));
    await waitFor(() => expect(getLog(store).save).to.equal('failed'));
    expect(selectIsSaveFailed(store.getState())).to.be.true;
    expect(getLog(store).lines.at(-1)?.text).to.equal(
      'Diagram open. Save failed.'
    );
  });

  it('retries a failed Add Collections run on the same diagram', async function () {
    const sample = sinon.stub();
    sample.onFirstCall().resolves([document]);
    sample.onSecondCall().rejects(new Error('read failed'));
    sample.onThirdCall().resolves([document]);
    const store = createStore(sample);
    await start(store);
    const id = store.getState().diagram?.id;
    await store.dispatch(
      redoAnalysis(
        'Diagram',
        connectionId,
        database,
        ['orders', 'customers'],
        options
      )
    );
    expect(getLog(store).outcome).to.equal('failed');
    expect(store.getState().step).to.equal('EDITING');
    await store.dispatch(retryAnalysis());
    expect(getLog(store).outcome).to.equal('finished');
    expect(store.getState().diagram?.id).to.equal(id);
    expect(
      selectCurrentModelFromState(store.getState()).collections.map(
        ({ ns }) => ns
      )
    ).to.deep.equal(['db.orders', 'db.customers']);
  });

  it('skips one active collection and leaves a run in another tab alone', async function () {
    const slow = deferred<Document[]>();
    const other = deferred<Document[]>();
    const first = createStore((ns) =>
      ns.endsWith('.slow') ? slow.promise : Promise.resolve([document])
    );
    const second = createStore(() => other.promise);
    const firstRun = start(first, ['orders', 'slow']);
    const secondRun = start(second, ['inventory']);
    expect(getLog(first).id).not.to.equal(getLog(second).id);
    await waitFor(() =>
      expect(getLog(first).active.map(({ name }) => name)).to.include('slow')
    );
    first.dispatch(skipAnalysisCollection('slow'));
    slow.resolve([{ _id: 9 }]);
    await firstRun;
    expect(getLog(first).skipped).to.equal(1);
    expect(
      selectCurrentModelFromState(first.getState()).collections.map(
        ({ ns }) => ns
      )
    ).to.deep.equal(['db.orders']);
    expect(getLog(second).outcome).to.equal('running');
    other.resolve([document]);
    await secondRun;
    expect(
      selectCurrentModelFromState(second.getState()).collections.map(
        ({ ns }) => ns
      )
    ).to.deep.equal(['db.inventory']);
  });
});

describe('Automatic sampling', function () {
  function readDocuments(
    documents: Document[],
    { maximum = 500, estimatedCount = 100_000, inferRelationships = false } = {}
  ) {
    const finished = sinon.spy();
    const batches: number[] = [];
    const cursor: DataService['sampleCursor'] = async function* () {
      try {
        for (const document of documents) yield await Promise.resolve(document);
      } finally {
        finished();
      }
    };
    const sampleCursor = sinon.spy(cursor);
    const controller = new AbortController();
    const result = analyzeAutomaticSample({
      dataService: {
        sampleCursor,
        estimatedCount: () => Promise.resolve(estimatedCount),
      },
      namespace: 'db.orders',
      maximum,
      inferRelationships,
      signal: controller.signal,
      maxTimeMS: 60_000,
      onWaiting: () => undefined,
      onBatch: (count) => batches.push(count),
      onReadComplete: () => undefined,
    });
    return {
      result,
      batches,
      sampleCursor,
      finished,
      signal: controller.signal,
    };
  }

  it('reads at least 300 documents and stops after 200 without a new field or type', async function () {
    const documents = Array.from({ length: 500 }, (_, index) => ({
      _id: index,
      ids: { [index.toString(16).padStart(24, '0')]: true },
    }));
    const { result, batches, sampleCursor, finished, signal } =
      readDocuments(documents);
    const { sampling, schema } = await result;
    expect(sampling).to.deep.equal({
      documentsRead: 300,
      stopReason: 'quiet',
      hint: undefined,
    });
    expect(batches).to.deep.equal([100, 200, 300]);
    expect(
      sampleCursor.calledOnceWithExactly(
        'db.orders',
        { size: 500 },
        { batchSize: 100, promoteValues: false, maxTimeMS: 60_000 },
        { abortSignal: signal, fallbackReadPreference: 'secondaryPreferred' }
      )
    ).to.be.true;
    expect(finished.calledOnce).to.be.true;
    expect(Object.keys(schema.properties?.ids.properties ?? {})).to.deep.equal([
      '<ObjectId>',
    ]);
  });

  it('restarts the stop counter when an existing field changes type', async function () {
    const documents = Array.from({ length: 700 }, (_, index) => ({
      _id: index,
      mixed: index < 250 ? 'open' : true,
    }));
    const { result, batches } = readDocuments(documents, { maximum: 700 });
    const { sampling } = await result;
    expect(sampling.documentsRead).to.equal(500);
    expect(sampling.stopReason).to.equal('quiet');
    expect(batches).to.deep.equal([100, 200, 300, 400, 500]);
  });

  it('reports a hint when fields are still appearing at the maximum', async function () {
    const documents = Array.from({ length: 800 }, (_, index) => ({
      _id: index,
      [`field_${Math.floor(index / 100)}`]: true,
    }));
    const { result } = readDocuments(documents, { maximum: 500 });
    const { sampling } = await result;
    expect(sampling.documentsRead).to.equal(500);
    expect(sampling.stopReason).to.equal('maximum');
    expect(sampling.hint).to.contain('Raise the maximum');
  });

  it('limits the sample to 4.5 percent of the estimate when it is above the minimum', async function () {
    const documents = Array.from({ length: 800 }, (_, index) => ({
      _id: index,
      [`field_${Math.floor(index / 100)}`]: true,
    }));
    const { result, sampleCursor } = readDocuments(documents, {
      estimatedCount: 10_000,
    });
    const { sampling } = await result;
    expect(sampleCursor.firstCall.args[1]).to.deep.equal({ size: 450 });
    expect(sampling.documentsRead).to.equal(450);
    expect(sampling.stopReason).to.equal('maximum');
    expect(sampling.hint).not.to.contain('Raise the maximum');
  });

  it('reads a small collection to the end', async function () {
    const documents = Array.from({ length: 150 }, (_, index) => ({
      _id: index,
    }));
    const { result, batches, sampleCursor, finished } = readDocuments(
      documents,
      { estimatedCount: 150 }
    );
    const { sampling } = await result;
    expect(sampling).to.deep.equal({
      documentsRead: 150,
      stopReason: 'whole',
      hint: undefined,
    });
    expect(batches).to.deep.equal([100, 150]);
    expect(sampleCursor.firstCall.args[1]).to.deep.equal({ size: 300 });
    expect(finished.calledOnce).to.be.true;
  });

  it('retains at most 100 relationship values per field across batches', async function () {
    const documents = Array.from({ length: 400 }, (_, index) => ({
      _id: index,
      user: index < 100 ? 'first' : `user_${index}`,
      text: 'x'.repeat(1001),
    }));
    const { result } = readDocuments(documents, { inferRelationships: true });
    const { sampleValues } = await result;
    const users = sampleValues.find(({ path }) => path[0] === 'user');
    expect(users?.values).to.have.lengthOf(100);
    expect(users?.values).to.include('first').and.to.include('user_100');
    expect(sampleValues.some(({ path }) => path[0] === 'text')).to.be.false;
  });
});
