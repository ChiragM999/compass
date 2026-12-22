import util from 'node:util';
import React from 'react';
import type { EventEmitter } from 'node:events';
import { once } from 'node:events';
import AppRegistry, {
  createActivateHelpers,
} from '@mongodb-js/compass-app-registry';
import HadronDocument, {
  DocumentEvents,
  Element,
  type DocumentEventsType,
  getEditorByType,
} from '@mongodb-js/hadron-document';
import { MongoDBInstance } from '@mongodb-js/mongodb-instance-model';
import { connect } from '@mongodb-js/mongodb-data-service/connect';
import type { DataService } from '@mongodb-js/mongodb-data-service';
import sinon from 'sinon';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { Int32, Long, Double, Decimal128, ObjectId, Binary } from 'bson';
import { mochaTestServer } from '@mongodb-js/compass-test-server';
import {
  createElectronRecentQueryStorage,
  createElectronFavoriteQueryStorage,
} from '@mongodb-js/my-queries-storage';
import { satisfies } from 'semver';
import type { Document, WithId } from 'mongodb';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';

import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import type { FieldStoreService } from '@mongodb-js/compass-field-store';
import {
  type ConnectionInfoRef,
  ConnectionScopedAppRegistryImpl,
} from '@mongodb-js/compass-connections/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import {
  createDefaultConnectionInfo,
  fireEvent,
  screen,
  within,
} from '@mongodb-js/testing-library-compass';
import { renderWithQueryBar } from '../../test/render-with-query-bar';
import { editCell, useTableViewport } from '../../test/document-table-helper';
import DocumentList from '../components/document-list';
import type { TableHeaderType } from './grid-store';
import {
  findAndModifyWithFLEFallback,
  fetchDocuments,
  activateDocumentsPlugin as _activate,
  MAX_DOCS_PER_PAGE_STORAGE_KEY,
  DOCUMENT_VIEW_STORAGE_KEY,
  parseInsertDocument,
  parseInsertDocumentArray,
} from './crud-store';
import type {
  CrudStore,
  CrudStoreOptions,
  DocumentsPluginServices,
  InsertDocumentView,
} from './crud-store';

const TEST_CONNECTION_INFO = createDefaultConnectionInfo();

// Create mock storage access objects for testing
const mockFavoriteQueryStorage = createElectronFavoriteQueryStorage({
  basepath: '/tmp/test',
});
const mockRecentQueryStorage = createElectronRecentQueryStorage({
  basepath: '/tmp/test',
});

const compassFavoriteQueryStorageAccess = {
  getStorage: () => mockFavoriteQueryStorage,
};

const compassRecentQueryStorageAccess = {
  getStorage: () => mockRecentQueryStorage,
};

chai.use(chaiAsPromised);

const delay = util.promisify(setTimeout);

type CrudState = CrudStore['state'];

function waitForStates(
  store: CrudStore,
  cbs: ((state: CrudState, index: number) => void)[],
  timeout = 2000
) {
  let numMatches = 0;
  const states: CrudState[] = [];
  const errors: Error[] = [];
  let unsubscribe: () => void;

  const waiter = new Promise((resolve, reject) => {
    unsubscribe = store.listen((state: CrudState) => {
      states.push(state);
      try {
        // eslint-disable-next-line callback-return
        cbs[numMatches](state, numMatches);
        ++numMatches;
        if (numMatches === cbs.length) {
          // Succeed once all the state transitions have been reached.
          resolve(true);
        }
      } catch (err) {
        if (err instanceof chai.AssertionError) {
          // If an assertion failed, assume this was an intermediate state
          // transition that we're not interested in. But do keep the error in
          // case we reach the timeout.
          errors.push(err);
        } else {
          // For all other errors, assume programmer error.
          reject(err);
        }
      }
    });
  });

  return Promise.race([waiter, delay(timeout)])
    .then((success) => {
      // If waiter resolved first then success will be true. delay doesn't
      // resolve to anything.
      if (success) {
        return success;
      }

      let message = 'Timeout reached before all state transitions';
      if (errors.length) {
        const lastError = errors[errors.length - 1];
        message += '\n\nLast Error:\n';
        message += `\n${lastError.stack}`;
      }
      const error: any = new Error(message);

      // keep these things to aid debugging
      error.states = states;
      error.errors = errors;
      error.numMatches = numMatches;

      throw error;
    })
    .finally(() => {
      unsubscribe();
    });
}

function waitForState(
  store: CrudStore,
  cb: (state: CrudState) => void,
  timeout?: number
) {
  return waitForStates(store, [cb], timeout);
}

function onceDocumentEvent(
  doc: HadronDocument,
  event: DocumentEventsType
): Promise<unknown[]> {
  // The once function was not meant for strongly typed events, so we need to
  // do some additional type casting.
  return once(doc as unknown as EventEmitter, event);
}

const mockFieldStoreService = {
  updateFieldsFromDocuments() {},
  updateFieldsFromSchema() {},
  getSchemaFieldsForNamespace() {
    return undefined;
  },
} as unknown as FieldStoreService;

const mockQueryBar = {
  getLastAppliedQuery: sinon.stub(),
  getCurrentQuery: sinon.stub(),
  changeQuery: sinon.stub(),
};

const defaultMetadata = {
  namespace: 'test.foo',
  isReadonly: false,
  isTimeSeries: false,
  isClustered: false,
  isFLE: false,
  isSearchIndexesSupported: false,
  sourceName: 'test.bar',
};
const mockCollection = {
  _id: defaultMetadata.namespace,
  status: 'ready',
  avg_document_size: 1,
  document_count: 10,
  free_storage_size: 10,
  storage_size: 20,
  fetchMetadata() {
    return Promise.resolve(defaultMetadata);
  },
  toJSON() {
    return this;
  },
  on: sinon.spy(),
  removeListener: sinon.spy(),
};

