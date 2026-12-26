import util from 'node:util';
import type { EventEmitter } from 'node:events';
import { once } from 'node:events';
import React from 'react';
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
import {
  Int32,
  Long,
  Double,
  Decimal128,
  ObjectId,
  Binary,
  BSONRegExp,
  BSONSymbol,
  calculateObjectSize,
  serialize,
} from 'bson';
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
  setProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { QueryBar, useQueryBarQuery } from '@mongodb-js/compass-query-bar';
import { setCodemirrorEditorValue } from '@mongodb-js/compass-editor';
import { ConfirmationModalArea } from '@mongodb-js/compass-components';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import {
  createDefaultConnectionInfo,
  render,
  renderWithConnections,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@mongodb-js/testing-library-compass';
import { renderWithQueryBar } from '../../test/render-with-query-bar';
import { editCell, useTableViewport } from '../../test/document-table-helper';
import DocumentList from '../components/document-list';
import { setChosenFields } from '../utils/chosen-fields';
import type { TableHeaderType } from './grid-store';
import {
  findAndModifyWithFLEFallback,
  fetchDocuments,
  activateDocumentsPlugin as _activate,
  MAX_DOCS_PER_PAGE_STORAGE_KEY,
  DOCUMENT_VIEW_STORAGE_KEY,
  parseInsertDocument,
  parseInsertDocumentArray,
  parseShellBSON,
} from './crud-store';
import type {
  CrudStore,
  CrudStoreOptions,
  DocumentsPluginServices,
  InsertDocumentView,
} from './crud-store';

function ParsedFilterObserver({
  report,
}: {
  report: (value: unknown) => void;
}) {
  const { filter } = useQueryBarQuery();
  React.useEffect(() => report(filter), [filter, report]);
  return null;
}

const TEST_CONNECTION_INFO = {
  ...createDefaultConnectionInfo(),
  title: 'Orders Production',
};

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
  registerLoadedDocuments: () => () => undefined,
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
  const connectionInfoRef: ConnectionInfoRef = {
    current: TEST_CONNECTION_INFO,
  };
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

  it('supplies loaded document types from the original server values', function () {
    const id = new ObjectId();
    let readLoadedDocuments: (() => Document[]) | undefined;
    const plugin = activatePlugin(
      {},
      {
        queryBar: {
          ...mockQueryBar,
          registerLoadedDocuments: (read) => {
            readLoadedDocuments = read;
            return () => {};
          },
        },
      }
    );
    deactivate = () => plugin.deactivate();
    const doc = new HadronDocument({ _id: 1, ref: id });
    plugin.store.setState({ docs: [doc] });
    doc.startEditing();
    const edited = new ObjectId();
    doc.get('ref')?.edit(edited);
    expect(doc.generateObject().ref).to.deep.equal(edited);
    expect(readLoadedDocuments?.()).to.deep.equal([{ _id: 1, ref: id }]);
    doc.cancel();
    expect(readLoadedDocuments?.()).to.deep.equal([{ _id: 1, ref: id }]);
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
        loadingCount: false,
        loadingMore: 0,
        collection: 'test',
        conditionBulkWriteBlocked: false,
        count: null,
        estimatedCount: undefined,
        canRetryCount: false,
        retryingCount: false,
        canRetryFind: false,
        queryTimeMS: undefined,
        queryIndex: undefined,
        queryCollectionScan: undefined,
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

    it('shows the Production target before replacing a conflicted document', async function () {
      const ns = 'compass-crud.test';
      const _id = new ObjectId();
      const original = { _id, note: 'original' };
      const replacement = { _id, note: 'mine' };
      await dataService.insertOne(ns, { _id, note: 'changed' });
      renderWithConnections(React.createElement(ConfirmationModalArea));
      try {
        setProductionProtection(TEST_CONNECTION_INFO.id, true);
        const doc = new HadronDocument(original);
        await store.replaceDocument(doc, { replacement, force: false });
        expect(doc.updateBlockedReason).to.equal('conflict');
        const review = store.replaceDocument(doc, {
          replacement,
          force: false,
          review: true,
        });
        expect(
          await screen.findByText(
            `Production connection "Orders Production" · ${ns}`
          )
        ).to.be.visible;
        expect(screen.getByRole('button', { name: 'Replace document' })).to.be
          .visible;
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await review;
        expect(await dataService.find(ns, { _id })).to.deep.equal([
          { _id, note: 'changed' },
        ]);
      } finally {
        setProductionProtection(TEST_CONNECTION_INFO.id, false);
        await dataService.deleteOne(ns, { _id });
      }
    });

    for (const size of ['large', 'deep']) {
      it('saves an unchanged ' + size + ' replacement', async function () {
        let value: unknown = size === 'large' ? 'x'.repeat(8 * 1024 * 1024) : 1;
        if (size === 'deep') {
          for (let i = 0; i < 42; i++) value = { child: value };
        }
        const original = { _id: new ObjectId(), value };
        const read = sinon.stub(dataService, 'find').resolves([original]);
        const doc = new HadronDocument(original);
        const replacement = { ...original, changed: true };
        const write = sinon
          .stub(dataService, 'findOneAndReplace')
          .resolves(replacement);
        doc.startJSONEditing();
        await store.replaceDocument(doc, { replacement, force: false });
        if (size === 'large') {
          expect(read).to.have.been.calledOnce;
          expect(write.firstCall.args[1]).to.deep.equal({
            _id: { $eq: original._id },
          });
        } else {
          expect(read).not.to.have.been.called;
          expect(write.firstCall.args[1]).to.have.property('$and');
        }
        expect(doc.updateBlockedReason).to.be.undefined;
        expect(doc.writePending).to.be.false;
        expect(write).to.have.been.calledOnce;
      });
    }

    for (const concurrentChange of [
      undefined,
      { 'items.0.value': new Double(1) },
      { added: true },
    ]) {
      it(`guards a JSON replacement in one write (${
        JSON.stringify(concurrentChange) ?? 'unchanged'
      })`, async function () {
        const ns = 'compass-crud.test';
        const original = {
          _id: new ObjectId(),
          name: 'before',
          items: [{ value: new Int32(1) }],
        };
        await dataService.insertOne(ns, original);
        try {
          if (concurrentChange) {
            await dataService.updateOne(
              ns,
              { _id: original._id },
              { $set: concurrentChange }
            );
          }
          const read = sinon.spy(dataService, 'find');
          const write = sinon.spy(dataService, 'findOneAndReplace');
          const doc = new HadronDocument(original);
          await store.replaceDocument(doc, {
            replacement: { ...original, name: 'after' },
            force: false,
          });
          expect(write).to.have.been.calledOnce;
          expect(read.callCount).to.equal(concurrentChange ? 1 : 0);
          expect(doc.updateBlockedReason).to.equal(
            concurrentChange ? 'conflict' : undefined
          );
          if (concurrentChange) {
            sinon.assert.callOrder(write, read);
          }
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    for (const [place, original, reordered, edit] of [
      ['top level', { a: 'old' }, { '2024': 5 }, ['a']],
      ['nested', { a: 'old', map: { b: 1 } }, { 'map.7': 5 }, ['a']],
      [
        'list',
        { items: [{ b: 'old' }] },
        { 'items.0.7': 2 },
        ['items', 0, 'b'],
      ],
    ] as const) {
      describe(`with number-like field names (${place})`, function () {
        const ns = 'compass-crud.test';
        let source: Document;
        let _id: ObjectId;

        beforeEach(async function () {
          _id = new ObjectId();
          await dataService.insertOne(ns, { _id, ...original });
          await dataService.updateOne(ns, { _id }, { $set: reordered });
          source = await stored();
        });

        afterEach(async function () {
          await dataService.deleteOne(ns, { _id });
        });

        async function stored() {
          return (
            await dataService.find(ns, { _id }, { promoteValues: false })
          )[0];
        }

        it('saves a JSON replacement and still notices a change by others', async function () {
          const doc = new HadronDocument(source);
          const replacement = { ...source, note: 'mine' };
          await store.replaceDocument(doc, { replacement, force: false });
          expect(doc.updateBlockedReason).to.equal(undefined);
          expect(await stored()).to.deep.equal(replacement);

          const stale = new HadronDocument(source);
          await store.replaceDocument(stale, { replacement, force: false });
          expect(stale.updateBlockedReason).to.equal('conflict');
        });

        it('saves a field edit, and a list entry removal', async function () {
          const doc = new HadronDocument(source);
          doc.getChild([...edit])?.edit('new');
          await store.updateDocument(doc);
          expect(doc.updateBlockedReason).to.equal(undefined);
          expect(
            new HadronDocument(await stored()).getChild([...edit])?.currentValue
          ).to.equal('new');

          if (edit[0] !== 'items') return;
          const next = new HadronDocument(await stored());
          next.getChild(['items', 0, '7'])?.edit(new Int32(3));
          await store.updateDocument(next);
          expect((await stored()).items).to.deep.equal([
            { '7': new Int32(3), b: 'new' },
          ]);

          const removal = new HadronDocument(await stored());
          removal.getChild(['items', 0])?.remove();
          await store.updateDocument(removal);
          expect((await stored()).items).to.deep.equal([]);
        });

        it('saves after the review', async function () {
          const doc = new HadronDocument(source);
          await dataService.updateOne(ns, { _id }, { $set: { other: true } });
          const replacement = { ...source, note: 'mine' };
          await store.replaceDocument(doc, { replacement, force: false });
          expect(doc.updateBlockedReason).to.equal('conflict');
          render(React.createElement(ConfirmationModalArea));
          const review = store.replaceDocument(doc, {
            replacement,
            force: false,
            review: true,
          });
          fireEvent.click(
            await screen.findByRole('button', { name: 'Replace document' })
          );
          await review;
          expect(await stored()).to.deep.equal(replacement);
        });
      });
    }

    for (const note of ['note', 'note.with.dot']) {
      it(`keeps the shard key and the ${note} guard after comparing a list locally`, async function () {
        const ns = 'compass-crud.test';
        const _id = new ObjectId();
        await dataService.insertOne(ns, {
          _id,
          region: { '0': 'west', name: 'A' },
          items: [{ b: 'old' }],
          [note]: 'before',
        });
        try {
          await dataService.updateOne(
            ns,
            { _id },
            { $set: { 'items.0.7': 2 } }
          );
          const [original] = await dataService.find(
            ns,
            { _id },
            { promoteValues: false }
          );
          store.state.shardKeys = { region: 1 };
          const write = sinon.spy(dataService, 'findOneAndUpdate');
          const doc = new HadronDocument(original);
          doc.getChild(['items', 0])?.remove();
          doc.get(note)?.edit('after');
          await store.updateDocument(doc);
          expect(write).to.have.been.calledOnce;
          expect(write.firstCall.args[1]).to.deep.equal(
            note === 'note'
              ? { _id, region: original.region, note: 'before' }
              : {
                  _id,
                  region: { $eq: original.region },
                  $expr: {
                    $and: [
                      {
                        $eq: [
                          {
                            $getField: {
                              field: { $literal: note },
                              input: '$$ROOT',
                            },
                          },
                          { $literal: 'before' },
                        ],
                      },
                    ],
                  },
                }
          );
          const [saved] = await dataService.find(ns, { _id });
          expect(saved.items).to.deep.equal([]);
          expect(saved[note]).to.equal('after');
          expect(doc.writePending).to.be.false;
        } finally {
          await dataService.deleteOne(ns, { _id });
        }
      });
    }

    it('says why a document with number-like names in its _id cannot be saved or deleted', async function () {
      const ns = 'compass-crud.test';
      const _id = new Map<string, unknown>([
        ['b', 1],
        ['7', 2],
      ]);
      await dataService.insertOne(ns, { _id, a: 'old' });
      try {
        const [source] = await dataService.find(ns, { a: 'old' });
        const doc = new HadronDocument(source);
        const errors: string[] = [];
        for (const event of [
          DocumentEvents.UpdateError,
          DocumentEvents.RemoveError,
        ] as const) {
          doc.on(event, (error: Error) => errors.push(error.message));
        }
        doc.get('a')?.edit('new');
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal(undefined);
        await store.removeDocument(doc);
        expect(errors).to.have.length(2);
        for (const message of errors) {
          expect(message).to.include('number-like field names');
        }
      } finally {
        await dataService.deleteMany(ns, { a: 'old' });
      }
    });

    it('compares a long list before saving, including changes to a value’s BSON type', async function () {
      const ns = 'compass-crud.test';
      const items = Array.from({ length: 2000 }, (_, id) => ({
        id: new Int32(id),
        name: 'name',
      }));
      const original = { _id: new ObjectId(), items, note: 'old' };
      await dataService.insertOne(ns, original);
      const replace = sinon.spy(dataService, 'findOneAndReplace');
      const update = sinon.spy(dataService, 'findOneAndUpdate');
      const read = sinon.spy(dataService, 'find');
      try {
        const replacement = { ...original, note: 'new' };
        await store.replaceDocument(new HadronDocument(original), {
          replacement,
          force: false,
        });
        const doc = new HadronDocument(replacement);
        doc.getChild(['items', 0])?.remove();
        const { query } = doc.generateUpdateUnlessChangedInBackgroundQuery();
        await store.updateDocument(doc);
        expect(replace).to.have.been.calledOnce;
        expect(update).to.have.been.calledOnce;
        expect(read).to.have.been.calledTwice;
        expect(read.firstCall.calledBefore(replace.firstCall)).to.be.true;
        expect(read.secondCall.calledBefore(update.firstCall)).to.be.true;
        expect(replace.firstCall.args[1]).to.deep.equal({
          _id: { $eq: original._id },
          $and: [{ $expr: { $eq: ['$$ROOT', { $literal: original }] } }],
        });
        expect(update.firstCall.args[1]).to.deep.equal({
          ...query,
          $and: [
            { items: { $eq: items, $not: { $elemMatch: { $eq: items } } } },
          ],
        });
        expect(replace.firstCall.args[3]).to.have.property('maxTimeMS', 60_000);
        expect(update.firstCall.args[3]).to.have.property('maxTimeMS', 60_000);
        const [saved] = await dataService.find(ns, { _id: original._id });
        expect(saved.note).to.equal('new');
        expect(saved.items).to.have.length(1999);

        const stale = new HadronDocument(replacement);
        await store.replaceDocument(stale, { replacement, force: false });
        expect(stale.updateBlockedReason).to.equal('conflict');

        const [beforeTypeChange] = await dataService.find(
          ns,
          { _id: original._id },
          { promoteValues: false }
        );
        await dataService.updateOne(
          ns,
          { _id: original._id },
          { $set: { 'items.0.id': new Double(1) } }
        );
        const staleType = new HadronDocument(beforeTypeChange);
        await store.replaceDocument(staleType, {
          replacement: { ...beforeTypeChange, note: 'my new note' },
          force: false,
        });
        expect(staleType.updateBlockedReason).to.equal('conflict');
        const removal = new HadronDocument(beforeTypeChange);
        removal.getChild(['items', 1])?.remove();
        const failed = onceDocumentEvent(removal, DocumentEvents.UpdateError);
        await store.updateDocument(removal);
        expect((await failed)[0]).to.have.property(
          'message',
          'This list changed in the database. Reload the document and edit again.'
        );
        expect(replace).to.have.been.calledOnce;
        expect(update).to.have.been.calledOnce;
        expect(removal.writePending).to.be.false;
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    it('allows a longer write when the time limit for queries is longer', async function () {
      const limit = sinon
        .stub(store.preferences, 'getPreferences')
        .returns({ ...store.preferences.getPreferences(), maxTimeMS: 90_000 });
      const update = sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      try {
        const doc = new HadronDocument({ _id: 1, a: 'old' });
        doc.get('a')?.edit('new');
        await store.updateDocument(doc);
        expect(update.firstCall.args[3]).to.have.property('maxTimeMS', 90_000);
      } finally {
        limit.restore();
      }
    });

    for (const [name, expected] of [
      ['MongoServerError', 'Nothing was saved.'],
      ['MongoWriteConcernError', 'waiting for replication timed out'],
    ]) {
      it(`reports a stopped save (${name})`, async function () {
        const error = Object.assign(
          new Error('waiting for replication timed out'),
          { name, code: 50 }
        );
        sinon.stub(dataService, 'findOneAndUpdate').rejects(error);
        const doc = new HadronDocument({ _id: 1, a: 'old' });
        let message = '';
        doc.on(DocumentEvents.UpdateError, (error: Error) => {
          message = error.message;
        });
        doc.get('a')?.edit('new');
        await store.updateDocument(doc);
        expect(message).to.include(expected);
        expect(doc.writePending).to.equal(false);
      });
    }

    for (const shortened of [false, true]) {
      it(`appends without overwriting a changed list (${
        shortened ? 'shortened' : 'reordered'
      })`, async function () {
        const ns = 'compass-crud.test';
        const original = { _id: new ObjectId(), items: ['a', 'b'] };
        const current = shortened ? ['b'] : ['b', 'a'];
        await dataService.insertOne(ns, { ...original, items: current });
        try {
          const doc = new HadronDocument(original);
          doc.get('items')?.insertEnd(2, 'c');
          await store.updateDocument(doc);
          expect(doc.updateBlockedReason).to.equal(
            shortened ? 'conflict' : undefined
          );
          const [stored] = await dataService.find(
            ns,
            { _id: original._id },
            {}
          );
          expect(stored.items).to.deep.equal(
            shortened ? current : [...current, 'c']
          );
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    it('does not remove an array element if the rewrite would restore another element’s old BSON type', async function () {
      const ns = 'compass-crud.test';
      const original = { _id: new ObjectId(), items: ['a', new Int32(1)] };
      await dataService.insertOne(ns, {
        ...original,
        items: ['a', new Double(1)],
      });
      try {
        const doc = new HadronDocument(original);
        doc.getChild(['items', 0])?.remove();
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal('conflict');
        const [stored] = await dataService.find(
          ns,
          { _id: original._id },
          { promoteValues: false }
        );
        expect(stored.items).to.deep.equal(['a', new Double(1)]);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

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

    for (const mismatch of [
      {
        field: 'object parent disappeared',
        original: { p: { x: null } },
        path: ['p', 'x'],
        replacement: {},
        unset: { p: '' },
      },
      {
        field: 'number type changed',
        original: { p: { x: new Int32(7) } },
        path: ['p', 'x'],
        replacement: { p: { x: new Double(7) } },
        unset: {},
      },
      {
        field: 'scalar became an array',
        original: { p: { x: 'original' } },
        path: ['p', 'x'],
        replacement: { p: { x: ['original'] } },
        unset: {},
      },
    ]) {
      it(`blocks a first save when the ${mismatch.field}`, async function () {
        const ns = 'compass-crud.test';
        const original = { _id: new ObjectId(), ...mismatch.original };
        await dataService.insertOne(ns, original);
        try {
          const doc = new HadronDocument(original);
          doc.startEditing();
          const field = doc.getChild(mismatch.path);
          if (!field) throw new Error('Missing editable field');
          field.edit('my edit');
          await dataService.updateOne(
            ns,
            { _id: original._id },
            { $set: mismatch.replacement, $unset: mismatch.unset }
          );
          await store.updateDocument(doc);
          expect(doc.updateBlockedReason).to.equal('conflict');
          const stored = (
            await dataService.find(
              ns,
              { _id: original._id },
              { promoteValues: false }
            )
          )[0];
          expect(stored).to.deep.equal({
            _id: original._id,
            ...mismatch.replacement,
          });
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    it('saves three changed fields using one guard for a large array element', async function () {
      const ns = 'compass-crud.test';
      const original = {
        _id: new ObjectId(),
        items: [
          { a: 'old', b: 'old', c: 'old', large: 'x'.repeat(6 * 1024 * 1024) },
        ],
      };
      await dataService.insertOne(ns, original);
      try {
        const write = sinon.spy(dataService, 'findOneAndUpdate');
        const read = sinon.spy(dataService, 'find');
        const doc = new HadronDocument(original);
        doc.startEditing();
        for (const name of ['a', 'b', 'c'])
          doc.getChild(['items', 0, name])?.edit('edited');
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal(undefined);
        expect(write).to.have.been.calledOnce;
        expect(read).not.to.have.been.called;
        const bytes = calculateObjectSize(write.firstCall.args[1]);
        expect(bytes).to.be.within(6 * 1024 * 1024, 7 * 1024 * 1024);
        const stored = (
          await dataService.find(
            ns,
            { _id: original._id },
            { projection: { 'items.large': 0 } }
          )
        )[0];
        expect(stored.items).to.deep.equal([
          { a: 'edited', b: 'edited', c: 'edited' },
        ]);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    for (const moved of [false, true]) {
      it(`reads first when an exact array guard exceeds the command limit (${
        moved ? 'swapped' : 'unchanged'
      })`, async function () {
        const ns = 'compass-crud.test';
        const first = {
          name: 'a',
          edited: 'before'.repeat(350000),
          untouched: 'x'.repeat(11 * 1024 * 1024),
        };
        const second = { ...first, name: 'b', untouched: '' };
        const original = { _id: new ObjectId(), items: [first, second] };
        await dataService.insertOne(ns, original);
        try {
          if (moved)
            await dataService.updateOne(
              ns,
              { _id: original._id },
              { $set: { items: [second, first] } }
            );
          const read = sinon.spy(dataService, 'find');
          const write = sinon.spy(dataService, 'findOneAndUpdate');
          const doc = new HadronDocument(original);
          doc.startEditing();
          doc.getChild(['items', 0, 'edited'])?.edit('after'.repeat(330000));
          const baseline =
            doc.generateUpdateUnlessChangedInBackgroundQuery().query;
          const failed = moved
            ? onceDocumentEvent(doc, DocumentEvents.UpdateError)
            : undefined;
          await store.updateDocument(doc);
          expect(read).to.have.been.calledOnce;
          if (failed) {
            expect((await failed)[0]).to.have.property(
              'message',
              'This list changed in the database. Reload the document and edit again.'
            );
            expect(write).not.to.have.been.called;
          } else {
            expect(write).to.have.been.calledOnce;
            expect(write.firstCall.args[1]).to.deep.equal(baseline);
          }
          expect(doc.writePending).to.be.false;
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    it('allows an object ID with ascending numeric keys', async function () {
      const original = { _id: { '0': 1, sku: 'abc' }, name: 'before' };
      const write = sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      const doc = new HadronDocument(original);
      doc.get('name')?.edit('after');
      await store.updateDocument(doc);
      expect(write).to.have.been.calledOnce;
    });

    it('deletes with the original shard key and falls back when it is unknown', async function () {
      const original = { _id: new ObjectId(), warehouse: { region: 'A' } };
      const remove = sinon.stub(dataService, 'deleteOne').resolves({
        acknowledged: true,
        deletedCount: 1,
      });
      store.state.shardKeys = { 'warehouse.region': 1 };
      await store.removeDocument(new HadronDocument(original));
      expect(remove.firstCall.args[1]).to.deep.equal({
        _id: { $eq: original._id },
        'warehouse.region': { $eq: 'A' },
      });

      const topology = instance.topologyDescription.type;
      instance.topologyDescription.type = 'Sharded';
      try {
        store.state.shardKeys = null;
        const doc = new HadronDocument(original);
        await store.removeDocument(doc);
        expect(remove).to.have.been.calledTwice;
        expect(remove.secondCall.args[1]).to.deep.equal({
          _id: { $eq: original._id },
        });
      } finally {
        instance.topologyDescription.type = topology;
      }
    });

    it('blocks writes that would rewrite BSON undefined', async function () {
      const original = { _id: new ObjectId(), items: ['remove', undefined] };
      const update = sinon.stub(dataService, 'findOneAndUpdate');
      const replace = sinon.stub(dataService, 'findOneAndReplace');

      const doc = new HadronDocument(original);
      doc.startEditing();
      doc.getChild(['items', 0])?.remove();
      const updateFailed = onceDocumentEvent(doc, DocumentEvents.UpdateError);
      await store.updateDocument(doc);
      expect((await updateFailed)[0])
        .to.have.property('message')
        .that.includes('cannot save BSON undefined');

      const json = new HadronDocument(original);
      json.startJSONEditing();
      const replaceFailed = onceDocumentEvent(json, DocumentEvents.UpdateError);
      await store.replaceDocument(json, {
        replacement: { ...original, items: ['after', null] },
        force: false,
      });
      expect((await replaceFailed)[0])
        .to.have.property('message')
        .that.includes('cannot save BSON undefined');
      expect(update).not.to.have.been.called;
      expect(replace).not.to.have.been.called;
    });

    it('can replace a document after removing a BSON undefined value', async function () {
      const original = { _id: new ObjectId(), flag: undefined, item: null };
      const replacement = { _id: original._id, item: null };
      const write = sinon
        .stub(dataService, 'findOneAndReplace')
        .resolves(replacement);
      sinon.stub(dataService, 'find').resolves([original]);
      const doc = new HadronDocument(original);
      doc.startJSONEditing();
      await store.replaceDocument(doc, { replacement, force: false });
      expect(write).to.have.been.calledOnce;
      expect(write.firstCall.args[2]).to.deep.equal(replacement);
    });

    it('saves a replacement with ascending numeric keys', async function () {
      const original = {
        _id: new ObjectId(),
        info: { sku: 'A', '0': 'B' },
        name: 'before',
      };
      sinon.stub(dataService, 'find').resolves([original]);
      const doc = new HadronDocument(original);
      const write = sinon
        .stub(dataService, 'findOneAndReplace')
        .resolves({ ...original, name: 'after' });
      doc.startJSONEditing();
      await store.replaceDocument(doc, {
        replacement: { ...original, name: 'after' },
        force: false,
      });
      expect(write).to.have.been.calledOnce;
    });

    it('replaces an array after removing BSON undefined and retaining BSON null', async function () {
      const ns = 'compass-crud.test';
      const id = new ObjectId();
      await dataService.insertOne(ns, { _id: id });
      try {
        await dataService.updateOne(ns, { _id: id }, [
          {
            $set: {
              items: {
                $function: {
                  body: 'function () { return [undefined, null]; }',
                  args: [],
                  lang: 'js',
                },
              },
            },
          },
        ]);
        const [original] = await dataService.find(
          ns,
          { _id: id },
          { promoteValues: false }
        );
        expect(original.items).to.deep.equal([undefined, null]);
        const doc = new HadronDocument(original);
        doc.startJSONEditing();
        await store.replaceDocument(doc, {
          replacement: { _id: id, items: [null] },
          force: false,
        });
        const [saved] = await dataService.find(ns, { _id: id });
        expect(saved.items).to.deep.equal([null]);
      } finally {
        await dataService.deleteOne(ns, { _id: id });
      }
    });

    for (const scenario of ['undefined _id', 'undefined shard key']) {
      it(`blocks writes when the identity has an ${scenario}`, async function () {
        const original = {
          _id:
            scenario === 'undefined _id' ? { code: undefined } : new ObjectId(),
          region: undefined,
          name: 'before',
        };
        if (scenario !== 'undefined _id') store.state.shardKeys = { region: 1 };
        const update = sinon.stub(dataService, 'findOneAndUpdate');
        const remove = sinon.stub(dataService, 'deleteOne');
        const edited = new HadronDocument(original);
        edited.startEditing();
        edited.get('name')?.edit('after');
        const updateFailed = onceDocumentEvent(
          edited,
          DocumentEvents.UpdateError
        );
        await store.updateDocument(edited);
        const removed = new HadronDocument(original);
        const removeFailed = onceDocumentEvent(
          removed,
          DocumentEvents.RemoveError
        );
        await store.removeDocument(removed);

        const message = 'BSON undefined';
        expect((await updateFailed)[0])
          .to.have.property('message')
          .that.includes(message);
        expect((await removeFailed)[0])
          .to.have.property('message')
          .that.includes(message);
        expect(update).not.to.have.been.called;
        expect(remove).not.to.have.been.called;
      });
    }

    it('preserves the original value of a shard key named __proto__', async function () {
      const original = { _id: new ObjectId(), ['__proto__']: 'A' };
      store.state.shardKeys = { ['__proto__']: 1 };
      const remove = sinon
        .stub(dataService, 'deleteOne')
        .resolves({ acknowledged: true, deletedCount: 1 });
      await store.removeDocument(new HadronDocument(original));
      expect(remove.firstCall.args[1])
        .to.have.own.property('__proto__')
        .that.deep.equals({ $eq: 'A' });
    });

    it('blocks single-document edits, replacements, and deletes in a time-series collection', async function () {
      store.setState({ isTimeSeries: true });
      const original = {
        _id: new ObjectId(),
        time: new Date(),
        value: 'before',
      };
      const update = sinon.stub(dataService, 'findOneAndUpdate');
      const replace = sinon.stub(dataService, 'findOneAndReplace');
      const remove = sinon.stub(dataService, 'deleteOne');
      const doc = new HadronDocument(original);
      doc.startEditing();
      doc.get('value')?.edit('after');
      await store.updateDocument(doc);
      await store.replaceDocument(new HadronDocument(original), {
        replacement: { ...original, value: 'after' },
        force: false,
      });
      await store.removeDocument(new HadronDocument(original));
      expect(update).not.to.have.been.called;
      expect(replace).not.to.have.been.called;
      expect(remove).not.to.have.been.called;
    });

    it('blocks JSON replacement when a literal object looks like Extended JSON', async function () {
      const original = {
        _id: new ObjectId(),
        value: { $numberInt: '7', extra: 'retain' },
      };
      const doc = new HadronDocument(original);
      const write = sinon.stub(dataService, 'findOneAndReplace');
      doc.startJSONEditing();
      const failed = onceDocumentEvent(doc, DocumentEvents.UpdateError);
      await store.replaceDocument(doc, {
        replacement: { ...original, value: new Int32(7) },
        force: false,
      });
      expect((await failed)[0])
        .to.have.property('message')
        .that.includes('only be edited in the List view');
      expect(write).not.to.have.been.called;
    });

    it('saves beneath 22 nested object levels without reporting a conflict', async function () {
      const ns = 'compass-crud.test';
      const path = [...Array<string>(22).fill('child'), 'name'];
      const nested = path.reduceRight<Record<string, unknown>>(
        (value, key) => ({ [key]: key === 'name' ? 'before' : value }),
        {}
      );
      const original = { _id: new ObjectId(), ...nested };
      await dataService.insertOne(ns, original);
      try {
        const doc = new HadronDocument(original);
        doc.startEditing();
        doc.getChild(path)?.edit('after');
        await store.updateDocument(doc);
        const [saved] = await dataService.find(ns, { _id: original._id });
        expect(new HadronDocument(saved).getChild(path)?.currentValue).to.equal(
          'after'
        );
        expect(doc.updateBlockedReason).to.equal(undefined);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    it('saves a change in an array element containing an 8 MiB array', async function () {
      const ns = 'compass-crud.test';
      const original = {
        _id: new ObjectId(),
        items: [
          {
            name: 'before',
            values: Array<string>(131072).fill('x'.repeat(64)),
          },
        ],
      };
      await dataService.insertOne(ns, original);
      try {
        const doc = new HadronDocument(original);
        doc.startEditing();
        doc.getChild(['items', 0, 'name'])?.edit('after');
        await store.updateDocument(doc);
        const [saved] = await dataService.find(
          ns,
          { _id: original._id },
          { projection: { 'items.values': 0 } }
        );
        expect(saved.items).to.deep.equal([{ name: 'after' }]);
        expect(doc.updateBlockedReason).to.equal(undefined);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    it('compares reordered keys and BSON undefined inside an array element by field', async function () {
      const ns = 'compass-crud.test';
      const id = new ObjectId();
      await dataService.insertOne(ns, { _id: id });
      try {
        await dataService.updateOne(ns, { _id: id }, [
          {
            $set: {
              items: [
                {
                  $setField: {
                    field: '0',
                    input: {
                      $function: {
                        body: 'function () { return { x: "before", nil: undefined }; }',
                        args: [],
                        lang: 'js',
                      },
                    },
                    value: 1,
                  },
                },
              ],
            },
          },
        ]);
        const [{ fields }] = await dataService.aggregate(ns, [
          { $match: { _id: id } },
          {
            $project: {
              fields: {
                $map: {
                  input: { $objectToArray: { $arrayElemAt: ['$items', 0] } },
                  in: { key: '$$this.k', type: { $type: '$$this.v' } },
                },
              },
            },
          },
        ]);
        expect(fields).to.deep.equal([
          { key: 'x', type: 'string' },
          { key: 'nil', type: 'undefined' },
          { key: '0', type: 'int' },
        ]);
        const [original] = await dataService.find(
          ns,
          { _id: id },
          { promoteValues: false, bsonRegExp: true }
        );
        const doc = new HadronDocument(original);
        doc.startEditing();
        doc.getChild(['items', 0, 'x'])?.edit('after');
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal(undefined);
        const [saved] = await dataService.find(ns, { _id: id });
        expect(saved.items).to.deep.equal([
          { '0': 1, x: 'after', nil: undefined },
        ]);
      } finally {
        await dataService.deleteOne(ns, { _id: id });
      }
    });

    it('keeps BSON regex flags across an ordinary save and a subsequent array edit', async function () {
      const ns = 'compass-crud.test';
      const regex = new BSONRegExp('x y', 'ix');
      const original = {
        _id: new ObjectId(),
        title: 'before',
        items: [{ regex, name: 'before' }],
      };
      await dataService.insertOne(ns, original);
      try {
        const doc = new HadronDocument(original);
        store.state.docs = [doc];
        const reads = sinon.spy(dataService, 'find');
        doc.startEditing();
        doc.get('title')?.edit('after');
        await store.updateDocument(doc);
        expect(reads).not.to.have.been.called;
        const saved = store.state.docs?.[0];
        if (!saved) throw new Error('Missing saved document');
        expect(saved.doc.items).to.deep.equal(original.items);
        saved.startEditing();
        saved.getChild(['items', 0, 'name'])?.edit('after');
        await store.updateDocument(saved);
        expect(saved.updateBlockedReason).to.equal(undefined);
        expect(reads).to.have.been.calledOnce;
        expect(store.state.docs?.[0].doc.items).to.deep.equal([
          { regex, name: 'after' },
        ]);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    for (const changeDuringReview of ['unrelated', 'conflict', 'deleted']) {
      it(`preserves concurrent changes when saving reviewed fields (${changeDuringReview})`, async function () {
        const ns = 'compass-crud.test';
        const original = {
          _id: new ObjectId(),
          warehouse: { region: 'west' },
          item: { name: 'initial', stock: 'initial' },
          note: 'initial',
        };
        await dataService.insertOne(ns, original);

        try {
          store.state.shardKeys = { 'warehouse.region': 1 };
          render(React.createElement(ConfirmationModalArea));
          const doc = new HadronDocument(original);
          store.state.docs = [doc];
          doc.startEditing();
          doc.getChild(['item', 'name'])?.edit('my name');
          await dataService.updateOne(
            ns,
            { _id: original._id },
            {
              $set: {
                'item.name': 'database name',
                'item.stock': 'database stock',
              },
            }
          );

          await store.updateDocument(doc);
          expect(doc.updateBlockedReason).to.equal('conflict');

          const failed = onceDocumentEvent(doc, DocumentEvents.UpdateError);
          const review = store.updateDocument(doc, true);
          const save = await Promise.race([
            screen.findByRole('button', { name: 'Save my changes' }),
            failed.then(([message]) => {
              throw new Error(String(message));
            }),
          ]);
          expect(screen.getByText('Database changes kept in item.stock.')).to.be
            .visible;

          if (changeDuringReview === 'deleted') {
            await dataService.deleteOne(ns, { _id: original._id });
          } else {
            await dataService.updateOne(
              ns,
              { _id: original._id },
              {
                $set: {
                  note: 'new note',
                  ...(changeDuringReview === 'conflict'
                    ? { 'item.name': 'new name' }
                    : {}),
                },
              }
            );
          }
          fireEvent.click(save);

          if (changeDuringReview === 'conflict') {
            await screen.findByText(
              'The database document changed again. Review the latest values.'
            );
            expect(
              (await dataService.find(ns, { _id: original._id }))[0].item.name
            ).to.equal('new name');
            fireEvent.click(
              screen.getByRole('button', { name: 'Save my changes' })
            );
          }

          await review;
          const documents = await dataService.find(ns, { _id: original._id });
          if (changeDuringReview === 'deleted') {
            expect(doc.updateBlockedReason).to.equal('deleted');
            expect(doc.getChild(['item', 'name'])?.currentValue).to.equal(
              'my name'
            );
            expect(documents).to.be.empty;
          } else {
            expect(documents).to.deep.equal([
              {
                ...original,
                item: { name: 'my name', stock: 'database stock' },
                note: 'new note',
              },
            ]);
          }
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    it('blocks a first save after an insert shifts an array element with the same edited value', async function () {
      const ns = 'compass-crud.test';
      const original = {
        _id: new ObjectId(),
        items: [
          { label: 'first', qty: 'same' },
          { label: 'second', qty: 'same' },
        ],
      };
      await dataService.insertOne(ns, original);
      const doc = new HadronDocument(original);
      doc.startEditing();
      doc.getChild(['items', 1, 'qty'])?.edit('mine');
      const shifted = [{ label: 'inserted', qty: 'same' }, ...original.items];
      try {
        await dataService.updateOne(
          ns,
          { _id: original._id },
          { $set: { items: shifted } }
        );
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal('conflict');
        expect(
          (await dataService.find(ns, { _id: original._id }))[0].items
        ).to.deep.equal(shifted);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    it('blocks conflict review when a deeper array parent is gone', async function () {
      const ns = 'compass-crud.test';
      const original = { _id: new ObjectId(), items: [{ parts: ['a', 'b'] }] };
      await dataService.insertOne(ns, original);
      try {
        const doc = new HadronDocument(original);
        doc.startEditing();
        doc.getChild(['items', 0, 'parts', 1])?.edit('mine');
        await dataService.updateOne(
          ns,
          { _id: original._id },
          { $unset: { 'items.0.parts': '' } }
        );
        await store.updateDocument(doc);
        expect(doc.updateBlockedReason).to.equal('conflict');
        const failed = onceDocumentEvent(doc, DocumentEvents.UpdateError);
        await store.updateDocument(doc, true);
        expect((await failed)[0]).to.have.property(
          'message',
          'This list changed in the database. Reload the document and edit again.'
        );
        expect(
          (await dataService.find(ns, { _id: original._id }))[0].items
        ).to.deep.equal([{}]);
      } finally {
        await dataService.deleteOne(ns, { _id: original._id });
      }
    });

    for (const { change, length } of [
      { change: 'inserts', length: 0 },
      { change: 'removes', length: 0 },
      { change: 'reorders', length: 0 },
      { change: 'reorders', length: 2000 },
      { change: 'keeps', length: 2000 },
    ]) {
      const list = length ? 'long array' : 'array';
      const description =
        change === 'keeps'
          ? 'saves reviewed edits when the long array is unchanged'
          : `blocks review when another writer ${change} ${list} elements`;
      it(description, async function () {
        const ns = 'compass-crud.test';
        const first = { label: 'first element', qty: 'database' };
        const edited = { label: 'reviewed element', qty: 'database' };
        const last = { label: 'last element', qty: 'database' };
        const tail = Array.from({ length }, (_, index) => ({
          label: `tail ${index}`,
          qty: new Int32(index),
        }));
        const original = {
          _id: new ObjectId(),
          items: [first, edited, last, ...tail],
          note: 'initial',
        };
        await dataService.insertOne(ns, original);
        const write = sinon.spy(dataService, 'findOneAndUpdate');
        try {
          render(React.createElement(ConfirmationModalArea));
          const doc = new HadronDocument(original);
          store.state.docs = [doc];
          doc.startEditing();
          const quantity = doc.getChild(['items', 1, 'qty']);
          if (!quantity) throw new Error('Expected the reviewed array element');
          quantity.edit('mine');
          doc.get('note')?.edit('my note');
          await dataService.updateOne(
            ns,
            { _id: original._id },
            { $set: { note: 'other note' } }
          );
          await store.updateDocument(doc);
          expect(doc.updateBlockedReason).to.equal('conflict');

          const review = store.updateDocument(doc, true);
          const save = await screen.findByRole('button', {
            name: 'Save my changes',
          });
          expect(screen.getByText(/reviewed element/)).to.exist;
          let items = original.items;
          if (change === 'inserts') {
            items = [{ label: 'inserted element', qty: 'database' }, ...items];
          } else if (change === 'removes') {
            items = [edited, last, ...tail];
          } else if (change === 'reorders') {
            items = [first, last, edited, ...tail];
          }
          if (change !== 'keeps') {
            await dataService.updateOne(
              ns,
              { _id: original._id },
              { $set: { items } }
            );
          }
          fireEvent.click(save);
          await review;
          expect(doc.writePending).to.be.false;
          const [saved] = await dataService.find(
            ns,
            { _id: original._id },
            { promoteValues: false }
          );
          if (change === 'keeps') {
            expect(write).to.have.been.calledTwice;
            expect(write.secondCall.args[1].$and).to.have.length(2);
            expect(write.secondCall.args[1].$and).to.deep.include({
              items: { $eq: items, $not: { $elemMatch: { $eq: items } } },
            });
            expect(saved.items).to.deep.equal([
              first,
              { ...edited, qty: 'mine' },
              last,
              ...tail,
            ]);
            expect(saved.note).to.equal('my note');
          } else {
            expect(saved.items).to.deep.equal(items);
            expect(saved.note).to.equal('other note');
          }
        } finally {
          await dataService.deleteOne(ns, { _id: original._id });
        }
      });
    }

    it('cancels the first conflict reread when the store is deactivated', async function () {
      const doc = new HadronDocument({ _id: new ObjectId(), name: 'old' });
      doc.startEditing();
      doc.get('name')?.edit('edited');
      sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      const entered = Promise.withResolvers<AbortSignal>();
      sinon
        .stub(dataService, 'find')
        .callsFake((_ns, _query, _options, execution) => {
          const signal = execution?.abortSignal;
          if (!signal)
            throw new Error('Expected the store to own the conflict signal');
          entered.resolve(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            });
          });
        });
      const request = store.updateDocument(doc);
      const signal = await entered.promise;
      deactivate?.();
      deactivate = null;
      expect(signal.aborted).to.equal(true);
      await request;
    });

    it('settles the save after its page refresh is aborted', async function () {
      const doc = new HadronDocument({ _id: new ObjectId(), field: 'before' });
      store.refreshController = new AbortController();
      const handle = Promise.withResolvers<null>();
      const started = Promise.withResolvers<void>();
      sinon.stub(dataService, 'findOneAndUpdate').callsFake(() => {
        started.resolve();
        return handle.promise;
      });
      const read = sinon.spy(dataService, 'find');
      doc.get('field')?.edit('after');

      const saving = store.updateDocument(doc);
      await started.promise;
      store.refreshController.abort();
      handle.resolve(null);
      await saving;

      expect(read).not.to.have.been.called;
      expect(doc.writePending).to.be.false;
      expect(doc.updateBlockedReason).to.equal('conflict');
    });

    it('does not start a conflict reread after a newer Find', async function () {
      const doc = new HadronDocument({ _id: new ObjectId(), name: 'old' });
      doc.startEditing();
      doc.get('name')?.edit('edited');
      const late = Promise.withResolvers<null>();
      const write = sinon
        .stub(dataService, 'findOneAndUpdate')
        .returns(late.promise);
      const saving = store.updateDocument(doc);
      await waitFor(() => expect(write).to.have.been.calledOnce);
      await store.refreshDocuments(true);
      const reread = sinon.spy(dataService, 'find');
      late.resolve(null);
      await saving;
      expect(reread).not.to.have.been.called;
    });

    it('aborts an active conflict reread when refresh starts', async function () {
      const id = new ObjectId();
      const doc = new HadronDocument({ _id: id, name: 'old' });
      doc.startEditing();
      doc.get('name')?.edit('edited');
      sinon.stub(dataService, 'findOneAndUpdate').resolves(null);
      const entered = Promise.withResolvers<AbortSignal>();
      sinon
        .stub(dataService, 'find')
        .callThrough()
        .withArgs('compass-crud.test', { _id: { $eq: id } })
        .callsFake((_ns, _query, _options, execution) => {
          const signal = execution?.abortSignal;
          if (!signal) throw new Error('Expected a conflict reread signal');
          entered.resolve(signal);
          return new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), {
              once: true,
            });
          });
        });
      const saving = store.updateDocument(doc);
      const signal = await entered.promise;
      await store.refreshDocuments();
      expect(signal.aborted).to.equal(true);
      await saving;
    });

    it('reports a document deleted before the first guarded save', async function () {
      const doc = new HadronDocument({ _id: new ObjectId(), name: 'old' });
      doc.startEditing();
      doc.get('name')?.edit('edited');
      await store.updateDocument(doc);

      expect(doc.updateBlockedReason).to.equal('deleted');
      expect(doc.get('name')?.currentValue).to.equal('edited');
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
      await store.replaceDocument(doc, {
        replacement: doc.generateObject(),
        force: false,
      });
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
          $and: [
            {
              name: {
                $eq: 'Beach Sand',
                $type: 'string',
                $not: { $type: 'array' },
              },
            },
          ],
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

          expect(stub.getCall(0).args[1]).to.deep.include({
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
            'An error occurred when attempting to update the document: this.getId is not a function'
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

    it('drops a pending saved update when a different dialog opens', async function () {
      const waiting = Promise.withResolvers<void>();
      const refresh = sinon
        .stub(store, 'refreshDocuments')
        .returns(waiting.promise);
      const saved = store.openSavedBulkUpdate('{ $set: { saved: true } }');
      await waitFor(() => expect(refresh).to.have.been.calledOnce);
      const shown = '{ $set: { manual: true } }';
      await store.openBulkUpdateModal(shown);
      waiting.resolve();
      await saved;
      expect(store.state.bulkUpdate.updateText).to.equal(shown);
      const update = sinon.spy(dataService, 'updateMany');
      await store.runBulkUpdate('{ $set: { stale: true } }');
      expect(update).not.to.have.been.called;
      await store.runBulkUpdate(shown);
      expect(update.firstCall.args[2]).to.deep.equal({
        $set: { manual: true },
      });
    });

    it('drops a pending saved update after an editor interaction', async function () {
      const waiting = Promise.withResolvers<void>();
      const refresh = sinon
        .stub(store, 'refreshDocuments')
        .returns(waiting.promise);
      const saved = store.openSavedBulkUpdate('{ $set: { saved: true } }');
      await waitFor(() => expect(refresh).to.have.been.calledOnce);
      localAppRegistry.emit('collection-tab-interacted');
      waiting.resolve();
      await saved;
      expect(store.state.bulkUpdate.isOpen).to.equal(false);
    });

    it('sends exactly the ObjectId, UUID, and date generated for the preview', async function () {
      store.setState({ isUpdatePreviewSupported: true });
      const preview = sinon.spy(dataService, 'previewUpdate');
      const update = sinon.spy(dataService, 'updateMany');
      const text =
        '{ $set: { oid: ObjectId(), uuid: UUID(), when: new Date() } }';
      await store.openBulkUpdateModal(text);
      expect(store.state.bulkUpdate.preview.changes).to.have.lengthOf(1);
      const expected = store.state.bulkUpdate.preview.changes[0].after;
      await store.updateBulkUpdatePreview(text);
      expect(preview).to.have.been.calledOnce;
      await store.runBulkUpdate(text);
      expect(update).to.have.been.calledOnce;
      expect(update.firstCall.args[2]).to.equal(preview.firstCall.args[2]);
      const [stored] = await dataService.find('compass-crud.test', {
        _id: expected._id,
      });
      expect(stored).to.deep.equal(expected);
    });

    it('blocks bulk updates containing undefined and names the field', async function () {
      const update = sinon.stub(dataService, 'updateMany');
      const text = '{ $set: { values: [undefined] } }';
      await store.openBulkUpdateModal(text);
      expect(store.state.bulkUpdate.syntaxError?.message).to.include(
        'Field: ["$set"].values[0]'
      );
      await store.runBulkUpdate(text);
      expect(update).not.to.have.been.called;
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

  describe('filter condition bulk write guard', function () {
    let store: CrudStore;
    let blocked: boolean;
    let revision: number;
    let listeners: Set<() => void>;
    let acknowledgeFind: sinon.SinonSpy;
    let stopConditionControls: sinon.SinonSpy;

    function setBlocked(next: boolean) {
      blocked = next;
      for (const listener of listeners) listener();
    }

    beforeEach(function () {
      blocked = false;
      revision = 1;
      listeners = new Set();
      acknowledgeFind = sinon.spy(() => setBlocked(false));
      stopConditionControls = sinon.spy();
      const plugin = activatePlugin(
        {},
        {
          queryBar: {
            ...mockQueryBar,
            isBulkWriteBlocked: () => blocked,
            enableConditionControls: () => stopConditionControls,
            subscribeToBulkWriteGuard(listener) {
              listeners.add(listener);
              return () => {
                listeners.delete(listener);
              };
            },
            getFindRevision: () => revision,
            acknowledgeFind,
          },
        }
      );
      store = plugin.store;
      deactivate = () => plugin.deactivate();
      store.setState({ isUpdatePreviewSupported: false, docsPerPage: 25 });
    });

    it('disables direct and saved bulk update and delete entry points', async function () {
      const find = sinon.stub(dataService, 'find').resolves([]);
      await store.refreshDocuments();
      expect(store.getBulkQuery()).to.deep.equal({});
      find.resetHistory();

      setBlocked(true);
      expect(store.state.conditionBulkWriteBlocked).to.be.true;
      expect(store.getBulkQuery()).to.be.undefined;
      await store.openBulkUpdateModal('{ $set: { a: 1 } }');
      await store.openSavedBulkUpdate('{ $set: { a: 1 } }');
      localAppRegistry.emit('favorites-open-bulk-update-favorite', {
        update: { $set: { a: 1 } },
      });
      store.openBulkDeleteDialog();

      expect(store.state.bulkUpdate.isOpen).to.be.false;
      expect(store.state.bulkDelete.status).to.equal('closed');
      expect(find).not.to.have.been.called;
    });

    it('blocks an open update and delete when filter conditions change', async function () {
      sinon.stub(dataService, 'find').resolves([]);
      const update = sinon.stub(dataService, 'updateMany');
      const remove = sinon.stub(dataService, 'deleteMany');
      await store.refreshDocuments();
      await store.openBulkUpdateModal('{ $set: { a: 1 } }');
      store.openBulkDeleteDialog();

      setBlocked(true);
      expect(store.state.bulkUpdate.writeBlockedReason).to.include('reopen');
      expect(store.state.bulkDelete.writeBlockedReason).to.include('reopen');
      await store.runBulkUpdate();
      await store.runBulkDelete();

      await store.refreshDocuments(true);
      expect(store.state.conditionBulkWriteBlocked).to.be.false;
      await store.runBulkUpdate();
      await store.runBulkDelete();
      expect(update).not.to.have.been.called;
      expect(remove).not.to.have.been.called;
    });

    for (const finishFind of [false, true]) {
      it(`rechecks the final delete confirmation ${
        finishFind ? 'after a newer Find' : 'while blocked'
      }`, async function () {
        sinon.stub(dataService, 'find').resolves([]);
        const remove = sinon.stub(dataService, 'deleteMany');
        render(React.createElement(ConfirmationModalArea));
        await store.refreshDocuments();
        store.openBulkDeleteDialog();
        const deleting = store.runBulkDelete();
        const confirm = await screen.findByRole('button', {
          name: /^Delete .*documents?$/,
        });
        setBlocked(true);
        if (finishFind) {
          revision++;
          await store.refreshDocuments(true);
          expect(blocked).to.be.false;
        }
        fireEvent.click(confirm);
        await deleting;
        expect(remove).not.to.have.been.called;
      });
    }

    it('does not acknowledge a background refresh or a failed Find', async function () {
      const find = sinon.stub(dataService, 'find').resolves([]);
      setBlocked(true);
      await store.refreshDocuments();
      find.rejects(new Error('Find failed'));
      await store.refreshDocuments(true);
      expect(store.state.error?.message).to.equal('Find failed');
      expect(acknowledgeFind).not.to.have.been.called;
      expect(store.state.conditionBulkWriteBlocked).to.be.true;
    });

    it('does not acknowledge an aborted Find even when the server responds', async function () {
      const response =
        Promise.withResolvers<Awaited<ReturnType<DataService['find']>>>();
      const entered = Promise.withResolvers<void>();
      sinon.stub(dataService, 'find').callsFake(() => {
        entered.resolve();
        return response.promise;
      });
      setBlocked(true);
      const request = store.refreshDocuments(true);
      await entered.promise;
      store.cancelOperation();
      response.resolve([{ _id: 'aborted' }]);
      await request;
      expect(acknowledgeFind).not.to.have.been.called;
      expect(store.state.conditionBulkWriteBlocked).to.be.true;
    });

    it('acknowledges only the Find whose results are displayed', async function () {
      const response =
        Promise.withResolvers<Awaited<ReturnType<DataService['find']>>>();
      const entered = Promise.withResolvers<void>();
      const oldId = new ObjectId();
      const newId = new ObjectId();
      const find = sinon.stub(dataService, 'find');
      find.withArgs('compass-crud.test', { _id: oldId }).callsFake(() => {
        entered.resolve();
        return response.promise;
      });
      find
        .withArgs('compass-crud.test', { _id: newId })
        .resolves([{ _id: newId }]);
      setBlocked(true);
      mockQueryBar.getLastAppliedQuery.returns({ filter: { _id: oldId } });
      const oldFind = store.refreshDocuments(true);
      await entered.promise;
      revision++;
      mockQueryBar.getLastAppliedQuery.returns({ filter: { _id: newId } });
      await store.refreshDocuments(true);
      response.resolve([{ _id: oldId }]);
      await oldFind;

      expect(store.state.docs?.map((doc) => doc.doc._id)).to.deep.equal([
        newId,
      ]);
      expect(acknowledgeFind).to.have.been.calledOnceWithExactly(2);
      expect(store.getBulkQuery()?.filter).to.deep.equal({ _id: newId });
    });

    it('does not acknowledge a Find when streaming fails after the first batch', async function () {
      store.setState({ docsPerPage: 100 });
      const reply = Promise.withResolvers<void>();
      const shown = waitForState(store, (state) =>
        expect(state.docs).to.have.length(25)
      );
      sinon.stub(dataService, 'findCursor').callsFake(async function* () {
        for (let index = 0; index < 25; index++) yield { _id: index };
        await reply.promise;
        throw new Error('getMore failed');
      });

      setBlocked(true);
      const pending = store.refreshDocuments(true);
      try {
        await shown;
        expect(acknowledgeFind).not.to.have.been.called;
      } finally {
        reply.resolve();
      }
      await pending;
      expect(store.state.incompleteResult).to.be.true;
      expect(acknowledgeFind).not.to.have.been.called;
    });
    it('disables condition controls and unsubscribes when the tab closes', function () {
      expect(listeners.size).to.equal(1);
      deactivate?.();
      deactivate = null;
      expect(listeners.size).to.equal(0);
      expect(stopConditionControls).to.have.been.calledOnce;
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

    it('reopens an update favorite with all BSON regex flags', async function () {
      await waitForState(store, (state) => {
        expect(state.bulkUpdate.isOpen).to.equal(true);
      });
      store.closeBulkUpdateModal();
      const regex = new BSONRegExp('x y', 'ilmsux');
      const update = { $set: { items: [{ regex }] } };
      localAppRegistry.emit('favorites-open-bulk-update-favorite', { update });
      await waitForState(store, (state) => {
        expect(state.bulkUpdate.isOpen).to.equal(true);
        expect(state.bulkUpdate.isValidating).to.equal(false);
        expect(state.bulkUpdate.syntaxError).to.equal(undefined);
      });
      expect(
        await parseShellBSON(store.state.bulkUpdate.updateText)
      ).to.deep.equal(update);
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

    it('shows the Production target in the final bulk delete confirmation', async function () {
      renderWithConnections(React.createElement(ConfirmationModalArea));
      try {
        setProductionProtection(TEST_CONNECTION_INFO.id, true);
        await store.refreshDocuments();
        store.openBulkDeleteDialog();
        const deleting = store.runBulkDelete();
        expect(
          await screen.findByText(
            /Production connection "Orders Production" · compass-crud\.test/
          )
        ).to.be.visible;
        expect(screen.getByRole('button', { name: /^Delete .*documents?$/ })).to
          .be.visible;
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await deleting;
        expect(await dataService.find('compass-crud.test', {})).to.have.length(
          1
        );
      } finally {
        setProductionProtection(TEST_CONNECTION_INFO.id, false);
      }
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

    it('uses the ObjectId date filter for bulk update and bulk delete', async function () {
      const ns = 'compass-crud.test';
      const before = new ObjectId('692cda7fffffffffffffffff');
      const boundary = new ObjectId('692cda800000000000000000');
      const after = new ObjectId('692cda800000000000000001');
      await dataService.insertMany(ns, [
        { _id: before, dateBand: true },
        { _id: boundary, dateBand: true },
        { _id: after, dateBand: true },
      ]);

      const onApply = sinon.spy((query: unknown) =>
        mockQueryBar.getLastAppliedQuery.returns(query)
      );
      const parsed = sinon.spy();
      renderWithQueryBar(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ConfirmationModalArea),
          React.createElement(ParsedFilterObserver, { report: parsed }),
          React.createElement(QueryBar, {
            source: 'crud',
            buttonLabel: 'Find',
            onApply,
          })
        ),
        { preferences }
      );
      const input = screen.getByTestId('query-bar-option-filter-input');
      await setCodemirrorEditorValue(
        input,
        "{ dateBand: true, _id: { $gte: ObjectId('2025-12-01') } }"
      );
      await waitFor(() =>
        expect(parsed.lastCall?.args[0]).to.deep.equal({
          dateBand: true,
          _id: { $gte: boundary },
        })
      );
      const find = screen.getByRole('button', { name: 'Find' });
      await waitFor(() => expect(find).not.to.have.attribute('disabled'));
      const conversionNotice = 'Date in _id converted to ObjectId';
      expect(screen.queryByText(conversionNotice)).not.to.exist;
      fireEvent.click(find);
      await waitFor(() => expect(onApply).to.have.been.calledOnce);
      expect(screen.getByText(conversionNotice)).to.be.visible;
      await store.refreshDocuments();

      await store.openBulkUpdateModal();
      expect(screen.getByText(conversionNotice)).to.be.visible;
      await store.updateBulkUpdatePreview('{ $set: { touched: true } }');
      await store.runBulkUpdate();
      expect(
        (
          await dataService.find(ns, { touched: true }, { sort: { _id: 1 } })
        ).map((doc) => doc._id)
      ).to.deep.equal([boundary, after]);

      await store.refreshDocuments();
      store.openBulkDeleteDialog();
      const deleting = store.runBulkDelete();
      const confirm = await screen.findByRole('button', {
        name: /^Delete .*documents?$/,
      });
      expect(screen.getByText(conversionNotice)).to.be.visible;
      fireEvent.click(confirm);
      await deleting;

      expect(await dataService.find(ns, { _id: before })).to.have.lengthOf(1);
      expect(await dataService.find(ns, { _id: { $in: [boundary, after] } })).to
        .be.empty;
    });

    it('includes the string row in bulk preview even when the first sampled type is ObjectId', async function () {
      const ns = 'compass-crud.test';
      const customerId = new ObjectId('692cda800000000000000000');
      const text = customerId.toHexString();
      await dataService.insertMany(ns, [
        { customerId },
        { customerId: text },
        { customerId: text + '0' },
      ]);

      const onApply = sinon.spy((query: unknown) =>
        mockQueryBar.getLastAppliedQuery.returns(query)
      );
      const parsed = sinon.spy();
      renderWithQueryBar(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ConfirmationModalArea),
          React.createElement(ParsedFilterObserver, { report: parsed }),
          React.createElement(QueryBar, {
            source: 'crud',
            buttonLabel: 'Find',
            onApply,
          })
        ),
        {
          preferences,
        }
      );
      const input = screen.getByTestId('query-bar-option-filter-input');
      await setCodemirrorEditorValue(input, `{ customerId: "${text}" }`);
      await waitFor(() =>
        expect(parsed.lastCall?.args[0]).to.deep.equal({ customerId: text })
      );
      const find = screen.getByRole('button', { name: 'Find' });
      await waitFor(() => expect(find).not.to.have.attribute('disabled'));
      fireEvent.click(find);
      await waitFor(() => expect(onApply).to.have.been.calledOnce);
      await store.refreshDocuments();
      store.openBulkDeleteDialog();
      const preview = store.state.bulkDelete;
      expect(preview.query?.filter).to.deep.equal({
        customerId: { $in: [text, customerId] },
      });
      expect(
        preview.previews.map(({ doc }) => doc.customerId)
      ).to.have.deep.members([customerId, text]);
      const deleting = store.runBulkDelete();
      fireEvent.click(
        await screen.findByRole('button', { name: /^Delete .*documents?$/ })
      );
      await deleting;

      expect(
        await dataService.find(ns, { customerId: { $in: [text, customerId] } })
      ).to.be.empty;
      expect(
        await dataService.find(ns, { customerId: text + '0' })
      ).to.have.lengthOf(1);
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

        void store.replaceDocument(hadronDoc, {
          replacement: hadronDoc.generateObject(),
          force: false,
        });

        await listener;
      });
    });

    context('when the replace errors', function () {
      const doc = { _id: 'testing', name: 'Depeche Mode' };
      const hadronDoc = new HadronDocument(doc);

      beforeEach(function () {
        sinon
          .stub(dataService, 'findOneAndReplace')
          .rejects(new Error('error happened'));
      });

      it('sets the error for the document', function (done) {
        hadronDoc.on(DocumentEvents.UpdateError, ({ message }) => {
          expect(message).to.equal('error happened');
          done();
        });

        void store.replaceDocument(hadronDoc, {
          replacement: hadronDoc.generateObject(),
          force: false,
        });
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
        await store.replaceDocument(hadronDoc, {
          replacement: hadronDoc.generateObject(),
          force: false,
        });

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
          await store.replaceDocument(hadronDoc, {
            replacement: hadronDoc.generateObject(),
            force: false,
          });

          expect(stub.getCall(0).args[1]).to.deep.include({
            _id: { $eq: 'testing' },
            yes: { $eq: 'no' },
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

          await store.replaceDocument(hadronDoc, {
            replacement: hadronDoc.generateObject(),
            force: false,
          });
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

    it('clones a regex alongside literal Extended JSON keys using lossless shell syntax', async function () {
      const literal = { $oid: new ObjectId().toHexString() };
      const regexp = new BSONRegExp('pattern', 'i');
      const doc = { _id: new ObjectId(), literal, regexp };
      await store.openInsertDocumentDialog(doc, true);
      const parsed = await parseShellBSON(store.state.insert.editorText ?? '');
      expect(serialize(parsed)).to.deep.equal(serialize({ literal, regexp }));
    });

    it('keeps BSON Symbol and negative zero when inserting a clone', async function () {
      const insert = sinon.stub(dataService, 'insertOne').resolves({
        acknowledged: true,
        insertedId: new ObjectId(),
      });
      const values = { symbol: new BSONSymbol('label'), zero: new Double(-0) };
      await store.openInsertDocumentDialog(
        { _id: new ObjectId(), values },
        true
      );
      await store.insertDocument();
      expect(insert).to.have.been.calledOnce;
      const inserted: unknown = insert.firstCall.args[1].values;
      expect(inserted).to.deep.equal(values);
      if (
        !inserted ||
        typeof inserted !== 'object' ||
        !('zero' in inserted) ||
        !(inserted.zero instanceof Double)
      ) {
        throw new Error('Missing BSON Double in the clone.');
      }
      expect(Object.is(inserted.zero.valueOf(), -0)).to.be.true;
    });

    it('blocks inserting a clone containing undefined and names its field', async function () {
      const insert = sinon.stub(dataService, 'insertOne');
      await store.openInsertDocumentDialog(
        { _id: new ObjectId(), values: [undefined] },
        true
      );
      await store.insertDocument();
      expect(store.state.insert.error?.message).to.include('Field: values[0]');
      expect(insert).not.to.have.been.called;
    });

    it('blocks inserting undefined from shell text and names its field', async function () {
      const insert = sinon.stub(dataService, 'insertOne');
      await store.openInsertDocumentDialog({});
      store.updateInsertDocText('{ values: [undefined] }');
      await store.insertDocument();
      expect(store.state.insert.error?.message).to.include('Field: values[0]');
      expect(insert).not.to.have.been.called;
    });

    it('clones BSON regex flags without changing the pattern or options', async function () {
      const regex = new BSONRegExp('x y', 'ilmsux');
      await store.openInsertDocumentDialog(
        { _id: new ObjectId(), items: [{ regex }] },
        true
      );
      const text = store.state.insert.editorText;
      if (!text) throw new Error('Missing cloned document');
      expect(
        (await parseInsertDocument('shell', text)).generateObject()
      ).to.deep.equal({ items: [{ regex }] });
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

    it('jumps to a folded field from loaded document search', async function () {
      const doc = new HadronDocument({ _id: 1, nested: { city: 'Pune' } });
      store.setState({
        docs: [doc],
        start: 1,
        end: 1,
        status: 'fetchedInitial',
        view: 'List',
      });
      const { unmount } = renderDocuments();
      try {
        fireEvent.keyDown(document.body, { code: 'KeyF', ctrlKey: true });
        const input = screen.getByRole('textbox', {
          name: 'Search this document',
        });
        fireEvent.change(input, { target: { value: 'Pune' } });
        await screen.findByText('1 of 1');
        expect(doc.get('nested')?.expanded).to.equal(false);
        fireEvent.keyDown(input, { key: 'Enter' });
        await waitFor(() =>
          expect(
            screen
              .getByTestId('compass-crud')
              .querySelector('[data-loaded-search-match]')
              ?.getAttribute('data-field')
          ).to.equal('city')
        );
        expect(document.activeElement).to.equal(input);
      } finally {
        unmount();
      }
    });

    it('shows and hides the other fields of one document when only chosen fields are shown', function () {
      setChosenFields(store.state.ns, { fields: ['city'], only: true });
      store.setState({
        docs: [
          new HadronDocument({ _id: 1, city: 'Pune', status: 'open' }),
          new HadronDocument({ _id: 2, city: 'Surat', status: 'paid' }),
        ],
        start: 1,
        end: 2,
        status: 'fetchedInitial',
        view: 'List',
      });
      const { unmount } = renderDocuments();
      try {
        expect(screen.queryByText('status')).to.equal(null);
        fireEvent.click(
          screen.getAllByRole('button', { name: '2 more fields' })[0]
        );
        expect(screen.getAllByText('status')).to.have.length(1);
        fireEvent.click(screen.getByRole('button', { name: 'Fewer fields' }));
        expect(screen.queryByText('status')).to.equal(null);
      } finally {
        unmount();
        setChosenFields(store.state.ns, { fields: ['_id'], only: false });
      }
    });

    it('starts Count values with the applied Find scope only when selected', async function () {
      const docs = [new HadronDocument({ _id: 1, status: 'open' })];
      const filter = { location: 'Pune' };
      const collation = { locale: 'en', strength: 2 };
      const result = {
        buckets: [{ _id: { type: 'string', value: 'open' }, count: 2000 }],
        totals: [{ total: 2000, missing: 0, null: 0, skipped: 0 }],
      };
      const aggregate = sinon
        .stub(store.dataService, 'aggregate')
        .resolves([result]);
      const oldPreferences = store.preferences.getPreferences();
      const limits = sinon.stub(store.preferences, 'getPreferences').returns({
        ...oldPreferences,
        maxTimeMS: 3000,
        maxTimeMSEnvLimit: 1000,
      });
      store.setState({
        docs,
        start: 1,
        end: 1,
        status: 'fetchedCustom',
        view: 'List',
        displayedQuery: { filter, collation, maxTimeMS: 2000 },
      });
      const { unmount } = renderDocuments();
      try {
        fireEvent.contextMenu(screen.getByText('status'));
        expect(aggregate).not.to.have.been.called;
        fireEvent.click(screen.getByText('Count values'));
        await screen.findByText('first 2,000 documents');
        const [, pipeline, options, execution] = aggregate.firstCall.args;
        expect(pipeline.slice(0, 2)).to.deep.equal([
          { $match: filter },
          { $limit: 2000 },
        ]);
        expect(options).to.include({ maxTimeMS: 1000, allowDiskUse: false });
        expect(options?.collation).to.deep.equal(collation);
        expect(execution?.abortSignal).to.be.instanceOf(AbortSignal);
        fireEvent.click(screen.getByRole('button', { name: 'Count all' }));
        expect(screen.getByText(/Stops after 1 second/)).to.exist;
      } finally {
        unmount();
        aggregate.restore();
        limits.restore();
      }
    });

    it('blocks Add to filter while a Count values draft is invalid', async function () {
      const aggregate = sinon.stub(store.dataService, 'aggregate').resolves([
        {
          buckets: [{ _id: { type: 'string', value: 'open' }, count: 1 }],
          totals: [{ total: 1, missing: 0, null: 0, skipped: 0 }],
        },
      ]);
      store.setState({
        docs: [new HadronDocument({ _id: 1, status: 'open' })],
        start: 1,
        end: 1,
        status: 'fetchedCustom',
        view: 'List',
        displayedQuery: { filter: {} },
      });
      const { unmount } = renderDocuments();
      try {
        fireEvent.contextMenu(screen.getByText('status'));
        fireEvent.click(screen.getByText('Count values'));
        await screen.findByText('all 1 document', {}, { timeout: 4000 });
        const add = screen.getByRole('button', {
          name: 'Add "open" (string) to filter',
        });
        expect(add).not.to.have.attribute('disabled');
        const input = screen.getByTestId('query-bar-option-filter-input');
        await setCodemirrorEditorValue(input, '{');
        await screen.findByText('Fix the invalid filter first.');
        expect(add).to.have.attribute('disabled');
        fireEvent.click(add);
        expect(input.textContent).to.include('{');
        expect(input.textContent).not.to.include('open');
      } finally {
        unmount();
        aggregate.restore();
      }
    });

    it('stops loading more documents and keeps the displayed rows, count request and query facts', function () {
      const docs = [
        new HadronDocument({ _id: 1 }),
        new HadronDocument({ _id: 2 }),
      ];
      const abortController = new AbortController();
      const refreshController = new AbortController();
      store.refreshController = refreshController;
      store.setState({
        docs,
        start: 1,
        end: 2,
        count: 30,
        loadingMore: 23,
        loadingCount: true,
        queryIndex: 'status_1',
        queryTimeMS: 38,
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
        expect(refreshController.signal.aborted).to.be.false;
        expect(store.state.loadingCount).to.be.true;
        expect(screen.getByText(/38 ms · index status_1/)).to.exist;
        expect(store.state.docs).to.equal(docs);
        expect(store.state.status).to.equal('fetchedInitial');
        expect(count.textContent).to.equal('1–2 of 30');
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

      it('keeps the collection estimate when the exact count fails', async function () {
        mockQueryBar.getLastAppliedQuery.returns({ skip: 3 });
        const reply = Promise.withResolvers<{ count: number }[]>();
        sinon.stub(dataService, 'aggregate').returns(reply.promise);
        const pending = store.refreshDocuments(true);
        expect(store.state.estimatedCount).to.equal(7);
        await pending;
        const countFinished = waitForState(
          store,
          (state) => expect(state.loadingCount).to.be.false
        );
        reply.reject(new Error('Count timed out'));
        await countFinished;
        expect(store.state.count).to.be.null;
        expect(store.state.estimatedCount).to.equal(7);
      });

      it('reads the winning index after Find publishes the documents', async function () {
        mockQueryBar.getLastAppliedQuery.returns({
          filter: { name: 'testing1' },
        });
        const explain = sinon.stub(dataService, 'explainFind').callsFake(() => {
          expect(store.state.docs).to.have.length(1);
          expect(store.state.queryTimeMS).to.be.a('number');
          return Promise.resolve({
            queryPlanner: {
              namespace: 'compass-crud.test',
              winningPlan: {
                stage: 'IXSCAN',
                indexName: 'name_1',
                keyPattern: { name: 1 },
              },
            },
          });
        });
        const indexReady = waitForState(store, (state) =>
          expect(state.queryIndex).to.equal('name_1')
        );
        await Promise.all([store.refreshDocuments(true), indexReady]);
        expect(explain).to.have.been.calledOnce;
        expect(explain.firstCall.args[3]?.explainVerbosity).to.equal(
          'queryPlanner'
        );
      });

      it('uses the query limit for Count again and ignores a reply after Stop', async function () {
        mockQueryBar.getLastAppliedQuery.returns({
          filter: { name: 'testing1' },
          maxTimeMS: 20_000,
        });
        const aggregate = sinon.stub(dataService, 'aggregate');
        aggregate.onFirstCall().rejects(new Error('Count timed out'));
        const reply = Promise.withResolvers<{ count: number }[]>();
        aggregate.onSecondCall().returns(reply.promise);

        await store.refreshDocuments(true);
        expect(aggregate.firstCall.args[2]?.maxTimeMS).to.equal(5_000);
        const pending = store.retryCount();
        expect(aggregate.secondCall.args[2]?.maxTimeMS).to.equal(20_000);
        expect(store.state.retryingCount).to.be.true;
        store.stopCountRetry();
        expect(aggregate.secondCall.args[3]?.abortSignal?.aborted).to.be.true;
        reply.resolve([{ count: 1 }]);
        await pending;
        expect(store.state.count).to.be.null;
        expect(store.state.docs).to.have.length(1);
      });

      it('retries the failed Find with a one-time limit capped by Settings', async function () {
        await preferences.savePreferences({ maxTimeMS: 120_000 });
        sinon.stub(dataService, 'fetchShardKey').resolves({});
        const query = { filter: { name: 'testing1' }, maxTimeMS: 10 };
        mockQueryBar.getLastAppliedQuery.returns(query);
        const find = sinon.stub(dataService, 'find');
        find.onFirstCall().rejects(
          Object.assign(new Error('timed out'), {
            name: 'MongoServerError',
            code: 50,
          })
        );
        find.resolves([]);

        await store.refreshDocuments(true);
        expect(store.state.canRetryFind).to.be.true;
        await store.retryTimedOutFind();
        await store.refreshDocuments(true);
        expect(find.args.map((args) => args[2]?.maxTimeMS)).to.deep.equal([
          10, 120_000, 10,
        ]);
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
        const explain = sinon.stub(dataService, 'explainFind').callsFake(() => {
          expect(store.state.docs).to.have.length(25);
          return reply.promise.then(() => ({}));
        });
        const keys = sinon.stub(dataService, 'fetchShardKey').resolves({});
        const cursor = sinon
          .stub(dataService, 'findCursor')
          .callsFake(async function* () {
            for (let i = 0; i < 25; i++) yield { i };
            await reply.promise;
            yield { i: 25 };
          });
        const pending = store.refreshDocuments(true);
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

      it('stops a tail without losing the displayed rows and cancels the count', async function () {
        mockQueryBar.getLastAppliedQuery.returns({ project: { i: 1 } });
        const first = waitForState(store, (state) =>
          expect(state.loadingMore).to.equal(75)
        );
        const reply = Promise.withResolvers<{ count: number }[]>();
        const count = sinon
          .stub(dataService, 'aggregate')
          .returns(reply.promise);
        const request = store.refreshDocuments();
        await first;
        const { docs, status, abortController } = store.state;
        store.cancelOperation();
        await request;
        expect(count.firstCall.args[3]?.abortSignal?.aborted).to.be.true;
        reply.resolve([{ count: 1000 }]);
        await delay(0);
        expect(store.state.loadingCount).to.be.false;
        expect(abortController?.signal.aborted).to.be.true;
        expect(store.state.status).to.equal(status);
        expect(store.state.docs).to.equal(docs);
        expect(store.state.end).to.equal(25);
        expect(store.state.loadingMore).to.equal(0);
        expect(store.state.error).to.be.null;
        expect(store.state.count).to.be.null;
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
        bsonRegExp: true,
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
        bsonRegExp: true,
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
        bsonRegExp: true,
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
        bsonRegExp: true,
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
        bsonRegExp: true,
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

    it('saves the same generated value that was previewed', async function () {
      mockQueryBar.getLastAppliedQuery.returns({ filter: { field: 1 } });
      await store.refreshDocuments();
      store.setState({ isUpdatePreviewSupported: true });
      const preview = sinon
        .stub(dataService, 'previewUpdate')
        .resolves({ changes: [] });
      await store.openBulkUpdateModal('{ $set: { token: ObjectId() } }');
      await store.saveUpdateQuery('my-query');
      expect(preview).to.have.been.calledOnce;
      expect(saveQueryStub.firstCall.args[0].update).to.deep.equal(
        preview.firstCall.args[2]
      );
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
        _connectionId: connectionInfoRef.current.id,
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
