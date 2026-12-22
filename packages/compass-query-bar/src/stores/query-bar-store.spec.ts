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