describe('store', function () {
  const cluster = mochaTestServer({
    topology: 'replset',
    secondaries: 0,
  });
  let dataService: DataService;
  let deactivate: (() => void) | null = null;
  let instance: MongoDBInstance;
  let preferences: PreferencesAccess;

  const localAppRegistry = new AppRegistry();
  const globalAppRegistry = new AppRegistry();
  const connectionInfoRef = {
    current: TEST_CONNECTION_INFO,
  } as ConnectionInfoRef;
  const connectionScopedAppRegistry = new ConnectionScopedAppRegistryImpl(
    globalAppRegistry.emit.bind(globalAppRegistry),
    connectionInfoRef
  );

  function activatePlugin(
    options: Partial<CrudStoreOptions> = {},
    services: Partial<DocumentsPluginServices> = {}
  ) {
    return _activate(
      {
        isSearchIndexesSupported: true,
        isReadonly: false,
        isTimeSeries: false,
        namespace: 'compass-crud.test',
        noRefreshOnConfigure: true, // so it won't start loading before we can check the initial state
        ...options,
      },
      {
        dataService,
        localAppRegistry,
        globalAppRegistry,
        instance,
        preferences,
        logger: createNoopLogger(),
        track: createNoopTrack(),
        favoriteQueryStorageAccess: compassFavoriteQueryStorageAccess,
        recentQueryStorageAccess: compassRecentQueryStorageAccess,
        fieldStoreService: mockFieldStoreService,
        connectionInfoRef,
        connectionScopedAppRegistry,
        queryBar: mockQueryBar,
        collection: mockCollection as any,
        ...services,
      },
      createActivateHelpers()
    );
  }

  before(async function () {
    preferences = await createSandboxFromDefaultPreferences();
    dataService = await connect({
      connectionOptions: {
        connectionString: cluster().connectionString,
      },
    });

    // Add some validation so that we can test what happens when insert/update
    // fails below.

    try {
      await dataService.dropCollection('compass-crud.test');
    } catch {
      // noop
    }

    await dataService.createCollection('compass-crud.test', {
      validator: {
        $jsonSchema: {
          bsonType: 'object',
          properties: {
            status: {
              enum: ['Unknown', 'Incomplete'],
              description: 'can only be one of the enum values',
            },
          },
        },
      },
    });
  });

  after(async function () {
    await dataService?.disconnect();
  });

  beforeEach(function () {
    const topologyDescription = {
      type: 'Unknown',
      servers: [{ type: 'Unknown' }],
    };

    instance = new MongoDBInstance({
      _id: '123',
      topologyDescription,
      build: {
        version: '6.0.0',
      },
      dataLake: {
        isDataLake: false,
      },
      preferences,
    } as any);

    sinon.restore();

    mockQueryBar.getLastAppliedQuery.returns({});
  });

  afterEach(function () {
    deactivate?.();
    deactivate = null;
    sinon.restore();
  });

  describe('#getInitialState', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    it('sets the initial state', function () {
      expect(store.state.resultId).to.be.a('number');
      delete (store.state as any).resultId; // always different

      expect(store.state).to.deep.equal({
        abortController: null,
        displayedQuery: null,
        incompleteResult: false,
        bulkDelete: {
          affected: 0,
          previews: [],
          status: 'closed',
        },
        debouncingLoad: false,
        lastCountRunMaxTimeMS: 5000,
        loadingCount: false,
        loadingMore: 0,
        collection: 'test',
        count: null,
        docs: [],
        docsPerPage: 25,
        end: 0,
        error: null,
        insert: {
          doc: null,
          isCommentNeeded: true,
          isOpen: false,
          editorText: null,
          insertView: 'shell',
          csfleState: { state: 'none' },
          mode: 'modifying',
        },
        bulkUpdate: {
          isOpen: false,
          preview: {
            changes: [],
          },
          serverError: undefined,
          syntaxError: undefined,
          updateText: '{\n  $set: {\n\n  },\n}',
          isValidating: false,
        },
        instanceDescription: 'Topology type: Unknown is not writable',
        isDataLake: false,
        isReadonly: false,
        isSearchIndexesSupported: true,
        isTimeSeries: false,
        isUpdatePreviewSupported: true,
        isWritable: false,
        ns: 'compass-crud.test',
        page: 0,
        shardKeys: null,
        start: 0,
        status: 'initial',
        table: {
          doc: null,
          editParams: null,
          path: [],
          types: [],
        },
        isCollectionScan: false,
        version: '6.0.0',
        view: 'List',
        collectionStats: {
          status: 'ready',
          avg_document_size: 1,
          document_count: 10,
          free_storage_size: 10,
          storage_size: 20,
        },
      });
    });
  });

  describe('#copyToClipboard', function () {
    let store: CrudStore;
    let mockCopyToClipboard: any;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();

      mockCopyToClipboard = sinon.fake.resolves(null);

      try {
        sinon.replace(global as any, 'navigator', {
          clipboard: {
            writeText: mockCopyToClipboard,
          },
        });
      } catch {
        // Electron has the global navigator as a getter.
        sinon.replaceGetter(global as any, 'navigator', () => ({
          clipboard: {
            writeText: mockCopyToClipboard,
          },
        }));
      }
    });

    it('copies the document to the clipboard in ejson format', function () {
      expect(mockCopyToClipboard.called).to.equal(false);

      const doc = { _id: 'testing', name: 'heart 5' };
      const hadronDoc = new HadronDocument(doc);

      store.copyToClipboard(hadronDoc, 'ejson');
      expect(mockCopyToClipboard).to.have.been.calledOnceWithExactly(
        '{\n  "_id": "testing",\n  "name": "heart 5"\n}'
      );
    });

    it('copies the document to the clipboard in shell syntax', function () {
      expect(mockCopyToClipboard.called).to.equal(false);

      const doc = { _id: 'testing', count: 2 };
      const hadronDoc = new HadronDocument(doc);

      store.copyToClipboard(hadronDoc, 'shell-syntax');
      expect(mockCopyToClipboard).to.have.been.calledOnceWithExactly(
        "{\n  _id: 'testing',\n  count: NumberInt('2')\n}"
      );
    });
  });

  describe('#toggleInsertDocumentView', function () {
    let store: CrudStore;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();

      await store.openInsertDocumentDialog({ foo: 1 });
    });

    it('switches between JSON and Document view', async function () {
      let listener;

      listener = waitForState(store, (state) => {
        expect(state).to.have.nested.property('insert.insertView', 'list');
      });

      void store.toggleInsertDocumentView('list');

      await listener;

      listener = waitForState(store, (state) => {
        expect(state).to.have.nested.property('insert.insertView', 'json');
      });

      void store.toggleInsertDocumentView('json');

      await listener;
    });

    it('reports an insert dialog opened by a command as tab interaction', async function () {
      const interacted = sinon.spy();
      store.localAppRegistry.on('collection-tab-interacted', interacted);

      await store.openInsertDocumentDialog({ foo: 1 });
      store.localAppRegistry.removeListener(
        'collection-tab-interacted',
        interacted
      );

      expect(interacted).to.have.been.calledOnce;
      expect(store.state.insert.isOpen).to.equal(true);
    });

    it('converts the editor text between JSON and shell syntax', async function () {
      let listener = waitForState(store, (state) => {
        expect(state).to.have.nested.property('insert.insertView', 'json');
        expect(state.insert.editorText).to.include('"foo"');
      });
      void store.toggleInsertDocumentView('json');
      await listener;

      listener = waitForState(store, (state) => {
        expect(state).to.have.nested.property('insert.insertView', 'shell');
        // Shell syntax uses unquoted keys.
        expect(state.insert.editorText).to.match(/foo:/);
        expect(state.insert.editorText).to.not.include('"foo"');
      });
      void store.toggleInsertDocumentView('shell');
      await listener;

      listener = waitForState(store, (state) => {
        expect(state).to.have.nested.property('insert.insertView', 'json');
        expect(JSON.parse(state.insert.editorText ?? '{}')).to.deep.equal({
          foo: { $numberInt: '1' },
        });
      });
      void store.toggleInsertDocumentView('json');
      await listener;
    });

    it('preserves complex types and out-of-safe-range int64s when switching views', async function () {
      const complexDoc = {
        _id: new ObjectId('64eff8f8f8f8f8f8f8f8f8f8'),
        maxInt64: Long.fromString('9223372036854775807'),
        minInt64: Long.fromString('-9223372036854775808'),
        justOverSafe: Long.fromString('9007199254740993'),
        justUnderSafe: Long.fromString('-9007199254740993'),
        decimal: new Decimal128('1234567890.0987654321'),
        bigDouble: new Double(1.234e300),
        createdAt: new Date('2020-04-05T06:07:08.910Z'),
        binary: new Binary(Buffer.from('pineapple', 'utf8'), 0x80),
        nested: {
          count: new Int32(42),
          tags: ['a', 'b', 'c'],
          longs: [
            Long.fromString('9223372036854775806'),
            Long.fromString('42'),
          ],
        },
      };

      await store.openInsertDocumentDialog(complexDoc);

      const currentObject = async (view: InsertDocumentView) => {
        const { doc, editorText } = store.state.insert;
        return view === 'list'
          ? doc?.generateObject()
          : (
              await parseInsertDocument(view, editorText ?? '')
            ).generateObject();
      };

      const switchTo = async (view: InsertDocumentView) => {
        const listener = waitForState(store, (state) => {
          expect(state).to.have.nested.property('insert.insertView', view);
        });
        void store.toggleInsertDocumentView(view);
        await listener;
        expect(await currentObject(view)).to.deep.equal(complexDoc);
      };

      expect(store.state.insert.insertView).to.equal('shell');
      expect(await currentObject('shell')).to.deep.equal(complexDoc);

      await switchTo('json');
      await switchTo('list');
      await switchTo('shell');
      await switchTo('list');
      await switchTo('json');
      await switchTo('shell');
    });

    it('keeps the dialog closed when it is closed while switching views', async function () {
      const switching = store.toggleInsertDocumentView('json');
      store.closeInsertDocumentDialog();
      await switching;

      expect(store.state.insert.isOpen).to.equal(false);
    });

    it('keeps the newer text when it is edited while switching views', async function () {
      const switching = store.toggleInsertDocumentView('json');
      store.updateInsertDocText('{ bar: 2 }');
      await switching;

      expect(store.state.insert.editorText).to.equal('{ bar: 2 }');
      expect(store.state.insert.insertView).to.equal('shell');
    });

    it('keeps the latest view when an earlier switch finishes after it was requested', async function () {
      const conversions: {
        to: InsertDocumentView;
        resolve: () => void;
      }[] = [];
      const convert = store.convertInsertDocument.bind(store);
      sinon
        .stub(store, 'convertInsertDocument')
        .callsFake(async (from, to, doc, editorText) => {
          await new Promise<void>((resolve) =>
            conversions.push({ to, resolve })
          );
          return convert(from, to, doc, editorText);
        });

      const toJSON = store.toggleInsertDocumentView('json');
      const toList = store.toggleInsertDocumentView('list');
      expect(conversions.map(({ to }) => to)).to.deep.equal(['json', 'list']);

      conversions[0].resolve();
      await toJSON;
      expect(store.state.insert.insertView).to.equal('shell');

      conversions[1].resolve();
      await toList;
      expect(store.state.insert.insertView).to.equal('list');
      expect(store.state.insert.doc?.generateObject()).to.deep.equal({
        foo: new Int32(1),
      });
    });
  });

  describe('#parseInsertDocument', function () {
    it('parses a shell document literal', async function () {
      expect(
        (await parseInsertDocument('shell', '{ foo: 1 }')).generateObject()
      ).to.deep.equal({ foo: new Int32(1) });
    });

    for (const text of [
      'new Date()',
      '/foo/',
      'new ObjectId("64eff8f8f8f8f8f8f8f8f8f8")',
    ]) {
      it(`rejects the object-valued shell expression ${text}`, async function () {
        await expect(parseInsertDocument('shell', text)).to.be.rejectedWith(
          'The provided definition is not a valid document.'
        );
      });
    }

    it('rejects object-valued shell expressions in the array case', async function () {
      await expect(
        parseInsertDocumentArray('shell', '[{ foo: 1 }, new Date()]')
      ).to.be.rejectedWith('The provided definition is not a valid document.');
    });
  });

  describe('#removeDocument', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    afterEach(function () {
      return dataService.deleteMany('compass-crud.test', {});
    });

    context('when there is no error', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(async function () {
        await dataService.insertOne('compass-crud.test', doc);
        store.state.docs = [hadronDoc];
        store.state.count = 1;
        store.state.end = 1;
      });

      it('deletes the document from the collection', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.docs!.length).to.equal(0);
          expect(state.count).to.equal(0);
          expect(state.end).to.equal(0);
        });

        void store.removeDocument(hadronDoc);

        await listener;
      });
    });

    context('when the _id is null', function () {
      const doc = { _id: null, name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(async function () {
        await dataService.insertOne('compass-crud.test', doc);
        store.state.docs = [hadronDoc];
        store.state.count = 1;
        store.state.end = 1;
      });

      it('deletes the document from the collection', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.docs!.length).to.equal(0);
          expect(state.count).to.equal(0);
          expect(state.end).to.equal(0);
        });

        void store.removeDocument(hadronDoc);

        await listener;
      });
    });

    context('when the count is null', function () {
      const doc = { _id: null, name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(async function () {
        await dataService.insertOne('compass-crud.test', doc);
        store.state.docs = [hadronDoc];
        store.state.count = null;
        store.state.end = 1;
      });

      it('keeps the count as null after the delete', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.docs!.length).to.equal(0);
          expect(state.count).to.equal(null);
          expect(state.end).to.equal(0);
        });

        void store.removeDocument(hadronDoc);

        await listener;
      });
    });

    context('when the deletion errors', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        sinon
          .stub(dataService, 'deleteOne')
          .rejects({ message: 'error happened' });
      });

      it('sets the error for the document', function (done) {
        hadronDoc.on(DocumentEvents.RemoveError, ({ message }) => {
          expect(message).to.equal('error happened');
          done();
        });

        void store.removeDocument(hadronDoc);
      });
    });
  });

  describe('document write guards', function () {
    let store: CrudStore;
    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    for (const size of ['large', 'deep']) {
      it(
        'requires confirmation for a ' + size + ' replacement',
        async function () {
          let value: unknown =
            size === 'large' ? 'x'.repeat(8 * 1024 * 1024) : 1;
          if (size === 'deep') {
            for (let i = 0; i < 42; i++) value = { child: value };
          }
          const original = { _id: new ObjectId(), value };
          const doc = new HadronDocument(original);
          const replacement = { ...original, changed: true };
          const write = sinon
            .stub(dataService, 'findOneAndReplace')
            .resolves(replacement);
          doc.startJSONEditing();
          await store.replaceDocument(doc, { replacement, force: false });
          expect(write).not.to.have.been.called;
          expect(doc.updateBlockedReason).to.equal('guard-unavailable');
          expect(doc.writePending).to.be.false;
          await store.replaceDocument(doc, { replacement, force: true });
          expect(write).to.have.been.calledOnce;
          expect(write.firstCall.args[1]).to.deep.equal({
            _id: { $eq: original._id },
          });
        }
      );
    }

    it('saves typed text with its type when the field never lost the focus', async function () {
      const doc = new HadronDocument({ _id: 1, n: Long.ONE, s: 'a' });
      const n = doc.get('n');
      if (!n) throw new Error('No such field');
      const Editor = getEditorByType(n.currentType);
      new Editor(n, n.currentType).edit('42');
      doc.get('s')?.edit('43');
      const update = sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      await store.updateDocument(doc);
      expect(update.firstCall.args[2]).to.deep.equal({
        $set: { n: Long.fromNumber(42), s: '43' },
      });
    });

    it('explains a replace that cannot be compared because of the key order', async function () {
      const original = { _id: 1, map: { b: 1, 2: 1 } };
      const doc = new HadronDocument(original);
      sinon.stub(dataService, 'findOneAndReplace').resolves(null);
      doc.startJSONEditing();
      await store.replaceDocument(doc, {
        replacement: { ...original, a: 1 },
        force: false,
      });
      expect(doc.updateBlockedReason).to.equal('guard-unavailable');
    });

    it('keeps unsaved edits when something else asks for a reload', function () {
      const doc = new HadronDocument({ _id: 1, a: 'x' });
      store.state.docs = [doc];
      const refresh = sinon.stub(store, 'refreshDocuments').resolves();
      doc.get('a')?.edit('y');
      globalAppRegistry.emit('refresh-data');
      localAppRegistry.emit('refresh-data');
      store.refreshUnlessEditing();
      expect(refresh).not.to.have.been.called;
      doc.cancel();
      store.refreshUnlessEditing();
      expect(refresh).to.have.been.calledOnce;
    });

    it('asks before a tab with unsaved edits is closed or replaced', function () {
      const onTabClose = sinon.stub().returns(() => {});
      const onTabReplace = sinon.stub().returns(() => {});
      const plugin = activatePlugin(
        {},
        { workspaces: { onTabClose, onTabReplace } }
      );
      const doc = new HadronDocument({ _id: 1, a: 'x' });
      plugin.store.state.docs = [doc];
      doc.startEditing();
      expect(onTabClose.firstCall.args[0]()).to.be.true;
      doc.get('a')?.edit('y');
      expect(onTabClose.firstCall.args[0]()).to.be.false;
      expect(onTabReplace.firstCall.args[0]()).to.be.false;
      plugin.store.state.status = 'error';
      expect(onTabClose.firstCall.args[0]()).to.be.true;
      plugin.store.state.insert.isOpen = true;
      expect(onTabClose.firstCall.args[0]()).to.be.false;
      plugin.deactivate();
    });

    it('rejects an invalid field before either write', async function () {
      const doc = new HadronDocument({ _id: 1, n: Long.ONE });
      doc.get('n')?.setInvalid('abc', 'Int64', 'Invalid integer');
      const update = sinon.stub(dataService, 'findOneAndUpdate');
      const replace = sinon.stub(dataService, 'findOneAndReplace');
      await store.updateDocument(doc);
      await store.replaceDocument(doc);
      expect(update).not.to.have.been.called;
      expect(replace).not.to.have.been.called;
      expect(doc.writePending).to.be.false;
    });

    for (const outcome of ['success', 'failure', 'conflict']) {
      it(
        'locks only the saving document through ' + outcome,
        async function () {
          const saved = { _id: new ObjectId(), a: 'submitted' };
          const doc = new HadronDocument({ ...saved, a: 'before' });
          const other = new HadronDocument({ _id: 2, a: 'other' });
          store.state.docs = [doc, other];
          doc.startEditing();
          doc.get('a')?.edit(saved.a);
          const pending = Promise.withResolvers<typeof saved | null>();
          const started = Promise.withResolvers<void>();
          const update = sinon
            .stub(dataService, 'findOneAndUpdate')
            .callsFake(() => {
              started.resolve();
              return pending.promise;
            });
          const request = store.updateDocument(doc);
          expect(doc.writePending).to.be.true;
          await started.promise;
          doc.get('a')?.edit('lost');
          doc.cancel();
          await store.updateDocument(doc);
          other.get('a')?.edit('allowed');
          expect(other.get('a')?.currentValue).to.equal('allowed');
          expect(doc.get('a')?.currentValue).to.equal(saved.a);
          expect(doc.editing).to.be.true;
          expect(update).to.have.been.calledOnce;
          if (outcome === 'failure') pending.reject(new Error('failed'));
          else pending.resolve(outcome === 'success' ? saved : null);
          await request;
          expect(doc.writePending).to.be.false;
          if (outcome !== 'success') {
            expect(doc.editing).to.be.true;
            update.resolves(saved);
            await store.updateDocument(doc);
            expect(update).to.have.been.calledTwice;
          }
          expect(doc.editing).to.be.false;
          expect(store.state.docs?.[0].get('a')?.currentValue).to.equal(
            saved.a
          );
        }
      );
    }
  });

  describe('#updateDocument', function () {
    let store: CrudStore;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
      await dataService.insertOne('compass-crud.test', {
        _id: 'testing',
        name: 'Depeche Mode',
      });
    });

    afterEach(function () {
      return dataService.deleteMany('compass-crud.test', {});
    });

    context('when there is no error', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        store.state.docs = [hadronDoc];
        hadronDoc.elements.at(1)?.rename('new name');
      });

      it('replaces the document in the list', function (done) {
        const unsubscribe = store.listen((state: CrudState) => {
          expect(state.docs![0]).to.not.equal(hadronDoc);
          expect(state.docs![0].elements.at(1)!.key === 'new name');
          unsubscribe();
          done();
        }, store);

        hadronDoc.on(DocumentEvents.UpdateBlocked, () => {
          done(new Error("Didn't expect update to be blocked."));
        });

        hadronDoc.on(DocumentEvents.UpdateError, (errorMessage) => {
          done(
            new Error(
              `Didn't expect update to error. Errored with message: ${errorMessage}`
            )
          );
        });

        void store.updateDocument(hadronDoc);
      });
    });

    context('when a new field is added and there is no error', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        store.state.docs = [hadronDoc];
        hadronDoc.insertAfter(
          hadronDoc.elements.at(1)!,
          'new field',
          'new field value'
        );
      });

      it('updates the document in the list', function (done) {
        const unsubscribe = store.listen((state: CrudState) => {
          expect(state.docs![0]).to.not.equal(hadronDoc);
          expect(state.docs![0]).to.have.property('elements');
          expect(state.docs![0].elements.at(2)!.key).to.equal('new field');
          unsubscribe();
          // Ensure we have enough time for update-blocked or update-error to be called.
          setTimeout(() => done(), 100);
        }, store);

        hadronDoc.on(DocumentEvents.UpdateBlocked, () => {
          done(new Error("Didn't expect update to be blocked."));
        });

        hadronDoc.on(DocumentEvents.UpdateError, (errorMessage) => {
          done(
            new Error(
              `Didn't expect update to error. Errored with message: ${errorMessage}`
            )
          );
        });

        void store.updateDocument(hadronDoc);
      });
    });

    context('when there is no update to make', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        sinon
          .stub(dataService, 'findOneAndUpdate')
          .throws({ message: 'error happened' });
      });

      it('sets the error for the document', function (done) {
        hadronDoc.on(DocumentEvents.UpdateError, ({ message }) => {
          expect(message).to.equal(
            'Unable to update, no changes have been made.'
          );
          done();
        });

        void store.updateDocument(hadronDoc);
      });
    });

    context('when the update errors', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        hadronDoc.elements.at(1)?.rename('new name');
        sinon
          .stub(dataService, 'findOneAndUpdate')
          .throws({ message: 'error happened' });
      });

      it('sets the error for the document', function (done) {
        hadronDoc.on(DocumentEvents.UpdateError, ({ message }) => {
          expect(message).to.equal('error happened');
          done();
        });

        void store.updateDocument(hadronDoc);
      });
    });

    context('when the update fails', function () {
      const doc = { _id: 'testing', name: 'Beach Sand' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        hadronDoc.elements.at(1)?.rename('new name');
        sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      });

      it('sets the update blocked for the document', function (done) {
        hadronDoc.on(DocumentEvents.UpdateBlocked, () => {
          done();
        });

        void store.updateDocument(hadronDoc);
      });
    });

    context('when update is called on an edited doc', function () {
      const doc = { _id: 'testing', name: 'Beach Sand' };
      const hadronDoc = new HadronDocument(doc);
      let stub: sinon.SinonStub;

      beforeEach(function () {
        hadronDoc.get('name')?.edit('Desert Sand');
        stub = sinon
          .stub(dataService, 'findOneAndUpdate')
          .resolves({} as WithId<Document>);
      });

      it('has the original value for the edited value in the query', async function () {
        await store.updateDocument(hadronDoc);

        expect(stub.getCall(0).args[1]).to.deep.equal({
          _id: 'testing',
          name: 'Beach Sand',
        });
        expect(stub.getCall(0).args[2]).to.deep.equal({
          $set: {
            name: 'Desert Sand',
          },
        });
      });
    });

    context(
      'when update is called on an edited doc in sharded collection',
      function () {
        const doc = { _id: 'testing', name: 'Beach Sand', yes: 'no' };
        const hadronDoc = new HadronDocument(doc);
        let stub: sinon.SinonStub;

        beforeEach(function () {
          store.state.shardKeys = { yes: 1 };
          hadronDoc.get('name')?.edit('Desert Sand');
          stub = sinon
            .stub(dataService, 'findOneAndUpdate')
            .resolves({} as WithId<Document>);
        });

        afterEach(function () {
          store.state.shardKeys = null;
        });

        it('has the shard key in the query', async function () {
          await store.updateDocument(hadronDoc);

          expect(stub.getCall(0).args[1]).to.deep.equal({
            _id: 'testing',
            name: 'Beach Sand',
            yes: 'no',
          });
          expect(stub.getCall(0).args[2]).to.deep.equal({
            $set: {
              name: 'Desert Sand',
            },
          });
        });
      }
    );

    context('when passed an invalid document', function () {
      it('should emit an error to the state', function (done) {
        const doc = { _id: 'testing', name: 'Beach Sand' };
        const invalidHadronDoc = new HadronDocument(doc);
        (invalidHadronDoc as any).getId = null;

        invalidHadronDoc.on(DocumentEvents.UpdateError, ({ message }) => {
          expect(message).to.equal(
            'An error occured when attempting to update the document: this.getId is not a function'
          );

          done();
        });

        void store.updateDocument(invalidHadronDoc);
      });
    });

    context(
      'when csfle is enabled and the data-service says that updating would be unsafe',
      function () {
        const doc = { _id: 'testing', name: 'Beach Sand' };
        const hadronDoc = new HadronDocument(doc);
        let findOneAndReplaceStub: sinon.SinonStub;
        let findOneAndUpdateStub: sinon.SinonStub;
        let isUpdateAllowedStub: sinon.SinonStub;

        beforeEach(function () {
          hadronDoc.get('name')?.edit('Desert Sand');
          findOneAndReplaceStub = sinon
            .stub(dataService, 'findOneAndReplace')
            .resolves({} as WithId<Document>);
          findOneAndUpdateStub = sinon
            .stub(dataService, 'findOneAndUpdate')
            .resolves({} as WithId<Document>);
          isUpdateAllowedStub = sinon.stub().resolves(false);
          sinon.stub(dataService, 'getCSFLEMode').returns('enabled');
          sinon
            .stub(dataService, 'isUpdateAllowed')
            .callsFake(isUpdateAllowedStub);
        });

        it('rejects the update and emits update-error', async function () {
          const updateErrorEvent = onceDocumentEvent(
            hadronDoc,
            DocumentEvents.UpdateError
          );

          await store.updateDocument(hadronDoc);
          expect((await updateErrorEvent)[0]).to.match(/Update blocked/);

          expect(findOneAndReplaceStub).to.not.have.been.called;
          expect(findOneAndUpdateStub).to.not.have.been.called;
          expect(isUpdateAllowedStub).to.have.been.calledWith(
            'compass-crud.test',
            doc
          );
        });
      }
    );
  });

  describe('#bulkUpdateModal', function () {
    let store: CrudStore;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
      await dataService.insertOne('compass-crud.test', { name: 'testing' });
      await store.refreshDocuments();
      if (store.state.loadingCount) {
        await waitForState(store, (state) =>
          expect(state.loadingCount).to.equal(false)
        );
      }
    });

    afterEach(function () {
      return dataService.deleteMany('compass-crud.test', {});
    });

    it('opens the bulk update dialog with a proper initialised state', async function () {
      await store.openBulkUpdateModal();

      const bulkUpdate = store.state.bulkUpdate;

      delete bulkUpdate.preview.changes[0].before._id;
      delete bulkUpdate.preview.changes[0].after._id;

      expect(bulkUpdate).to.deep.equal({
        isOpen: true,
        query: {},
        affected: 1,
        preview: {
          changes: [
            {
              before: {
                name: 'testing',
              },
              after: {
                name: 'testing',
              },
            },
          ],
        },
        previewAbortController: undefined,
        isValidating: false,
        serverError: undefined,
        syntaxError: undefined,
        updateText: '{\n  $set: {\n\n  },\n}',
      });
    });

    it('releases the preview when the dialog closes', async function () {
      const preview = store.openBulkUpdateModal();
      store.closeBulkUpdateModal();
      await preview;

      expect(store.state.bulkUpdate).to.deep.equal(
        store.getInitialBulkUpdateState()
      );
    });
  });

  describe('favourited bulk update queries coming from My Queries', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin({
        query: {
          update: {
            $set: {
              foo: 1,
            },
          },
        },
      });
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    it('opens the bulk update modal if there is an initial options.query.update value', async function () {
      const listener = waitForState(store, (state) => {
        expect(state.bulkUpdate.isOpen).to.equal(true);
        expect(state.bulkUpdate.updateText).to.match(
          /{\s+\$set:\s+{\s+foo:\s+1\s+}\s+}/
        );
      });

      await listener;
    });
  });

  describe('#bulkDeleteDialog', function () {
    let store: CrudStore;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
      await dataService.insertOne('compass-crud.test', { a: new Int32(1) });
    });

    afterEach(function () {
      return dataService.deleteMany('compass-crud.test', {});
    });

    it('enables bulk after the first fetch and disables it while loading or restricted', async function () {
      expect(store.getBulkQuery()).to.be.undefined;
      await store.refreshDocuments();
      expect(store.state.displayedQuery).to.deep.equal({});
      expect(store.getBulkQuery()).to.deep.equal({});
      const refresh = store.refreshDocuments();
      expect(store.getBulkQuery()).to.be.undefined;
      await refresh;

      for (const options of [
        { limit: 1 },
        { skip: 1 },
        { project: { a: 1 } },
      ]) {
        mockQueryBar.getLastAppliedQuery.returns(options);
        expect(store.getBulkQuery()).to.be.undefined;
        await store.refreshDocuments(true);
        expect(store.state.error).to.be.null;
        expect(store.state.displayedQuery).to.deep.equal(options);
        expect(store.getBulkQuery()).to.be.undefined;
      }
      mockQueryBar.getLastAppliedQuery.returns({});
      await store.refreshDocuments();
      expect(store.getBulkQuery()).to.deep.equal({});
    });

    it('reopens Bulk Delete with the new filter, count and previews', async function () {
      await dataService.insertMany('compass-crud.test', [{ a: 2 }, { a: 2 }]);
      for (const a of [1, 2]) {
        mockQueryBar.getLastAppliedQuery.returns({ filter: { a } });
        await store.refreshDocuments(true);
        if (store.state.loadingCount) {
          await waitForState(
            store,
            (state) => expect(state.loadingCount).to.be.false
          );
        }
        store.openBulkDeleteDialog();
        const dialog = store.state.bulkDelete;
        expect(dialog.status).to.equal('open');
        expect(dialog.query?.filter).to.deep.equal({ a });
        expect(dialog.affected).to.equal(a);
        expect(dialog.previews.map((doc) => Number(doc.doc.a))).to.deep.equal(
          Array.from({ length: a }, () => a)
        );
        store.closeBulkDeleteDialog();
        expect(store.state.bulkDelete.status).to.equal('closed');
      }
    });

    it('opens the bulk dialog with a proper initialised state', async function () {
      await store.refreshDocuments();
      if (store.state.loadingCount) {
        await waitForState(store, (state) =>
          expect(state.loadingCount).to.equal(false)
        );
      }

      store.openBulkDeleteDialog();

      const previews = store.state.bulkDelete.previews;
      expect(previews[0].doc.a).to.deep.equal(new Int32(1));
      expect(store.state.bulkDelete).to.deep.equal({
        query: {},
        previews,
        status: 'open',
        affected: 1,
      });
    });

    it('releases the sample when the dialog closes', async function () {
      await store.refreshDocuments();
      store.openBulkDeleteDialog();
      store.closeBulkDeleteDialog();

      expect(store.state.bulkDelete).to.deep.equal(
        store.getInitialBulkDeleteState()
      );
    });

    it('exports the query captured when the dialog opened', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ filter: { query: 1 } });
      await store.refreshDocuments();
      store.openBulkDeleteDialog();
      mockQueryBar.getLastAppliedQuery.returns({ filter: { query: 2 } });
      const onExport = sinon.spy();
      store.localAppRegistry.on('open-query-export-to-language', onExport);

      store.openDeleteQueryExportToLanguageDialog();
      store.localAppRegistry.removeListener(
        'open-query-export-to-language',
        onExport
      );

      expect(onExport).to.have.been.calledOnceWithExactly(
        { filter: '{\n  query: 1\n}' },
        'Delete Query'
      );
    });
  });

  describe('#replaceDocument', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    context('when there is no error', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(async function () {
        await dataService.insertOne('compass-crud.test', doc);
        store.state.docs = [hadronDoc];
      });

      afterEach(function () {
        return dataService.deleteMany('compass-crud.test', {});
      });

      it('replaces the document in the list', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.docs![0]).to.not.equal(hadronDoc);
        });

        void store.replaceDocument(hadronDoc);

        await listener;
      });
    });

    context('when the replace errors', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        sinon
          .stub(dataService, 'findOneAndReplace')
          .rejects({ message: 'error happened' });
      });

      it('sets the error for the document', function (done) {
        hadronDoc.on(DocumentEvents.UpdateError, ({ message }) => {
          expect(message).to.equal('error happened');
          done();
        });

        void store.replaceDocument(hadronDoc);
      });
    });

    context('when replace is called on an edited doc', function () {
      const doc = { _id: 'testing', name: 'Beach Sand' };
      const hadronDoc = new HadronDocument(doc);
      let stub: sinon.SinonStub;

      beforeEach(function () {
        hadronDoc.get('name')?.edit('Desert Sand');
        stub = sinon
          .stub(dataService, 'findOneAndReplace')
          .resolves({} as WithId<Document>);
      });

      it('has the original value for the edited value in the query', async function () {
        await store.replaceDocument(hadronDoc);

        expect(stub.getCall(0).args[2]).to.deep.equal({
          _id: 'testing',
          name: 'Desert Sand',
        });
      });
    });

    context(
      'when update is called on an edited doc in sharded collection',
      function () {
        const doc = { _id: 'testing', name: 'Beach Sand', yes: 'no' };
        const hadronDoc = new HadronDocument(doc);
        let stub: sinon.SinonStub;

        beforeEach(function () {
          store.state.shardKeys = { yes: 1 };
          hadronDoc.get('name')?.edit('Desert Sand');
          stub = sinon
            .stub(dataService, 'findOneAndReplace')
            .resolves({} as WithId<Document>);
        });

        afterEach(function () {
          store.state.shardKeys = null;
        });

        it('has the shard key in the query', async function () {
          await store.replaceDocument(hadronDoc);

          expect(stub.getCall(0).args[1]).to.deep.equal({
            _id: 'testing',
            yes: 'no',
          });
          expect(stub.getCall(0).args[2]).to.deep.equal({
            _id: 'testing',
            name: 'Desert Sand',
            yes: 'no',
          });
        });
      }
    );

    context(
      'when csfle is enabled and the data-service says that updating would be unsafe',
      function () {
        const doc = { _id: 'testing', name: 'Beach Sand' };
        const hadronDoc = new HadronDocument(doc);
        let findOneAndReplaceStub: sinon.SinonStub;
        let findOneAndUpdateStub: sinon.SinonStub;
        let isUpdateAllowedStub: sinon.SinonStub;

        beforeEach(function () {
          hadronDoc.get('name')?.edit('Desert Sand');
          findOneAndReplaceStub = sinon
            .stub(dataService, 'findOneAndReplace')
            .resolves({} as WithId<Document>);
          findOneAndUpdateStub = sinon
            .stub(dataService, 'findOneAndUpdate')
            .resolves({} as WithId<Document>);
          isUpdateAllowedStub = sinon.stub().resolves(false);
          sinon.stub(dataService, 'getCSFLEMode').returns('enabled');
          sinon
            .stub(dataService, 'isUpdateAllowed')
            .callsFake(isUpdateAllowedStub);
        });

        it('rejects the update and emits update-error', async function () {
          const updateErrorEvent = onceDocumentEvent(
            hadronDoc,
            DocumentEvents.UpdateError
          );

          await store.replaceDocument(hadronDoc);
          expect((await updateErrorEvent)[0]).to.match(/Update blocked/);

          expect(findOneAndReplaceStub).to.not.have.been.called;
          expect(findOneAndUpdateStub).to.not.have.been.called;
          expect(isUpdateAllowedStub).to.have.been.calledWith(
            'compass-crud.test',
            doc
          );
        });
      }
    );
  });

  describe('#insertOneDocument', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    context('when there is no error', function () {
      afterEach(function () {
        return dataService.deleteMany('compass-crud.test', {});
      });

      context('when the document matches the filter', function () {
        const doc = new HadronDocument({ name: 'testing' });

        it('inserts the document', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(1);
            expect(state.count).to.equal(1);
            expect(state.end).to.equal(1);
            expect(state.insert.doc).to.equal(null);
            expect(state.insert.editorText).to.equal(null);
            expect(state.insert.isOpen).to.equal(false);
            expect(state.insert.insertView).to.equal('shell');
            expect(state.insert.error).to.equal(undefined);
          });

          store.state.insert.insertView = 'list';
          store.state.insert.doc = doc;
          void store.insertDocument();

          await listener;
        });
      });

      context('when the document does not match the filter', function () {
        const doc = new HadronDocument({ name: 'testing' });

        beforeEach(function () {
          store.state.insert.insertView = 'list';
          store.state.insert.doc = doc;
          mockQueryBar.getLastAppliedQuery.returns({
            filter: { name: 'something' },
          });
        });

        it('inserts the document but does not add to the list', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.insert.doc).to.equal(null);
            expect(state.insert.editorText).to.equal(null);
            expect(state.insert.isOpen).to.equal(false);
            expect(state.insert.insertView).to.equal('shell');
            expect(state.insert.error).to.equal(undefined);
          });

          void store.insertDocument();

          await listener;
        });
      });

      context('when the document has invalid bson', function () {
        // this is invalid ObjectId
        const editorText = '{"_id": {"$oid": ""}}';
        const hadronDoc = new HadronDocument({});

        beforeEach(function () {
          store.state.insert.insertView = 'json';
          store.state.insert.doc = hadronDoc;
          store.state.insert.editorText = editorText;
          store.state.count = 0;
        });

        it('does not insert the document and sets the error', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.insert.doc).to.deep.equal(hadronDoc);
            expect(state.insert.editorText).to.equal(editorText);
            expect(state.insert.isOpen).to.equal(true);
            expect(state.insert.insertView).to.equal('json');
            expect(state.insert.error).to.exist;
            expect(state.insert.error!.message).to.not.be.empty;
            expect(state.insert.mode).to.equal('error');
          });

          void store.insertDocument();

          await listener;
        });
      });
    });

    context('when there is an error', function () {
      context('when it is a json mode', function () {
        const hadronDoc = new HadronDocument({});
        // this should be invalid according to the validation rules
        const editorText = '{ "status": "testing" }';

        beforeEach(function () {
          store.state.insert.insertView = 'json';
          store.state.insert.doc = hadronDoc;
          store.state.insert.editorText = editorText;
          store.state.count = 0;
        });

        afterEach(function () {
          return dataService.deleteMany('compass-crud.test', {});
        });

        it('does not insert the document', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.insert.doc).to.deep.equal(hadronDoc);
            expect(state.insert.editorText).to.equal(editorText);
            expect(state.insert.isOpen).to.equal(true);
            expect(state.insert.insertView).to.equal('json');
            expect(state.insert.error).to.exist;
            expect(state.insert.error!.message).to.not.be.empty;
          });

          void store.insertDocument();

          await listener;
        });
      });

      context('when it is not a json mode', function () {
        const doc = new HadronDocument({ status: 'testing' });
        const editorText = '';

        beforeEach(function () {
          store.state.insert.doc = doc;
          store.state.insert.editorText = editorText;
          store.state.count = 0;
        });

        afterEach(function () {
          return dataService.deleteMany('compass-crud.test', {});
        });

        it('does not insert the document', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.insert.doc).to.equal(doc);
            expect(state.insert.editorText).to.equal(editorText);
            expect(state.insert.isOpen).to.equal(true);
            expect(state.insert.insertView).to.equal('shell');
            expect(state.insert.error).to.exist;
            expect(state.insert.error!.message).to.not.be.empty;
          });

          store.state.insert.doc = doc;
          void store.insertDocument();

          await listener;
        });
      });

      context('when it is a validation error', function () {
        const hadronDoc = new HadronDocument({});
        // this should be invalid according to the validation rules
        const editorText = '{ "status": "testing" }';

        beforeEach(function () {
          store.state.insert.insertView = 'json';
          store.state.insert.doc = hadronDoc;
          store.state.insert.editorText = editorText;
          store.state.count = 0;
        });

        afterEach(async function () {
          await dataService.deleteMany('compass-crud.test', {});
        });

        it('does not insert the document', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.insert.doc).to.deep.equal(hadronDoc);
            expect(state.insert.editorText).to.equal(editorText);
            expect(state.insert.isOpen).to.equal(true);
            expect(state.insert.insertView).to.equal('json');
            expect(state.insert.error).to.exist;
            expect(state.insert.error!.message).to.not.be.empty;
            expect(state.insert.error!.info).not.to.be.empty;
          });

          void store.insertDocument();

          await listener;
        });
      });
    });
  });

  describe('#insertManyDocuments', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    context('when there is no error', function () {
      afterEach(function () {
        return dataService.deleteMany('compass-crud.test', {});
      });

      context('when the documents match the filter', function () {
        const docs =
          '[ { "name": "Chashu", "type": "Norwegian Forest" }, { "name": "Rey", "type": "Viszla" } ]';

        it('inserts the document', async function () {
          const resultId = store.state.resultId;

          const listener = waitForStates(store, [
            (state) => {
              // after it inserted it will reset the insert state and start
              // refreshing the documents
              expect(state.insert.doc).to.equal(null);
              expect(state.insert.editorText).to.equal(null);
              expect(state.insert.isOpen).to.equal(false);
              expect(state.insert.insertView).to.equal('shell');
              expect(state.insert.error).to.equal(undefined);

              expect(state.status).to.equal('fetching');
              expect(state.abortController).to.not.be.null;
              expect(state.error).to.be.null;
            },
            (state) => {
              // after it refreshed the documents it will update the store again
              expect(state.error).to.equal(null);
              expect(state.docs!.length).to.equal(2);
              expect(state.count).to.equal(2);
              expect(state.end).to.equal(2);

              // this is fetchedInitial because there's no filter/projection/collation
              expect(state.status).to.equal('fetchedInitial');
              expect(state.error).to.be.null;
              expect(state.docs).to.have.lengthOf(2);
              expect(state.count).to.equal(2);
              expect(state.page).to.equal(0);
              expect(state.start).to.equal(1);
              expect(state.end).to.equal(2);
              expect(state.table).to.deep.equal({
                doc: null,
                editParams: null,
                path: [],
                types: [],
              });
              expect(state.shardKeys).to.deep.equal({});

              expect(state.abortController).to.be.null;
              expect(state.resultId).to.not.equal(resultId);
            },
          ]);

          store.state.insert.editorText = docs;
          void store.insertMany();

          await listener;
        });
      });

      context('when none of the documents match the filter', function () {
        const docs =
          '[ { "name": "Chashu", "type": "Norwegian Forest" }, { "name": "Rey", "type": "Viszla" } ]';

        beforeEach(function () {
          mockQueryBar.getLastAppliedQuery.returns({
            filter: { name: 'something' },
          });
        });

        it('inserts both documents but does not add to the list', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.docs!.length).to.equal(0);
            expect(state.count).to.equal(0);
            expect(state.end).to.equal(0);
            expect(state.insert.doc).to.equal(null);
            expect(state.insert.editorText).to.equal(null);
            expect(state.insert.isOpen).to.equal(false);
            expect(state.insert.insertView).to.equal('shell');
            expect(state.insert.error).to.equal(undefined);
          });

          store.state.insert.editorText = docs;
          void store.insertMany();

          await listener;
        });
      });

      context('when only one of the documents match the filter', function () {
        const docs =
          '[ { "name": "Chashu", "type": "Norwegian Forest" }, { "name": "Rey", "type": "Viszla" } ]';

        beforeEach(function () {
          mockQueryBar.getLastAppliedQuery.returns({ filter: { name: 'Rey' } });
        });

        it('inserts both documents but only adds the matching one to the list', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.error).to.be.null;
            expect(state.docs).to.have.lengthOf(1);
            expect(state.count).to.equal(1);
            expect(state.page).to.equal(0);
            expect(state.start).to.equal(1);
            expect(state.end).to.equal(1);
          });

          store.state.insert.editorText = docs;
          void store.insertMany();

          await listener;
        });
      });
    });

    context('when there is an error', function () {
      const docs =
        '[ { "name": "Chashu", "type": "Norwegian Forest", "status": "invalid" }, { "name": "Rey", "type": "Viszla" } ]';

      beforeEach(function () {
        store.state.insert.insertView = 'json';
        store.state.insert.editorText = JSON.stringify(docs);
        store.state.count = 0;
      });

      afterEach(function () {
        return dataService.deleteMany('compass-crud.test', {});
      });

      it('does not insert the document', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.docs!.length).to.equal(0);
          expect(state.count).to.equal(0);
          expect(state.insert.doc?.generateObject()).to.deep.equal({});
          expect(state.insert.editorText).to.deep.equal(docs);
          expect(state.insert.isOpen).to.equal(true);
          expect(state.insert.insertView).to.equal('json');
          expect(state.insert.error).to.not.be.null;
          expect(state.insert.error?.message).to.equal(
            'Document failed validation'
          );
        });

        store.state.insert.editorText = docs;
        void store.insertMany();

        await listener;
      });
    });
  });

  describe('#openInsertDocumentDialog', function () {
    const doc = { _id: 1, name: 'test' };
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    context('when clone is true', function () {
      it('removes _id from the document', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.doc!.elements.at(0)!.key).to.equal('name');
        });

        void store.openInsertDocumentDialog(doc, true);

        await listener;
      });
    });

    context('when clone is false', function () {
      it('does not remove _id from the document', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.doc!.elements.at(0)!.key).to.equal('_id');
        });

        void store.openInsertDocumentDialog(doc, false);

        await listener;
      });
    });

    context('with CSFLE connection', function () {
      let getCSFLEMode: sinon.SinonStub;
      let knownSchemaForCollection: sinon.SinonStub;
      let isUpdateAllowed: sinon.SinonStub;

      beforeEach(function () {
        knownSchemaForCollection = sinon.stub();
        isUpdateAllowed = sinon.stub();
        getCSFLEMode = sinon.stub(dataService, 'getCSFLEMode');
        sinon
          .stub(dataService, 'knownSchemaForCollection')
          .callsFake(knownSchemaForCollection);
        sinon.stub(dataService, 'isUpdateAllowed').callsFake(isUpdateAllowed);
      });

      afterEach(function () {
        sinon.restore();
      });

      it('does not set csfle state if csfle is unavailable', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.csfleState).to.deep.equal({ state: 'none' });
        });

        getCSFLEMode.returns('unavailable');

        void store.openInsertDocumentDialog(doc, false);

        await listener;

        expect(getCSFLEMode).to.have.been.calledOnce;
        expect(knownSchemaForCollection).not.have.been.called;
        expect(isUpdateAllowed).to.not.have.been.called;
      });

      it('sets csfle state appropiately if the collection has no known schema', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.csfleState).to.deep.equal({
            state: 'no-known-schema',
          });
        });

        getCSFLEMode.returns('enabled');
        knownSchemaForCollection.resolves({
          hasSchema: false,
          encryptedFields: { encryptedFields: [] },
        });

        void store.openInsertDocumentDialog(doc, false);

        await listener;

        expect(getCSFLEMode).to.have.been.calledOnce;
        expect(knownSchemaForCollection).to.have.been.calledWith(
          'compass-crud.test'
        );
        expect(isUpdateAllowed).to.not.have.been.called;
      });

      it('sets csfle state appropiately if cloned document does not fully match schema', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.csfleState).to.deep.equal({
            state: 'incomplete-schema-for-cloned-doc',
            encryptedFields: ['x'],
          });
        });

        getCSFLEMode.returns('enabled');
        knownSchemaForCollection.resolves({
          hasSchema: true,
          encryptedFields: { encryptedFields: [['x']] },
        });
        isUpdateAllowed.resolves(false);

        void store.openInsertDocumentDialog(doc, false);

        await listener;

        expect(getCSFLEMode).to.have.been.calledOnce;
        expect(knownSchemaForCollection).to.have.been.calledWith(
          'compass-crud.test'
        );
        expect(isUpdateAllowed).to.have.been.calledOnce;
      });

      it('sets csfle state appropiately if collection has full schema', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.csfleState).to.deep.equal({
            state: 'has-known-schema',
            encryptedFields: ['x'],
          });
        });

        getCSFLEMode.returns('enabled');
        knownSchemaForCollection.resolves({
          hasSchema: true,
          encryptedFields: { encryptedFields: [['x']] },
        });
        isUpdateAllowed.resolves(true);

        void store.openInsertDocumentDialog(doc, false);

        await listener;

        expect(getCSFLEMode).to.have.been.calledOnce;
        expect(knownSchemaForCollection).to.have.been.calledWith(
          'compass-crud.test'
        );
        expect(isUpdateAllowed).to.have.been.calledOnce;
      });

      it('sets csfle state appropiately if csfle is temporarily disabled', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.insert.csfleState).to.deep.equal({
            state: 'csfle-disabled',
          });
        });

        getCSFLEMode.returns('disabled');
        knownSchemaForCollection.resolves({
          hasSchema: true,
          encryptedFields: { encryptedFields: [['x']] },
        });
        isUpdateAllowed.resolves(true);

        void store.openInsertDocumentDialog(doc, false);

        await listener;

        expect(getCSFLEMode).to.have.been.calledOnce;
        expect(knownSchemaForCollection).to.not.have.been.called;
        expect(isUpdateAllowed).to.not.have.been.called;
      });
    });
  });

  describe('#drillDown', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    const doc = new HadronDocument({ field4: 'value' });
    const element = new Element('field3', 'value');
    const editParams = { colId: 1, rowIndex: 0 };

    it('sets the drill down state', async function () {
      const listener = waitForState(store, (state) => {
        expect(state.table.doc).to.deep.equal(doc);
        expect(state.table.path).to.deep.equal(['field3']);
        expect(state.table.types).to.deep.equal(['String']);
        expect(state.table.editParams).to.deep.equal(editParams);
      });

      store.drillDown(doc, element, editParams);

      await listener;
    });
  });

  describe('#pathChanged', function () {
    let store: CrudStore;

    beforeEach(function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    const path = ['field1', 'field2'];
    const types: TableHeaderType[] = ['Object', 'Array'];

    it('sets the path and types state', async function () {
      const listener = waitForState(store, (state) => {
        expect(state.table.path).to.deep.equal(path);
        expect(state.table.types).to.deep.equal(types);
      });

      store.pathChanged(path, types);

      await listener;
    });
  });

  describe('#viewChanged', function () {
    let store: CrudStore;
    let plugin: ReturnType<typeof activatePlugin>;
    let fakeLocalStorage: sinon.SinonStub;
    let fakeGetItem: (key: string) => string | null;
    let fakeSetItem: (key: string, value: string) => void;

    beforeEach(function () {
      const localStorageValues: Record<string, string> = Object.create(null);
      fakeGetItem = sinon.fake((key: string) => {
        return localStorageValues[key];
      });
      fakeSetItem = sinon.fake((key: string, value: any) => {
        localStorageValues[key] = value.toString();
      });

      fakeLocalStorage = sinon.stub(global, 'localStorage').value({
        getItem: fakeGetItem,
        setItem: fakeSetItem,
      });
      plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    afterEach(function () {
      fakeLocalStorage.restore();
    });

    function renderDocuments() {
      function Documents() {
        const [state, setState] = React.useState(store.state);
        React.useEffect(() => {
          const unsubscribe = store.listen(
            (next: CrudState) => setState({ ...next }),
            store
          );
          return () => {
            unsubscribe();
          };
        }, []);
        return React.createElement(DocumentList, {
          store,
          ...plugin.actions,
          ...state,
        });
      }
      return renderWithQueryBar(React.createElement(Documents), {
        preferences,
      });
    }

    it('stops loading more documents and keeps the displayed rows and count', function () {
      const docs = [
        new HadronDocument({ _id: 1 }),
        new HadronDocument({ _id: 2 }),
      ];
      const abortController = new AbortController();
      store.setState({
        docs,
        start: 1,
        end: 2,
        count: 30,
        loadingMore: 23,
        abortController,
        status: 'fetchedInitial',
        view: 'List',
      });
      const { unmount } = renderDocuments();
      try {
        const count = screen.getByTestId('crud-document-count-display');
        const stop = { name: 'Stop loading more documents' };
        expect(count.textContent).to.include('loading 23 more');
        const button = screen.getByRole('button', stop);
        expect(button.tabIndex).to.equal(0);
        fireEvent.click(button);
        expect(abortController.signal.aborted).to.be.true;
        expect(store.state.docs).to.equal(docs);
        expect(store.state.status).to.equal('fetchedInitial');
        expect(count.textContent).to.equal('1 – 2 of 30');
        expect(screen.queryByRole('button', stop)).not.to.exist;
      } finally {
        unmount();
      }
    });

    context('exclusive drafts', function () {
      useTableViewport();
      for (const owner of ['JSON', 'List']) {
        it('blocks Table during a draft from ' + owner, async function () {
          const doc = new HadronDocument({ _id: 1, a: 'old' });
          const draft = '{"_id":1,"a":"new"}';
          if (owner === 'JSON') {
            doc.startJSONEditing();
            doc.setModifiedEJSONString(draft);
          } else doc.markForDeletion();
          store.setState({
            status: 'fetchedInitial',
            docs: [doc],
            view: owner === 'JSON' ? 'JSON' : 'List',
            isWritable: true,
          });
          const { unmount } = renderDocuments();
          function switchTo(view: string) {
            fireEvent.click(
              within(screen.getByTestId('toolbar-view-' + view)).getByRole(
                'tab'
              )
            );
          }
          try {
            switchTo('table');
            await screen.findByRole('grid', {}, { timeout: 5000 });
            editCell(0, 'a');
            expect(screen.queryByTestId('table-view-cell-editor-value-input'))
              .not.to.exist;
            expect(screen.getByText('Finish or discard in JSON view.')).to
              .exist;
            switchTo('json');
            if (owner === 'JSON')
              expect(doc.modifiedEJSONString).to.equal(draft);
            else expect(doc.markedForDeletion).to.be.true;
            fireEvent.click(await screen.findByTestId('cancel-button'));
            expect(doc.markedForDeletion).to.be.false;
            expect(doc.editing).to.be.false;
            switchTo('table');
            editCell(0, 'a');
            expect(screen.getByTestId('table-view-cell-editor-value-input')).to
              .exist;
          } finally {
            unmount();
          }
        });
      }
    });

    it('commits the retained view before the click returns', async function () {
      store.setState({
        status: 'fetchedInitial',
        docs: [new HadronDocument({ _id: 1, i: 0 })],
        view: 'Table',
      });
      const { unmount } = renderDocuments();
      try {
        // Resolve the lazy Table import before measuring either switch.
        const grid = await screen.findByRole('grid', {}, { timeout: 5000 });
        function click(view: string) {
          fireEvent.click(
            within(screen.getByTestId('toolbar-view-' + view)).getByRole('tab')
          );
        }
        click('list');
        expect(grid.isConnected).to.be.true;
        expect(screen.queryByRole('grid')).not.to.exist;
        const list = screen
          .getAllByTestId('document-list')
          .find((el) => !el.contains(grid));
        if (!list) throw new Error('Missing List');
        expect(list.style.display).not.to.equal('none');
        click('table');
        expect(screen.getByRole('grid')).to.equal(grid);
        expect(list.isConnected).to.be.true;
        expect(list.style.display).to.equal('none');
      } finally {
        unmount();
      }
    });

    it('sets the view', async function () {
      const listener = waitForState(store, (state) => {
        expect(state.view).to.equal('Table');
      });

      store.viewChanged('Table');

      await listener;
    });

    it('initializes the view from localStorage on store creation', function () {
      fakeSetItem(DOCUMENT_VIEW_STORAGE_KEY, 'JSON');
      deactivate?.();

      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();

      expect(store.state.view).to.equal('JSON');
    });

    it('sets the view and stores it in localStorage', async function () {
      let listener = waitForState(store, (state) => {
        expect(state.view).to.equal('Table');
        expect(fakeGetItem(DOCUMENT_VIEW_STORAGE_KEY)).to.equal('Table');
      });

      store.viewChanged('Table');

      await listener;

      listener = waitForState(store, (state) => {
        expect(state.view).to.equal('JSON');
        expect(fakeGetItem(DOCUMENT_VIEW_STORAGE_KEY)).to.equal('JSON');
      });

      store.viewChanged('JSON');

      await listener;
    });
  });

  describe('#refreshDocuments', function () {
    context('when there is no shard key', function () {
      let store: CrudStore;

      beforeEach(async function () {
        const plugin = activatePlugin();
        store = plugin.store;
        deactivate = () => plugin.deactivate();
        await dataService.insertOne('compass-crud.test', { name: 'testing1' });
        await dataService.insertOne('compass-crud.test', { name: 'testing2' });
      });

      afterEach(function () {
        return dataService.deleteMany('compass-crud.test', {});
      });

      context('when there is no error', function () {
        it('resets the documents to the first page', async function () {
          const listener = waitForStates(store, [
            (state) => {
              expect(state.debouncingLoad).to.equal(true);
              expect(state.count).to.equal(null);
            },

            (state) => {
              expect(state.error).to.equal(null);
              expect(state.docs).to.have.length(2);
              expect(state.docs![0].doc.name).to.equal('testing1');
              expect(state.debouncingLoad).to.equal(false);
              expect(state.count).to.equal(2);
              expect(state.start).to.equal(1);
              expect(state.shardKeys).to.deep.equal({});
            },
          ]);

          void store.refreshDocuments();

          await listener;
        });

        it('uses the sort order from preferences', async function () {
          await preferences.savePreferences({
            defaultSortOrder: '{ _id: -1 }',
          });
          const listener = waitForStates(store, [
            (state) => {
              expect(state.debouncingLoad).to.equal(true);
              expect(state.count).to.equal(null);
            },

            (state) => {
              expect(state.error).to.equal(null);
              expect(state.docs).to.have.length(2);
              expect(state.docs![0].doc.name).to.equal('testing2');
              expect(state.debouncingLoad).to.equal(false);
              expect(state.count).to.equal(2);
              expect(state.start).to.equal(1);
              expect(state.shardKeys).to.deep.equal({});
            },
          ]);

          void store.refreshDocuments();

          await listener;
        });

        it('skips stats for ordinary queries', async function () {
          const refreshed = sinon.spy();
          globalAppRegistry.on('documents-refreshed', refreshed);
          try {
            await store.refreshDocuments();
            await store.refreshDocuments(true);
            expect(refreshed).not.to.have.been.called;
          } finally {
            globalAppRegistry.removeListener('documents-refreshed', refreshed);
          }
        });

        it('fetches only once when refreshed twice with a default sort order', async function () {
          await preferences.savePreferences({
            defaultSortOrder: '{ _id: -1 }',
          });
          const findSpy = sinon.spy(store.dataService, 'find');

          await Promise.all([
            store.refreshDocuments(),
            store.refreshDocuments(),
          ]);

          // Shard key lookup also uses find, so only count document fetches
          const documentFetches = findSpy
            .getCalls()
            .filter((call) => call.args[0] === 'compass-crud.test');
          expect(documentFetches).to.have.length(1);
        });

        it('does not fetch when cancelled while validating the default sort order', async function () {
          await preferences.savePreferences({
            defaultSortOrder: '{ _id: -1 }',
          });
          const findSpy = sinon.spy(store.dataService, 'find');

          const refreshing = store.refreshDocuments();
          store.cancelOperation();
          await refreshing;

          expect(findSpy).to.not.have.been.called;
          expect(store.state.status).to.equal('error');
          expect(store.state.error?.message).to.equal(
            'This operation was aborted'
          );
        });

        it('emits documents-refreshed event on explicit refresh', async function () {
          let emittedPayload: any = null;
          let emittedExtra: any = null;
          globalAppRegistry.on(
            'documents-refreshed',
            (payload: any, extra: any) => {
              emittedPayload = payload;
              emittedExtra = extra;
            }
          );

          const listener = waitForState(store, (state) => {
            expect(state.docs).to.have.length(2);
            expect(state.count).to.equal(2);
          });

          // Count and rows can arrive before the refresh emits its stats event.
          await Promise.all([store.refreshDocuments(false, true), listener]);

          expect(emittedPayload).to.deep.include({
            ns: 'compass-crud.test',
          });
          expect(emittedExtra).to.have.property('connectionId');
        });
      });

      context('when there is an error', function () {
        beforeEach(function () {
          mockQueryBar.getLastAppliedQuery.returns({
            filter: { $iamnotanoperator: 1 },
          });
        });

        afterEach(function () {
          mockQueryBar.getLastAppliedQuery.returns({ filter: {} });
        });

        it('resets the documents to the first page', async function () {
          const listener = waitForState(store, (state) => {
            expect(state.error).to.not.equal(null);
            expect(state.docs).to.have.length(0);
            expect(state.count).to.equal(null);
            expect(state.start).to.equal(0);
          });

          void store.refreshDocuments();

          await listener;
        });
      });
    });

    context('when there is a shard key', function () {
      let store: CrudStore;
      beforeEach(async function () {
        const plugin = activatePlugin();
        store = plugin.store;
        deactivate = () => plugin.deactivate();
        await dataService.insertOne('config.collections', {
          _id: 'compass-crud.test',
          key: { a: 1 },
        });
      });

      afterEach(function () {
        return dataService.deleteMany('config.collections', {
          _id: 'compass-crud.test',
        } as any);
      });

      it('looks up the shard keys', async function () {
        const listener = waitForState(store, (state) => {
          expect(state.error).to.equal(null);
          expect(state.shardKeys).to.deep.equal({ a: 1 });
        });

        void store.refreshDocuments();

        await listener;
      });
    });

    context('when the collection is a timeseries', function () {
      let store: CrudStore;

      beforeEach(async function () {
        if (!satisfies(cluster().serverVersion, '>= 5.0.0')) {
          return this.skip();
        }
        const plugin = activatePlugin({ isTimeSeries: true });
        store = plugin.store;
        deactivate = () => plugin.deactivate();

        try {
          await dataService.dropCollection('compass-crud.timeseries');
        } catch {
          // noop
        }

        await dataService.createCollection('compass-crud.timeseries', {
          timeseries: { timeField: 'timestamp ' },
        });
      });

      it('does not specify the _id_ index as hint', async function () {
        const spy = sinon.spy(dataService, 'aggregate');
        const listener = waitForState(store, (state) => {
          expect(state.count).to.equal(0);
        });

        void store.refreshDocuments();

        await listener;

        // the count should be the only aggregate we ran
        expect(spy.callCount).to.equal(1);
        const opts = spy.args[0][2];
        expect(opts?.hint).to.not.exist;
      });
    });

    context('when cancelling the operation', function () {
      let store: CrudStore;

      beforeEach(function () {
        const plugin = activatePlugin();
        store = plugin.store;
        deactivate = () => plugin.deactivate();
      });

      it('aborts the queries', async function () {
        // Fetching is published before the queries start, so cancel from
        // inside the count aggregate to make sure we abort in-flight queries
        const aggregate = dataService.aggregate.bind(dataService);
        const spy = sinon
          .stub(dataService, 'aggregate')
          .callsFake((...args: Parameters<DataService['aggregate']>) => {
            const result = aggregate(...args);
            store.cancelOperation();
            return result;
          });

        const listener = waitForStates(store, [
          (state) => {
            expect(state.debouncingLoad).to.equal(true);
            expect(state.status).to.equal('fetching');
            expect(state.count).to.be.null;
            expect(state.loadingCount).to.be.true; // initially count is still loading
            expect(state.error).to.be.null;
            expect(state.abortController).to.not.be.null;
          },

          (state) => {
            // the operation should fail
            expect(state.status).to.equal('error');
            expect(state.error!.message).to.equal('This operation was aborted');
            expect(state.abortController).to.be.null;
            expect(state.loadingCount).to.be.false; // eventually count loads
          },
        ]);

        void store.refreshDocuments();

        await listener;

        // the count should be the only aggregate we ran
        expect(spy.callCount).to.equal(1);
        const opts = spy.args[0][2];
        expect(opts?.hint).to.equal('_id_');
      });
    });
  });

  describe('#getPage', function () {
    let store: CrudStore;
    let findSpy: sinon.SinonSpy;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();

      findSpy = sinon.spy(store.dataService, 'find');

      const docs = [...Array(1000).keys()].map((i) => ({ i }));
      await dataService.insertMany('compass-crud.test', docs);
    });

    afterEach(function () {
      return dataService.deleteMany('compass-crud.test', {});
    });

    context('progressive pages', function () {
      beforeEach(function () {
        store.state.docsPerPage = 100;
      });

      it('keeps 100 distinct rows with the same projected id', async function () {
        mockQueryBar.getLastAppliedQuery.returns({
          project: { _id: { $literal: 1 }, seq: '$i' },
          sort: { i: 1 },
        });
        const publish = sinon.spy(store, 'publishBatch');
        await store.refreshDocuments();
        expect(publish).to.have.been.calledTwice;
        expect(store.state.docs?.every((doc) => Number(doc.getId()) === 1)).to
          .be.true;
        expect(
          store.state.docs?.map((doc) => Number(doc.get('seq')?.currentValue))
        ).to.deep.equal(Array.from({ length: 100 }, (_, i) => i));
      });

      it('shows the first batch, then appends to the same result and preserves paging', async function () {
        mockQueryBar.getLastAppliedQuery.returns({ project: { i: 1 } });
        const first = waitForState(store, (state) => {
          expect(state.docs).to.have.length(25);
          expect(state.loadingMore).to.equal(75);
          expect(state.start).to.equal(101);
          expect(state.end).to.equal(125);
        });
        const request = store.getPage(1);
        await first;
        const { resultId, table, docs } = store.state;
        await request;
        expect(store.state.resultId).to.equal(resultId);
        expect(store.state.table).to.equal(table);
        expect(store.state.docs?.[0]).to.equal(docs?.[0]);
        expect(
          store.state.docs?.map((doc) => Number(doc.get('i')?.currentValue))
        ).to.deep.equal(Array.from({ length: 100 }, (_, i) => 100 + i));
        expect(store.state.end).to.equal(200);
        expect(store.state.loadingMore).to.equal(0);
        await store.getPage(0);
        expect(store.state.docs).to.have.length(100);
        expect(store.state.start).to.equal(1);
        expect(store.state.end).to.equal(100);
      });

      it('aborts an unfinished refresh when paging without cancelling the count', async function () {
        mockQueryBar.getLastAppliedQuery.returns({ project: { i: 1 } });
        const first = waitForState(store, (state) => {
          expect(state.docs).to.have.length(25);
          expect(state.loadingMore).to.equal(75);
        });
        const refreshed = sinon.spy();
        globalAppRegistry.on('documents-refreshed', refreshed);
        try {
          const request = store.refreshDocuments(false, true);
          await first;
          const signal = store.state.abortController?.signal;
          await Promise.all([request, store.getPage(1)]);
          expect(signal?.aborted).to.be.true;
          expect(refreshed).to.have.been.calledOnce;
        } finally {
          globalAppRegistry.removeListener('documents-refreshed', refreshed);
        }
        expect(store.state.count).to.equal(1000);
        expect(store.state.page).to.equal(1);
        expect(store.state.docs).to.have.length(100);
        expect(store.state.loadingMore).to.equal(0);
        expect(store.state.abortController).to.be.null;
      });

      for (const next of ['refresh', 'page']) {
        it(
          'ignores a delayed getPage reply after a new ' + next,
          async function () {
            const blocked = Promise.withResolvers<void>();
            const reply = Promise.withResolvers<void>();
            const closed = Promise.withResolvers<void>();
            const cursor = sinon.stub(dataService, 'findCursor');
            cursor.onFirstCall().callsFake(async function* () {
              try {
                for (let i = 0; i < 25; i++) yield { i };
                blocked.resolve();
                await reply.promise;
                yield { i: 25 };
              } finally {
                closed.resolve();
              }
            });
            cursor.onSecondCall().callsFake(async function* () {
              yield { i: 999 };
            });
            const publish = sinon.spy(store, 'publishBatch');
            const pending = store.getPage(1);
            await blocked.promise;
            const signal = store.state.abortController?.signal;
            try {
              await (next === 'refresh'
                ? store.refreshDocuments()
                : store.getPage(2));
              await pending;
            } finally {
              reply.resolve();
            }
            await closed.promise;
            expect(signal?.aborted).to.be.true;
            expect(publish).to.have.been.calledTwice;
            expect(store.state.page).to.equal(next === 'refresh' ? 0 : 2);
            expect(
              store.state.docs?.map((doc) => Number(doc.get('i')?.currentValue))
            ).to.deep.equal([999]);
            expect(store.state.loadingMore).to.equal(0);
          }
        );
      }

      it('aborts every request on deactivate during a tail and ignores late results', async function () {
        mockQueryBar.getLastAppliedQuery.returns({
          filter: { i: { $gte: 0 } },
        });
        const reply = Promise.withResolvers<void>();
        const first = waitForState(store, (state) =>
          expect(state.loadingMore).to.equal(75)
        );
        const count = sinon
          .stub(dataService, 'aggregate')
          .returns(reply.promise.then(() => [{ count: 1000 }]));
        const explain = sinon
          .stub(dataService, 'explainFind')
          .returns(reply.promise.then(() => ({})));
        const keys = sinon.stub(dataService, 'fetchShardKey').resolves({});
        const cursor = sinon
          .stub(dataService, 'findCursor')
          .callsFake(async function* () {
            for (let i = 0; i < 25; i++) yield { i };
            await reply.promise;
            yield { i: 25 };
          });
        const pending = store.refreshDocuments();
        try {
          await first;
          const signals = [
            cursor.firstCall.args[2]?.signal,
            count.firstCall.args[3]?.abortSignal,
            explain.firstCall.args[3]?.abortSignal,
            keys.firstCall.args[2]?.abortSignal,
          ];
          expect(signals.map((signal) => signal?.aborted)).to.deep.equal([
            false,
            false,
            false,
            false,
          ]);
          deactivate?.();
          deactivate = null;
          const updates = sinon.spy(store, 'setState');
          reply.resolve();
          await pending;
          await delay(0);
          expect(signals.map((signal) => signal?.aborted)).to.deep.equal([
            true,
            true,
            true,
            true,
          ]);
          expect(updates).not.to.have.been.called;
        } finally {
          reply.resolve();
        }
      });

      it('suppresses only the echo of a saved row when the rest of a page arrives', async function () {
        const id = new ObjectId();
        const reply = Promise.withResolvers<void>();
        const first = waitForState(store, (state) =>
          expect(state.loadingMore).to.equal(75)
        );
        sinon.stub(dataService, 'findCursor').callsFake(async function* () {
          yield { _id: id, i: 0 };
          for (let i = 1; i < 25; i++) yield { i };
          await reply.promise;
          yield { _id: id, i: 0 };
          yield { i: 25 };
        });
        sinon
          .stub(dataService, 'findOneAndUpdate')
          .resolves({ _id: id, i: 99 });
        store.state.count = 1000;
        store.state.shardKeys = {};
        const request = store.getPage(1);
        try {
          await first;
          const doc = store.state.docs?.[0];
          if (!doc) throw new Error('Missing first row');
          doc.get('i')?.edit(new Int32(99));
          await store.updateDocument(doc);
          expect(store.state.docs?.[0]).not.to.equal(doc);
        } finally {
          reply.resolve();
        }
        const updated = store.state.docs?.[0];
        await request;
        expect(store.state.docs?.[0]).to.equal(updated);
        expect(Number(updated?.get('i')?.currentValue)).to.equal(99);
        expect(Number(store.state.docs?.[25].get('i')?.currentValue)).to.equal(
          25
        );
        expect(store.state.end).to.equal(126);
        expect(store.state.count).to.equal(1000);
      });

      it('keeps a deletion and its count when the rest of a page arrives', async function () {
        const reply = Promise.withResolvers<void>();
        const first = waitForState(store, (state) =>
          expect(state.loadingMore).to.equal(75)
        );
        sinon.stub(dataService, 'findCursor').callsFake(async function* () {
          for (let i = 0; i < 25; i++) yield { _id: i, i };
          await reply.promise;
          yield { _id: 25, i: 25 };
        });
        sinon
          .stub(dataService, 'deleteOne')
          .resolves({ acknowledged: true, deletedCount: 1 });
        store.state.count = 1000;
        const request = store.getPage(1);
        try {
          await first;
          const doc = store.state.docs?.[0];
          if (!doc) throw new Error('Missing first row');
          await store.removeDocument(doc);
          expect(store.state.end).to.equal(124);
        } finally {
          reply.resolve();
        }
        await request;
        expect(
          store.state.docs?.map((doc) => Number(doc.getId()))
        ).to.deep.equal(Array.from({ length: 25 }, (_, i) => i + 1));
        expect(store.state.end).to.equal(125);
        expect(store.state.count).to.equal(999);
      });

      it('keeps repeated BSON ids and rows without ids when nothing was saved', async function () {
        const id = new ObjectId();
        sinon.stub(dataService, 'findCursor').callsFake(async function* () {
          yield { _id: id, i: 0 };
          for (let i = 1; i < 25; i++) yield { i };
          yield { _id: new ObjectId(id.toHexString()), i: 99 };
          yield { _id: id.toHexString(), i: 25 };
          yield { i: 26 };
        });
        await store.getPage(0);
        expect(store.state.docs?.[25].elements.untouchedSource).to.exist;
        expect(
          store.state.docs?.map((doc) => Number(doc.get('i')?.currentValue))
        ).to.deep.equal([
          ...Array.from({ length: 25 }, (_, i) => i),
          99,
          25,
          26,
        ]);
        expect(store.state.end).to.equal(28);
      });

      it('stops a tail without losing the displayed rows or cancelling the count', async function () {
        mockQueryBar.getLastAppliedQuery.returns({ project: { i: 1 } });
        const first = waitForState(store, (state) =>
          expect(state.loadingMore).to.equal(75)
        );
        const request = store.refreshDocuments();
        await first;
        const { docs, status, abortController } = store.state;
        store.cancelOperation();
        await request;
        if (store.state.loadingCount)
          await waitForState(
            store,
            (state) => expect(state.loadingCount).to.be.false
          );
        expect(abortController?.signal.aborted).to.be.true;
        expect(store.state.status).to.equal(status);
        expect(store.state.docs).to.equal(docs);
        expect(store.state.end).to.equal(25);
        expect(store.state.loadingMore).to.equal(0);
        expect(store.state.error).to.be.null;
        expect(store.state.count).to.equal(1000);
        expect(store.state.abortController).to.be.null;
      });

      for (const [limit, batchSize] of [
        [26, 25],
        [50, 25],
        [75, 38],
        [100, 50],
      ]) {
        it(`loads a ${limit}-row page progressively with a driver batch of ${batchSize}`, async function () {
          mockQueryBar.getLastAppliedQuery.returns({
            limit,
            project: { i: 1 },
          });
          const cursor = sinon.spy(dataService, 'findCursor');
          const publish = sinon.spy(store, 'publishBatch');
          await store.getPage(0);
          expect(cursor.firstCall.args[2]?.batchSize).to.equal(batchSize);
          expect(publish).to.have.been.calledTwice;
          expect(publish.firstCall.args[0].docs).to.have.length(25);
          expect(publish.firstCall.args[0].remaining).to.equal(limit - 25);
          expect(store.state.docs).to.have.length(limit);
          expect(store.state.loadingMore).to.equal(0);
        });
      }

      it('publishes a small projected page only once', async function () {
        const cursor = sinon.spy(dataService, 'findCursor');
        const publish = sinon.spy(store, 'publishBatch');
        await store.getPage(1);
        expect(cursor.firstCall.args[2]?.batchSize).to.equal(50);
        expect(publish).to.have.been.calledOnce;
        expect(store.state.docs).to.have.length(100);
        expect(store.state.loadingMore).to.equal(0);
      });

      it('settles a cancelled refresh before a pending cursor reply', async function () {
        const started = Promise.withResolvers<void>();
        const reply = Promise.withResolvers<void>();
        const closed = Promise.withResolvers<void>();
        sinon.stub(dataService, 'findCursor').callsFake(async function* () {
          try {
            started.resolve();
            await reply.promise;
            yield { i: 1 };
          } finally {
            closed.resolve();
          }
        });
        const request = store.refreshDocuments();
        await started.promise;
        store.cancelOperation();
        try {
          await request;
        } finally {
          reply.resolve();
        }
        await closed.promise;
        expect(store.state.status).to.equal('error');
        expect(store.state.docs ?? []).to.be.empty;
      });

      for (const operation of ['page', 'refresh']) {
        it(
          'keeps a draft after a late ' +
            operation +
            ' error and gates Bulk until reload',
          async function () {
            const reply = Promise.withResolvers<void>();
            const cursor = sinon.stub(dataService, 'findCursor');
            cursor.onFirstCall().callsFake(async function* () {
              for (let i = 0; i < 25; i++) {
                const doc = { _id: i, i };
                yield operation === 'page'
                  ? doc
                  : { __doc: doc, __size: 140000 };
              }
              await reply.promise;
              throw Object.assign(new Error('getMore interrupted'), {
                name: 'MongoServerError',
              });
            });
            cursor.onSecondCall().callsFake(async function* () {
              yield { __doc: { _id: 1, i: 1 }, __size: 10 };
            });
            const first = waitForState(store, (state) =>
              expect(state.loadingMore).to.equal(75)
            );
            const request =
              operation === 'page'
                ? store.getPage(1)
                : store.refreshDocuments();
            await first;
            const { docs, resultId, table, status } = store.state;
            const doc = docs?.[0];
            if (!doc) throw new Error('Missing first row');
            doc.startEditing();
            doc.get('i')?.edit(new Int32(77));
            reply.resolve();
            await request;
            expect(cursor).to.have.been.calledOnce;
            expect(store.state.docs).to.equal(docs);
            expect(store.state.resultId).to.equal(resultId);
            expect(store.state.table).to.equal(table);
            expect(store.state.status).to.equal(status);
            expect(store.state.error).to.be.null;
            expect(store.state.loadingMore).to.equal(0);
            expect(doc.editing).to.be.true;
            expect(Number(doc.get('i')?.currentValue)).to.equal(77);
            expect(store.state.incompleteResult).to.be.true;
            await store.openBulkUpdateModal();
            store.openBulkDeleteDialog();
            expect(store.state.bulkUpdate.isOpen).to.be.false;
            expect(store.state.bulkDelete.status).to.equal('closed');
            doc.cancel();
            await store.refreshDocuments();
            expect(store.state.incompleteResult).to.be.false;
            expect(store.getBulkQuery()).to.exist;
          }
        );
      }

      it('retries without $bsonSize when the initial projection fails', async function () {
        const cursor = sinon.stub(dataService, 'findCursor');
        cursor.onFirstCall().callsFake(async function* () {
          await delay(0);
          throw Object.assign(new Error('unsupported'), {
            name: 'MongoServerError',
          });
        });
        cursor.onSecondCall().callsFake(async function* () {
          await delay(0);
          for (let i = 0; i < 30; i++) yield { i };
        });
        await store.getPage(1);
        expect(cursor).to.have.been.calledTwice;
        expect(cursor.firstCall.args[2]?.projection).to.have.property('__size');
        expect(cursor.secondCall.args[2]?.projection).to.equal(undefined);
        expect(store.state.docs).to.have.length(30);
        expect(store.state.end).to.equal(130);
      });
    });

    it('does nothing for negative page numbers', async function () {
      await store.getPage(-1);
      expect(findSpy.called).to.be.false;
    });

    it('does nothing if documents are already being fetched', async function () {
      store.state.status = 'fetching';
      await store.getPage(1);
      expect(findSpy.called).to.be.false;
    });

    it('does nothing if the page being requested is past the end', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ limit: 25 });
      await store.getPage(1); // there is only one page of 25
      expect(findSpy.called).to.be.false;
    });

    it('does not ask for documents past the end', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ limit: 26 });
      await store.getPage(1); // there is only one page of 25
      expect(findSpy.called).to.be.true;
      const opts = findSpy.args[0][2];
      // the second page should only have 1 due to the limit
      expect(opts.limit).to.equal(1);
    });

    it('sets status fetchedPagination if it succeeds with no filter', async function () {
      await store.getPage(1); // there is only one page of 25
      expect(findSpy.called).to.be.true;
      expect(store.state.status).to.equal('fetchedPagination');
    });

    it('sets status fetchedPagination if it succeeds with a filter', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ filter: { i: { $gt: 1 } } });
      await store.getPage(1); // there is only one page of 25
      expect(findSpy.called).to.be.true;
      expect(store.state.status).to.equal('fetchedPagination');
    });

    it('sets status error if it fails', async function () {
      // remove the spy and replace it with a stub
      findSpy.restore();
      const findStub = sinon
        .stub(store.dataService, 'find')
        .rejects(new Error('This is a fake error.'));

      expect(store.state.abortController).to.be.null;

      const promise = store.getPage(1);
      expect(store.state.abortController).to.not.be.null;

      await promise;
      expect(store.state.error).to.have.property(
        'message',
        'This is a fake error.'
      );

      expect(findStub.called).to.be.true;
    });

    it('allows the operation to be cancelled', async function () {
      expect(store.state.abortController).to.be.null;

      const promise = store.getPage(1);
      expect(store.state.abortController).to.not.be.null;

      store.cancelOperation();
      expect(store.state.abortController).to.be.null;

      await promise;
      expect(store.state.error).to.have.property(
        'message',
        'This operation was aborted'
      );

      expect(findSpy.called).to.be.true;
    });
  });

  describe.skip('default query for view with own sort order', function () {
    let store: CrudStore;

    beforeEach(async function () {
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
      await dataService.insertMany('compass-crud.test', [
        { _id: '001', cat: 'nori' },
        { _id: '002', cat: 'chashu' },
        { _id: '003', cat: 'amy' },
        { _id: '004', cat: 'pia' },
      ]);
      await dataService.createView(
        'testview',
        'compass-crud.test',
        [{ $sort: { cat: 1 } }],
        {}
      );
    });

    afterEach(async function () {
      await dataService.deleteMany('compass-crud.test', {});
      await dataService.dropCollection('compass-crud.testview');
    });

    it('returns documents in view order', async function () {
      const listener = waitForState(store, (state) => {
        expect(state.docs).to.have.lengthOf(4);
        expect(state.docs!.map((doc) => doc.generateObject())).to.deep.equal([
          { _id: '003', cat: 'amy' },
          { _id: '002', cat: 'chashu' },
          { _id: '001', cat: 'nori' },
          { _id: '004', cat: 'pia' },
        ]);
      });

      void store.refreshDocuments();

      await listener;
    });
  });

  describe('#findAndModifyWithFLEFallback', function () {
    let dataServiceStub: DataService;
    let findFake: sinon.SinonStub;
    let findOneAndReplaceFake: sinon.SinonStub;
    let findOneAndUpdateFake: sinon.SinonStub;
    let updateOneFake: sinon.SinonStub;
    let replaceOneFake: sinon.SinonStub;

    const updatedDocument = { _id: 1234, name: 'document_12345' };

    beforeEach(function () {
      findFake = sinon.stub();
      findOneAndReplaceFake = sinon.stub();
      findOneAndUpdateFake = sinon.stub();
      updateOneFake = sinon.stub();
      replaceOneFake = sinon.stub();
      dataServiceStub = {
        find: findFake,
        findOneAndReplace: findOneAndReplaceFake,
        findOneAndUpdate: findOneAndUpdateFake,
        updateOne: updateOneFake,
        replaceOne: replaceOneFake,
      } as unknown as DataService;
    });

    afterEach(function () {
      sinon.restore();
    });

    it('does the original findOneAndUpdate operation and nothing more if it succeeds', async function () {
      findFake.callsFake(() => Promise.resolve([]));
      findOneAndReplaceFake.resolves({});
      findOneAndUpdateFake.resolves(updatedDocument);
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'update'
      );
      expect(error).to.equal(undefined);
      expect(d).to.equal(updatedDocument);
      expect(findOneAndReplaceFake).to.have.callCount(0);
      expect(findOneAndUpdateFake).to.have.callCount(1);
      expect(findOneAndUpdateFake.firstCall.args[0]).to.equal(
        'compass-crud.test'
      );
      expect(findOneAndUpdateFake.firstCall.args[1]).to.deep.equal({
        _id: 1234,
      });
      expect(findOneAndUpdateFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
      expect(findOneAndUpdateFake.firstCall.args[3]).to.deep.equal({
        returnDocument: 'after',
        promoteValues: false,
      });
    });

    it('does the original findOneAndReplace operation and nothing more if it succeeds', async function () {
      findFake.callsFake(() => Promise.resolve([]));
      findOneAndReplaceFake.resolves(updatedDocument);
      findOneAndUpdateFake.resolves({});
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'replace'
      );
      expect(error).to.equal(undefined);
      expect(d).to.equal(updatedDocument);
      expect(findOneAndUpdateFake).to.have.callCount(0);
      expect(findOneAndReplaceFake).to.have.callCount(1);
      expect(findOneAndReplaceFake.firstCall.args[0]).to.equal(
        'compass-crud.test'
      );
      expect(findOneAndReplaceFake.firstCall.args[1]).to.deep.equal({
        _id: 1234,
      });
      expect(findOneAndReplaceFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
      expect(findOneAndReplaceFake.firstCall.args[3]).to.deep.equal({
        returnDocument: 'after',
        promoteValues: false,
      });
    });

    it('does the original findOneAndUpdate operation and nothing more if it fails with a non-FLE error', async function () {
      const err = new Error('failed');
      findFake.callsFake(() => Promise.resolve([]));
      findOneAndReplaceFake.resolves({});
      findOneAndUpdateFake.rejects(err);
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'update'
      );
      expect(error).to.equal(err);
      expect(d).to.equal(undefined);
      expect(findOneAndUpdateFake).to.have.callCount(1);
      expect(findOneAndUpdateFake.firstCall.args[0]).to.equal(
        'compass-crud.test'
      );
      expect(findOneAndUpdateFake.firstCall.args[1]).to.deep.equal({
        _id: 1234,
      });
      expect(findOneAndUpdateFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
      expect(findOneAndUpdateFake.firstCall.args[3]).to.deep.equal({
        returnDocument: 'after',
        promoteValues: false,
      });
    });

    for (const type of ['update', 'replace'] as const) {
      it(`reports a conflict when the ${type} fallback matches nothing`, async function () {
        const err = Object.assign(new Error('failed'), { code: 6371402 });
        findOneAndUpdateFake.rejects(err);
        findOneAndReplaceFake.rejects(err);
        const result = { acknowledged: true, matchedCount: 0 };
        updateOneFake.resolves(result);
        replaceOneFake.resolves(result);
        findFake.resolves([updatedDocument]);
        expect(
          await findAndModifyWithFLEFallback(
            dataServiceStub,
            'compass-crud.test',
            { _id: 1234 },
            { name: 'mine' },
            type
          )
        ).to.deep.equal([undefined, undefined]);
        expect(findFake).not.to.have.been.called;
      });
    }

    it('does not call an unconfirmed fallback saved', async function () {
      findOneAndUpdateFake.rejects(
        Object.assign(new Error('failed'), { code: 6371402 })
      );
      updateOneFake.resolves({ acknowledged: false, matchedCount: 0 });
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'mine' },
        'update'
      );
      expect(error?.message).to.match(/did not confirm/);
      expect(d).to.equal(undefined);
      expect(findFake).not.to.have.been.called;
    });

    it('does updateOne with FLE returnDocument: "after"', async function () {
      const err = Object.assign(new Error('failed'), { code: 6371402 });
      findFake.callsFake(() => Promise.resolve([updatedDocument]));
      findOneAndReplaceFake.resolves({});
      findOneAndUpdateFake.onCall(0).rejects(err);
      updateOneFake.onCall(0).resolves({ acknowledged: true, matchedCount: 1 });
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'update'
      );
      expect(error).to.equal(undefined);
      expect(d).to.deep.equal(updatedDocument);
      expect(findOneAndUpdateFake).to.have.callCount(1);

      expect(findOneAndUpdateFake.firstCall.args[0]).to.equal(
        'compass-crud.test'
      );
      expect(findOneAndUpdateFake.firstCall.args[1]).to.deep.equal({
        _id: 1234,
      });
      expect(findOneAndUpdateFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
      expect(findOneAndUpdateFake.firstCall.args[3]).to.deep.equal({
        returnDocument: 'after',
        promoteValues: false,
      });

      expect(updateOneFake.firstCall.args[0]).to.equal('compass-crud.test');
      expect(updateOneFake.firstCall.args[1]).to.deep.equal({
        _id: 1234,
      });
      expect(updateOneFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });

      expect(findFake).to.have.callCount(1);
      expect(findFake.firstCall.args[0]).to.equal('compass-crud.test');
      expect(findFake.firstCall.args[1]).to.deep.equal({ _id: 1234 });
      expect(findFake.firstCall.args[2]).to.deep.equal({
        promoteValues: false,
      });
    });

    it('returns the original error if the fallback find operation fails', async function () {
      const err = Object.assign(new Error('failed'), { code: 6371402 });
      findFake.yields(new Error('find failed'));
      findOneAndReplaceFake.resolves({});
      findOneAndUpdateFake.onCall(0).rejects(err);
      updateOneFake.onCall(0).resolves({ acknowledged: true, matchedCount: 1 });
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'update'
      );
      expect(error).to.equal(err);
      expect(d).to.equal(undefined);
      expect(findOneAndUpdateFake).to.have.callCount(1);
      expect(updateOneFake).to.have.callCount(1);
      expect(findFake).to.have.callCount(1);
    });

    it('calls updateOne if findOneAndUpdate returns the ShardKeyNotFound error', async function () {
      const err = Object.assign(
        new Error('Query for sharded findAndModify must contain the shard key'),
        { codeName: 'ShardKeyNotFound' }
      );
      findFake.callsFake(() => Promise.resolve([updatedDocument]));
      findOneAndReplaceFake.resolves({});
      findOneAndUpdateFake.rejects(err);
      updateOneFake.resolves({ acknowledged: true, matchedCount: 1 });
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'update'
      );
      expect(error).to.equal(undefined);
      expect(d).to.equal(updatedDocument);
      expect(findOneAndUpdateFake).to.have.callCount(1);
      expect(updateOneFake).to.have.callCount(1);
      expect(updateOneFake.firstCall.args[0]).to.equal('compass-crud.test');
      expect(updateOneFake.firstCall.args[1]).to.deep.equal({ _id: 1234 });
      expect(updateOneFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
    });

    it('calls replaceOne if findOneAndReplace returns the ShardKeyNotFound error', async function () {
      const err = Object.assign(
        new Error('Query for sharded findAndModify must contain the shard key'),
        { codeName: 'ShardKeyNotFound' }
      );
      findFake.callsFake(() => Promise.resolve([updatedDocument]));
      findOneAndReplaceFake.rejects(err);
      findOneAndUpdateFake.resolves({});
      replaceOneFake.resolves({ acknowledged: true, matchedCount: 1 });
      const [error, d] = await findAndModifyWithFLEFallback(
        dataServiceStub,
        'compass-crud.test',
        { _id: 1234 },
        { name: 'document_12345' },
        'replace'
      );
      expect(error).to.equal(undefined);
      expect(d).to.equal(updatedDocument);
      expect(findOneAndReplaceFake).to.have.callCount(1);
      expect(replaceOneFake).to.have.callCount(1);
      expect(replaceOneFake.firstCall.args[0]).to.equal('compass-crud.test');
      expect(replaceOneFake.firstCall.args[1]).to.deep.equal({ _id: 1234 });
      expect(replaceOneFake.firstCall.args[2]).to.deep.equal({
        name: 'document_12345',
      });
    });
  });

  describe('fetchDocuments', function () {
    const track = createNoopTrack();
    let findResult: unknown[] = [];
    let csfleMode = 'disabled';
    let find = sinon.stub().callsFake(() => {
      return Promise.resolve(findResult);
    });
    const dataService = {
      get find() {
        return find;
      },
      getCSFLEMode() {
        return csfleMode;
      },
    } as unknown as DataService;
    class MongoServerError extends Error {
      name = 'MongoServerError';
    }

    afterEach(function () {
      csfleMode = 'disabled';
      findResult = [];
      find = sinon.stub().callsFake(() => {
        return Promise.resolve(findResult);
      });
      find.resetHistory();
    });

    it('skips UUID traversal without telemetry', async function () {
      const walk = sinon.spy(HadronDocument.prototype, 'findUUIDs');
      try {
        findResult = [{ nested: [new Binary(Buffer.alloc(16), 3)] }];
        await fetchDocuments(
          dataService,
          undefined,
          '5.0.0',
          false,
          'test.test',
          {}
        );
        expect(walk).not.to.have.been.called;
      } finally {
        walk.restore();
      }
    });

    it('preserves UUID telemetry without materializing lazy elements', async function () {
      const record = sinon.spy();
      const source = {
        first: new Binary(Buffer.alloc(16), 3),
        nested: [
          new Binary(Buffer.alloc(16), 3),
          new Binary(Buffer.alloc(16), 4),
        ],
      };
      const materialized = new HadronDocument(source);
      materialized.get('nested')?.get('0');
      findResult = [source];
      const [doc] = await fetchDocuments(
        dataService,
        record,
        '5.0.0',
        false,
        'test.test',
        {}
      );
      expect(record).to.have.been.calledWith('UUID Encountered', {
        subtype: 3,
        count: 2,
      });
      expect(doc.findUUIDs()).to.deep.equal(materialized.findUUIDs());
      expect(doc.elements.untouchedSource).to.equal(findResult[0]);
    });

    it('should call find with $bsonSize projection when mongodb version is >= 4.4, not connected to ADF and csfle is disabled', async function () {
      await fetchDocuments(dataService, track, '5.0.0', false, 'test.test', {});
      expect(find).to.have.been.calledOnce;
      expect(find.getCall(0))
        .to.have.nested.property('args.2.projection')
        .deep.eq({ _id: 0, __doc: '$$ROOT', __size: { $bsonSize: '$$ROOT' } });
    });

    it('should return hadron documents with size set if $bsonSize projection is supported', async function () {
      findResult = [{ __size: new Int32(42), __doc: { _id: 1 } }];
      const docs = await fetchDocuments(
        dataService,
        track,
        '5.0.0',
        false,
        'test.test',
        {}
      );
      expect(docs[0]).to.be.instanceOf(HadronDocument);
      expect(docs[0]).to.have.property('size', 42);
      expect(docs[0].getId()).to.have.property('value', 1);
    });

    it('should NOT call find with $bsonSize projection when mongodb version is < 4.4', async function () {
      await fetchDocuments(dataService, track, '4.0.0', false, 'test.test', {});
      expect(find).to.have.been.calledOnce;
      expect(find.getCall(0)).to.have.nested.property(
        'args.2.projection',
        undefined
      );
    });

    it('should NOT call find with $bsonSize projection when connected to ADF', async function () {
      await fetchDocuments(dataService, track, '5.0.0', true, 'test.test', {});
      expect(find).to.have.been.calledOnce;
      expect(find.getCall(0)).to.have.nested.property(
        'args.2.projection',
        undefined
      );
    });

    it('should NOT call find with $bsonSize projection when csfle is enabled', async function () {
      csfleMode = 'enabled';
      await fetchDocuments(dataService, track, '5.0.0', false, 'test.test', {});
      expect(find).to.have.been.calledOnce;
      expect(find.getCall(0)).to.have.nested.property(
        'args.2.projection',
        undefined
      );
    });

    it('should keep user fields when provided', async function () {
      await fetchDocuments(
        dataService,
        track,
        '5.0.0',
        false,
        'test.test',
        {},
        {
          projection: { _id: 1, pineapple: 1 },
          hint: 'pineapple',
          limit: 10,
          skip: 7,
          sort: { pineapple: 1 },
        }
      );
      expect(find).to.have.been.calledOnce;
      expect(find.getCall(0))
        .to.have.nested.property('args.2.projection')
        .deep.eq({ _id: 1, pineapple: 1 });
      expect(find.getCall(0)).to.have.nested.property('args.2.limit').eq(10);
      expect(find.getCall(0)).to.have.nested.property('args.2.skip').eq(7);
      expect(find.getCall(0))
        .to.have.nested.property('args.2.sort')
        .deep.eq({ pineapple: 1 });
      expect(find.getCall(0))
        .to.have.nested.property('args.2.hint')
        .eq('pineapple');
    });

    it('should retry find operation if failed with server error when applying custom projection', async function () {
      find = sinon
        .stub()
        .onFirstCall()
        .rejects(new MongoServerError('Failed'))
        .onSecondCall()
        .resolves([{ _id: 1 }]);

      const docs = await fetchDocuments(
        dataService,
        track,
        '5.0.0',
        false,
        'test.test',
        {}
      );

      expect(find).to.have.been.calledTwice;
      expect(find.getCall(0))
        .to.have.nested.property('args.2.projection')
        .deep.eq({ _id: 0, __doc: '$$ROOT', __size: { $bsonSize: '$$ROOT' } });
      expect(find.getCall(1)).to.have.nested.property('args.2', undefined);

      expect(docs[0]).to.be.instanceOf(HadronDocument);
      expect(docs[0].getId()).to.have.property('value', 1);
    });

    it('should NOT retry find operation if it failed for any other reason', async function () {
      find = sinon.stub().rejects(new TypeError('🤷‍♂️'));

      try {
        await fetchDocuments(
          dataService,
          track,
          '5.0.0',
          false,
          'test.test',
          {}
        );
        expect.fail('Expected fetchDocuments to fail with error');
      } catch (err) {
        expect(find).to.have.been.calledOnce;
        expect(err).to.be.instanceOf(TypeError);
      }
    });

    it("should NOT retry find operation even for server errors if bsonSize projection wasn't applied", async function () {
      find = sinon.stub().rejects(new MongoServerError('Nope'));

      try {
        await fetchDocuments(
          dataService,
          track,
          '3.0.0',
          true,
          'test.test',
          {}
        );
        expect.fail('Expected fetchDocuments to fail with error');
      } catch (err) {
        expect(find).to.have.been.calledOnce;
        expect(err).to.be.instanceOf(MongoServerError);
      }
    });
  });

  describe('saveUpdateQuery', function () {
    let favoriteQueriesStorage: ReturnType<
      typeof compassFavoriteQueryStorageAccess.getStorage
    >;
    let saveQueryStub: sinon.SinonStub;
    let store: CrudStore;

    beforeEach(function () {
      favoriteQueriesStorage = compassFavoriteQueryStorageAccess.getStorage();
      saveQueryStub = sinon.stub().resolves();
      favoriteQueriesStorage.saveQuery = saveQueryStub;
      instance.topologyDescription.type = 'Single';
      const plugin = activatePlugin(
        {
          namespace: 'compass-crud.testview',
        },
        {
          favoriteQueryStorageAccess: {
            getStorage() {
              return favoriteQueriesStorage;
            },
          },
        }
      );
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    it('should save the query once is submitted to save', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ filter: { field: 1 } });
      await store.refreshDocuments();
      await store.openBulkUpdateModal();
      await store.updateBulkUpdatePreview('{ $set: { anotherField: 2 } }');
      await store.saveUpdateQuery('my-query');

      expect(saveQueryStub).to.have.been.calledWith({
        _name: 'my-query',
        _ns: 'compass-crud.testview',
        filter: {
          field: 1,
        },
        update: {
          $set: { anotherField: 2 },
        },
      });
    });
  });

  describe('updateBulkUpdatePreview', function () {
    context('with isUpdatePreviewSupported=false', function () {
      let previewUpdateStub: sinon.SinonStub;
      let store: CrudStore;

      beforeEach(async function () {
        previewUpdateStub = sinon.stub().resolves({
          changes: [
            {
              before: {},
              after: {},
            },
          ],
        });
        dataService.previewUpdate = previewUpdateStub;
        instance.topologyDescription.type = 'Single';

        const plugin = activatePlugin({ namespace: 'compass-crud.testview' });
        store = plugin.store;
        deactivate = () => plugin.deactivate();
        mockQueryBar.getLastAppliedQuery.returns({ filter: { field: 1 } });
        await store.refreshDocuments();
      });

      it('never calls dataService.previewUpdate()', async function () {
        void store.openBulkUpdateModal();
        await store.updateBulkUpdatePreview('{ $set: { anotherField: 2 } }');

        expect(previewUpdateStub.called).to.be.false;

        expect(store.state.bulkUpdate).to.deep.equal({
          isOpen: true,
          query: { filter: { field: 1 } },
          affected: store.state.bulkUpdate.affected,
          preview: {
            changes: [],
          },
          previewAbortController: undefined,
          isValidating: false,
          serverError: undefined,
          syntaxError: undefined,
          updateText: '{ $set: { anotherField: 2 } }',
        });
      });

      it('resets syntaxError when there is no syntax error', async function () {
        void store.openBulkUpdateModal();
        await store.updateBulkUpdatePreview('{ $set: { anotherField:  } }'); // syntax error

        expect(previewUpdateStub.called).to.be.false;

        expect(store.state.bulkUpdate.syntaxError?.name).to.equal(
          'SyntaxError'
        );
        expect(store.state.bulkUpdate.syntaxError?.message).to.equal(
          'Unexpected token (1:25) in { $set: { anotherField:  } }'
        );

        await store.updateBulkUpdatePreview('{ $set: { anotherField: 2 } }');

        expect(previewUpdateStub.called).to.be.false;

        expect(store.state.bulkUpdate).to.deep.equal({
          isOpen: true,
          query: { filter: { field: 1 } },
          affected: store.state.bulkUpdate.affected,
          preview: {
            changes: [],
          },
          previewAbortController: undefined,
          isValidating: false,
          serverError: undefined,
          syntaxError: undefined,
          updateText: '{ $set: { anotherField: 2 } }',
        });
      });

      it('stores the new text immediately and ignores stale validation results', async function () {
        await store.openBulkUpdateModal();

        const stale = store.updateBulkUpdatePreview('{ $set: { a:  } }');
        expect(store.state.bulkUpdate.updateText).to.equal('{ $set: { a:  } }');
        expect(store.state.bulkUpdate.isValidating).to.equal(true);

        const latest = store.updateBulkUpdatePreview('{ $set: { b: 1 } }');
        await Promise.all([stale, latest]);

        expect(store.state.bulkUpdate.updateText).to.equal(
          '{ $set: { b: 1 } }'
        );
        expect(store.state.bulkUpdate.syntaxError).to.not.exist;
        expect(store.state.bulkUpdate.isValidating).to.equal(false);
      });

      it('does not run the update while validation is pending', async function () {
        const updateManyStub = sinon.stub().resolves();
        dataService.updateMany = updateManyStub;
        await store.openBulkUpdateModal();

        const pending = store.updateBulkUpdatePreview('{ $set: { b: 1 } }');
        await store.runBulkUpdate();
        await pending;

        expect(updateManyStub.called).to.be.false;
      });
    });

    context('with isUpdatePreviewSupported=true', function () {
      let previewUpdateStub: sinon.SinonStub;
      let store: CrudStore;

      beforeEach(async function () {
        previewUpdateStub = sinon.stub().resolves({
          changes: [
            {
              before: {},
              after: {},
            },
          ],
        });
        dataService.previewUpdate = previewUpdateStub;
        instance.topologyDescription.type = 'Unknown'; // anything not 'Single'
        const plugin = activatePlugin({ namespace: 'compass-crud.testview' });
        store = plugin.store;
        deactivate = () => plugin.deactivate();
        mockQueryBar.getLastAppliedQuery.returns({ filter: { field: 1 } });
        await store.refreshDocuments();
      });

      it('calls dataService.previewUpdate()', async function () {
        await store.openBulkUpdateModal();
        await store.updateBulkUpdatePreview('{ $set: { anotherField: 2 } }');

        // why two? because it also gets called when the dialog opens
        expect(previewUpdateStub.callCount).to.equal(2);

        expect(store.state.bulkUpdate).to.deep.equal({
          isOpen: true,
          query: { filter: { field: 1 } },
          affected: store.state.bulkUpdate.affected,
          preview: {
            changes: [
              {
                before: {},
                after: {},
              },
            ],
          },
          previewAbortController: undefined,
          isValidating: false,
          serverError: undefined,
          syntaxError: undefined,
          updateText: '{ $set: { anotherField: 2 } }',
        });
      });
    });
  });

  describe('saveRecentQueryQuery', function () {
    let recentQueriesStorage: ReturnType<
      typeof compassRecentQueryStorageAccess.getStorage
    >;
    let saveQueryStub: sinon.SinonStub;
    let store: CrudStore;

    beforeEach(function () {
      recentQueriesStorage = compassRecentQueryStorageAccess.getStorage();
      saveQueryStub = sinon.stub().resolves();
      recentQueriesStorage.saveQuery = saveQueryStub;
      instance.topologyDescription.type = 'Single';

      const plugin = activatePlugin(
        { namespace: 'compass-crud.testview' },
        {
          recentQueryStorageAccess: {
            getStorage() {
              return recentQueriesStorage;
            },
          },
        }
      );
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    it('should save the query once is run', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ filter: { field: 1 } });
      await store.refreshDocuments();
      await store.openBulkUpdateModal();
      await store.updateBulkUpdatePreview('{ $set: { anotherField: 2 } }');
      await store.runBulkUpdate();

      expect(saveQueryStub).to.have.been.calledWith({
        _ns: 'compass-crud.testview',
        filter: {
          field: 1,
        },
        update: {
          $set: { anotherField: 2 },
        },
      });
    });
  });

  describe('#updateMaxDocumentsPerPage', function () {
    let store: CrudStore;
    let fakeLocalStorage: sinon.SinonStub;
    let fakeGetItem: (key: string) => string | null;
    let fakeSetItem: (key: string, value: string) => void;

    beforeEach(function () {
      const localStorageValues: Record<string, string> = Object.create(null);
      fakeGetItem = sinon.fake((key: string) => {
        return localStorageValues[key];
      });
      fakeSetItem = sinon.fake((key: string, value: any) => {
        localStorageValues[key] = value.toString();
      });

      fakeLocalStorage = sinon.stub(global, 'localStorage').value({
        getItem: fakeGetItem,
        setItem: fakeSetItem,
      });
      const plugin = activatePlugin();
      store = plugin.store;
      deactivate = () => plugin.deactivate();
    });

    afterEach(function () {
      fakeLocalStorage.restore();
    });

    for (const size of [250, 500]) {
      it(`clamps a saved page size of ${size} to 100 on load`, function () {
        fakeSetItem(MAX_DOCS_PER_PAGE_STORAGE_KEY, String(size));
        deactivate?.();
        const plugin = activatePlugin();
        deactivate = plugin.deactivate;
        expect(plugin.store.state.docsPerPage).to.equal(100);
      });
    }

    it('caps page size updates before storing the preference', function () {
      sinon.stub(store, 'refreshDocuments').resolves();
      store.updateMaxDocumentsPerPage(500);
      expect(store.state.docsPerPage).to.equal(100);
      expect(fakeGetItem(MAX_DOCS_PER_PAGE_STORAGE_KEY)).to.equal('100');
    });

    it('should update the number of documents per page in the state and in localStorage', async function () {
      let listener = waitForState(store, (state) => {
        expect(state).to.have.property('docsPerPage', 50);
        expect(fakeGetItem(MAX_DOCS_PER_PAGE_STORAGE_KEY)).to.equal('50');
      });
      store.updateMaxDocumentsPerPage(50);
      await listener;

      listener = waitForState(store, (state) => {
        expect(state).to.have.property('docsPerPage', 75);
        expect(fakeGetItem(MAX_DOCS_PER_PAGE_STORAGE_KEY)).to.equal('75');
      });
      store.updateMaxDocumentsPerPage(75);
      await listener;
    });

    it('should trigger refresh of documents when documents per page changes', function () {
      const refreshSpy = sinon.spy(store, 'refreshDocuments');
      store.updateMaxDocumentsPerPage(50);
      // calling it twice with the same count but the refresh should be
      // triggered only once
      store.updateMaxDocumentsPerPage(50);
      expect(refreshSpy).to.be.calledOnce;
    });
  });
});
