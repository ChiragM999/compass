import sinon from 'sinon';
import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import { AppRegistry } from '@mongodb-js/compass-app-registry';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import { expect } from 'chai';
import { waitFor } from '@mongodb-js/testing-library-compass';
import { activatePlugin } from './query-bar-store';

describe('createQueryWithHistoryAutocompleter', function () {
  let preferences: PreferencesAccess;
  let loadAllStub: sinon.SinonStub;
  beforeEach(async function () {
    loadAllStub = sinon.stub();
    preferences = await createSandboxFromDefaultPreferences();
  });
  afterEach(function () {
    sinon.restore();
  });
  function activate(query: Record<string, unknown>) {
    return activatePlugin(
      {
        namespace: 'test.coll',
        ...query,
        isReadonly: true,
        serverVersion: '6.0.0',
        isSearchIndexesSupported: true,
        isTimeSeries: false,
        isClustered: false,
        isFLE: false,
        isDataLake: false,
        isAtlas: false,
      },
      {
        localAppRegistry: new AppRegistry(),
        globalAppRegistry: new AppRegistry(),
        dataService: {
          sample: sinon.stub().resolves([{ _id: 42 }]),
          getConnectionString: sinon.stub().returns({
            hosts: ['localhost:27017'],
          }),
        },
        recentQueryStorageAccess: {
          getStorage: () => ({
            loadAll: loadAllStub,
          }),
        },
        favoriteQueryStorageAccess: {
          getStorage: () => ({
            loadAll: loadAllStub,
          }),
        },
        atlasAiService: {},
        preferences,
        logger: createNoopLogger(),
        track: createNoopTrack(),
        instance: { isWritable: true, on: sinon.stub() },
      } as any,
      {
        on: () => {},
        cleanup: () => {},
        addCleanup: () => {},
      } as any
    );
  }

  it('applies the query of a saved update, even without applyQuery', function () {
    const { store } = activate({
      query: { filter: { _id: 42 }, update: { $set: { a: 1 } } },
    });
    expect(
      store.getState().queryBar.lastAppliedQuery.query.crud?.filter
    ).to.deep.equal({ _id: 42 });
  });

  it('keeps the time limit only of a query that runs at once', async function () {
    const query = { filter: { a: 1 }, maxTimeMS: 5000 };
    const { store } = activate({ query, applyQuery: true });
    expect(
      store.getState().queryBar.lastAppliedQuery.query.crud?.maxTimeMS
    ).to.equal(5000);
    await waitFor(() =>
      expect(store.getState().queryBar.fields.maxTimeMS.value).to.equal(5000)
    );
    expect(
      activate({ query }).store.getState().queryBar.fields.maxTimeMS.string
    ).to.equal('');
  });

  it('drops removed Recents without reading any files', async function () {
    let removed: ((id?: string) => void) | undefined;
    Object.assign(preferences, {
      queryHistory: {
        onRecentsRemoved(listener: (id?: string) => void) {
          removed = listener;
          return () => {};
        },
        onSizeChanged() {
          throw new Error('Tabs must not follow the size of the history');
        },
      },
    });
    const recents = ['1', '2'].map((_id) => ({
      _id,
      _ns: 'test.coll',
      _lastExecuted: new Date(),
      filter: { _id },
    }));
    loadAllStub.resolves(recents);
    const { store } = activate({});
    const ids = () =>
      store.getState().queryBar.recentQueries.map(({ _id }) => _id);
    await waitFor(() => expect(ids()).to.deep.equal(['1', '2']));
    loadAllStub.resetHistory();
    removed?.('1');
    expect(ids()).to.deep.equal(['2']);
    removed?.();
    expect(ids()).to.deep.equal([]);
    expect(loadAllStub).not.to.have.been.called;
  });

  it('reads Recents again when they were removed during a load', async function () {
    let removed: (() => void) | undefined;
    Object.assign(preferences, {
      queryHistory: {
        onRecentsRemoved(listener: () => void) {
          removed = listener;
          return () => {};
        },
      },
    });
    let finishFirst: ((recents: unknown[]) => void) | undefined;
    loadAllStub.resolves([]);
    loadAllStub.onFirstCall().returns(
      new Promise((resolve) => {
        finishFirst = resolve;
      })
    );
    const { store } = activate({});
    removed?.();
    finishFirst?.([
      { _id: '1', _ns: 'test.coll', _lastExecuted: new Date(), filter: {} },
    ]);
    await waitFor(
      () =>
        expect(store.getState().queryBar.recentQueryRequestId).to.be.undefined
    );
    expect(store.getState().queryBar.recentQueries).to.deep.equal([]);
  });

  it('initializes query text before validation and fetches saved queries on activation', async function () {
    const { store } = activate({
      query: { filter: { _id: 42 } },
      applyQuery: true,
    });
    expect(store.getState().queryBar.fields.filter.string).to.equal(
      '{ _id: 42 }'
    );
    // Applied before validation, for the first page of documents
    expect(
      store.getState().queryBar.lastAppliedQuery.query.crud?.filter
    ).to.deep.equal({ _id: 42 });
    await waitFor(() => {
      expect(loadAllStub).to.have.been.calledTwice;
      expect(store.getState().queryBar.fields.filter.value).to.deep.equal({
        _id: 42,
      });
    });
  });
});
