import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Sinon from 'sinon';
import {
  cleanup,
  render,
  waitFor,
  screen,
  within,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import React from 'react';
import {
  FavoriteQueryStorageProvider,
  RecentQueryStorageProvider,
} from '@mongodb-js/my-queries-storage/provider';
import {
  createElectronFavoriteQueryStorage,
  createElectronRecentQueryStorage,
} from '@mongodb-js/my-queries-storage/electron';
import { Binary, BSON, UUID } from 'bson';
import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import { PreferencesProvider } from '@mongodb-js/compass-preferences-model/provider';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import AppRegistry from '@mongodb-js/compass-app-registry';
import type { ConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import type { AtlasAiService } from '@mongodb-js/compass-generative-ai/provider';
import { Provider } from '../../stores/context';
import { configureStore } from '../../stores/query-bar-store';
import {
  QueryBarActions,
  changeField,
  fetchRecents,
  fetchFavorites,
} from '../../stores/query-bar-reducer';
import QueryHistory from '.';

const BASE_QUERY = {
  filter: { name: 'hello' },
  project: { name: 1 },
  sort: { name: -1 },
  collation: { locale: 'en' },
  skip: 10,
  limit: 20,
};

const RECENT_QUERY = {
  _id: new UUID().toString(),
  _ns: 'sample.airbnb',
  _lastExecuted: new Date(),
  ...BASE_QUERY,
};

const FAVORITE_QUERY = {
  _id: new UUID().toString(),
  _name: 'Best query',
  _lastExecuted: new Date(),
  ...BASE_QUERY,
};

async function createStore(basepath: string) {
  const favoriteQueryStorage = createElectronFavoriteQueryStorage({ basepath });
  const recentQueryStorage = createElectronRecentQueryStorage({ basepath });
  const preferences = await createSandboxFromDefaultPreferences();

  // Create mock objects for required services
  const localAppRegistry = new AppRegistry();
  const mockAppRegistry = new AppRegistry();
  const mockConnectionInfoRef = {
    current: {
      id: 'TEST',
      title: 'Test Connection',
    },
  } as ConnectionInfoRef;
  const mockAtlasAiService = {} as AtlasAiService;

  const store = configureStore(
    {
      namespace: 'airbnb.listings',
    },
    {
      favoriteQueryStorage,
      recentQueryStorage,
      preferences,
      dataService: {
        sample() {
          return Promise.resolve([]);
        },
        listCollections() {
          return Promise.resolve([]);
        },
        collectionInfo() {
          return Promise.resolve({} as any);
        },
        collectionStats() {
          return Promise.resolve({} as any);
        },
        isListSearchIndexesSupported() {
          return Promise.resolve(true);
        },
      },
      globalAppRegistry: mockAppRegistry,
      localAppRegistry,
      logger: createNoopLogger(),
      track: createNoopTrack(),
      connectionInfoRef: mockConnectionInfoRef,
      atlasAiService: mockAtlasAiService,
      collection: {
        fetchMetadata() {
          return Promise.resolve({});
        },
      } as any,
    }
  );

  return {
    store,
    favoriteQueryStorage,
    recentQueryStorage,
    preferences,
    localAppRegistry,
  };
}

const renderQueryHistory = async (
  basepath: string,
  history?: PreferencesAccess['queryHistory']
) => {
  const data = await createStore(basepath);

  const favoriteQueryStorage = {
    getStorage: () => data.favoriteQueryStorage,
  };
  const recentQueryStorage = {
    getStorage: () => data.recentQueryStorage,
  };

  render(
    <PreferencesProvider
      value={Object.assign(data.preferences, { queryHistory: history })}
    >
      <FavoriteQueryStorageProvider value={favoriteQueryStorage}>
        <RecentQueryStorageProvider value={recentQueryStorage}>
          <Provider store={data.store}>
            <QueryHistory
              onUpdateRecentChoosen={() => {}}
              onUpdateFavoriteChoosen={() => {}}
            />
          </Provider>
        </RecentQueryStorageProvider>
      </FavoriteQueryStorageProvider>
    </PreferencesProvider>
  );
  return data;
};

describe('query-history', function () {
  let tmpDir: string;
  before(async function () {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'compass-query-history'));
  });

  after(async function () {
    await fs.rm(tmpDir, { recursive: true });
  });

  it('hides Show older when the current collection has no archived entries', async function () {
    const snapshot = Sinon.stub().resolves({ revision: 1, records: [] });
    await renderQueryHistory(tmpDir, {
      snapshot,
      add: Sinon.stub().resolves(false),
      clear: Sinon.stub().resolves(),
      remove: Sinon.stub().resolves(),
      size: Sinon.stub().resolves(0),
      onSizeChanged: () => () => undefined,
    });
    await waitFor(() => expect(snapshot.called).to.equal(true));
    expect(screen.queryByRole('button', { name: 'Show older' })).to.be.null;
  });

  it('searches archived queries and applies only entries with values as drafts', async function () {
    const query = (redacted: boolean) =>
      JSON.stringify({
        version: 2,
        text: 'status open',
        ...(!redacted && {
          bson: new Binary(
            BSON.serialize({
              filter: { status: 'open' },
              sort: [
                ['rank', 1],
                ['city', -1],
              ],
            })
          ).toString('base64'),
        }),
        redacted,
        query: {
          _id: new UUID().toString(),
          _ns: 'airbnb.listings',
          _connectionId: 'TEST',
          _lastExecuted: new Date('2026-01-01'),
          ...(redacted && { filter: { status: null } }),
        },
      });
    let notifyChange: (() => void) | undefined;
    const canUse = Sinon.stub().resolves(true);
    const snapshot = Sinon.stub().resolves({
      revision: 1,
      records: [query(false), query(true)],
    });
    const { store } = await renderQueryHistory(tmpDir, {
      snapshot,
      add: Sinon.stub().resolves(true),
      clear: Sinon.stub().resolves(),
      remove: Sinon.stub().resolves(),
      size: Sinon.stub().resolves(2),
      has: canUse,
      onSizeChanged: (listener) => {
        notifyChange = () => listener(0);
        return () => {
          notifyChange = undefined;
        };
      },
    });
    expect(await screen.findByRole('button', { name: 'Show older' })).to.be
      .visible;
    userEvent.type(
      screen.getByRole('textbox', { name: 'Search your queries' }),
      'listings status'
    );
    await screen.findByText('Values omitted');
    const [entry, withoutValues] = screen
      .getAllByTestId('archived-query-list-item')
      .map((row) => within(row).getAllByRole('button')[0]);
    expect(withoutValues.getAttribute('aria-disabled')).to.equal('true');
    userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).to.equal(entry);
    userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(store.getState().queryBar.fields.filter.value).to.deep.equal({
        status: 'open',
      })
    );
    expect(store.getState().queryBar.applyId).to.equal(0);
    expect(store.getState().queryBar.fields.sort.value).to.deep.equal([
      ['rank', 1],
      ['city', -1],
    ]);
    await store.dispatch(changeField('filter', '{}'));
    canUse.resolves(false);
    userEvent.click(entry);
    await waitFor(() =>
      expect(store.getState().queryBar.pendingHistoryRequestId).to.equal(null)
    );
    expect(store.getState().queryBar.fields.filter.value).to.deep.equal({});
    snapshot.resolves({ revision: 2, records: [] });
    notifyChange?.();
    await screen.findByText('No query found.');
    expect(screen.queryByTestId('archived-query-list-item')).to.be.null;
  });

  it('scopes Recents to a connection and applies a legacy update without its update', async function () {
    const { store, recentQueryStorage } = await renderQueryHistory(tmpDir);
    const current = {
      ...RECENT_QUERY,
      _ns: 'airbnb.listings',
      _connectionId: 'TEST',
      filter: { current: true },
    };
    const other = {
      ...current,
      _id: new UUID().toString(),
      _connectionId: 'OTHER',
      filter: { elsewhere: true },
    };
    const legacy = {
      ...RECENT_QUERY,
      _id: new UUID().toString(),
      _ns: 'airbnb.listings',
      filter: { old: true },
      sort: { old: 1 },
      update: { $set: { old: false } },
    };
    Sinon.stub(recentQueryStorage, 'loadAll').resolves([
      current,
      other,
      legacy,
    ]);
    await store.dispatch(fetchRecents());
    await store.dispatch(changeField('sort', '{ present: -1 }'));
    expect(screen.getAllByTestId('recent-query-list-item')).to.have.lengthOf(2);
    const legacyRow = screen
      .getAllByTestId('recent-query-list-item')
      .find((row) => within(row).queryByText('Connection unknown'));
    if (!legacyRow) throw new Error('Expected the legacy row');
    expect(within(legacyRow).queryByRole('button', { name: 'Open in Modal' }))
      .to.be.null;
    userEvent.click(within(legacyRow).getAllByRole('button')[0]);
    await waitFor(() =>
      expect(store.getState().queryBar.fields.filter.value).to.deep.equal({
        old: true,
      })
    );
    expect(store.getState().queryBar.fields.sort.value).to.deep.equal({
      old: 1,
    });
    expect(store.getState().queryBar.lastAppliedQuery.query.crud).to.equal(
      undefined
    );
  });

  it('shows a query it cannot store exactly without offering it', async function () {
    await renderQueryHistory(tmpDir, {
      snapshot: Sinon.stub().resolves({
        revision: 1,
        records: [
          JSON.stringify({
            version: 2,
            redacted: false,
            text: 'odd',
            display: { filter: '{ odd: /x/g }' },
            query: {
              _id: new UUID().toString(),
              _ns: 'airbnb.listings',
              _connectionId: 'TEST',
              _lastExecuted: new Date('2026-01-01'),
            },
          }),
        ],
      }),
      add: Sinon.stub().resolves(true),
      clear: Sinon.stub().resolves(),
      remove: Sinon.stub().resolves(),
      size: Sinon.stub().resolves(1),
      onSizeChanged: () => () => undefined,
    });
    userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    const row = await screen.findByTestId('archived-query-list-item');
    expect(within(row).getByText('{ odd: /x/g }')).to.be.visible;
    expect(within(row).getByText('Display only')).to.be.visible;
    expect(
      within(row).getAllByRole('button')[0].getAttribute('aria-disabled')
    ).to.equal('true');
  });

  it('says once that the last query was too large to keep', async function () {
    const { store } = await renderQueryHistory(tmpDir);
    expect(screen.queryByText(/too large to keep/)).to.be.null;
    store.dispatch({
      type: QueryBarActions.QueryTooLargeChanged,
      tooLarge: true,
    });
    expect(await screen.findByText(/too large to keep/)).to.be.visible;
    cleanup();
    expect(store.getState().queryBar.queryTooLargeToKeep).to.equal(false);
  });

  it('shows one list by date across Recents and older entries, with a star for favorites', async function () {
    const now = new Date();
    const entry = (filter: Record<string, unknown>, _lastExecuted: Date) =>
      JSON.stringify({
        version: 2,
        text: JSON.stringify(filter),
        redacted: false,
        bson: new Binary(BSON.serialize({ filter })).toString('base64'),
        query: {
          _id: new UUID().toString(),
          _ns: 'airbnb.listings',
          _connectionId: 'TEST',
          _lastExecuted,
        },
      });
    const { store, recentQueryStorage, favoriteQueryStorage } =
      await renderQueryHistory(tmpDir, {
        snapshot: Sinon.stub().resolves({
          revision: 1,
          records: [
            entry({ total: 5 }, now),
            entry({ old: true }, new Date('2026-01-02T10:00:00')),
          ],
        }),
        add: Sinon.stub().resolves(true),
        clear: Sinon.stub().resolves(),
        remove: Sinon.stub().resolves(),
        size: Sinon.stub().resolves(2),
        has: Sinon.stub().resolves(true),
        onSizeChanged: () => () => undefined,
      });
    const saved = { _ns: 'airbnb.listings', _lastExecuted: now };
    Sinon.stub(recentQueryStorage, 'loadAll').resolves([
      { ...saved, _id: 'r1', _connectionId: 'TEST', filter: { recent: 1 } },
    ]);
    Sinon.stub(favoriteQueryStorage, 'loadAll').resolves([
      {
        ...saved,
        _id: 'f1',
        _name: 'Five',
        _dateSaved: now,
        _dateModified: now,
        filter: { total: 5 },
      },
    ]);
    await store.dispatch(fetchRecents());
    await store.dispatch(fetchFavorites());
    userEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    const row = (await screen.findByText('{ total: 5 }')).closest('button');
    if (!row) throw new Error('Expected a row');
    expect(within(row).getByTitle('Favorite')).to.exist;
    expect(
      screen.getAllByRole('heading').map((heading) => heading.textContent)
    ).to.have.lengthOf(2);
    expect(screen.getAllByRole('heading')[0].textContent).to.equal('Today');
  });

  it('opens a query of another collection in the dialog only through its action', async function () {
    const { store, recentQueryStorage, localAppRegistry } =
      await renderQueryHistory(tmpDir, {
        snapshot: Sinon.stub().resolves({ revision: 1, records: [] }),
        add: Sinon.stub().resolves(true),
        clear: Sinon.stub().resolves(),
        remove: Sinon.stub().resolves(),
        size: Sinon.stub().resolves(0),
        has: Sinon.stub().resolves(true),
        onSizeChanged: () => () => undefined,
      });
    const onOpen = Sinon.stub();
    localAppRegistry.on('open-query-elsewhere', onOpen);
    Sinon.stub(recentQueryStorage, 'loadAll').resolves([
      {
        ...RECENT_QUERY,
        _ns: 'shop.orders',
        _connectionId: 'TEST',
        filter: { total: 5 },
        hint: 'total_1',
      },
    ]);
    userEvent.click(screen.getByRole('button', { name: 'Everywhere' }));
    const row = await screen.findByTestId('recent-query-list-item');
    expect(row.title).to.include('Open shop.orders to use this query.');
    userEvent.click(within(row).getAllByRole('button')[0]);
    expect(store.getState().queryBar.pendingHistoryRequestId).to.equal(null);
    userEvent.click(
      within(row).getByRole('button', { name: 'Open in other collection' })
    );
    await waitFor(() => expect(onOpen).to.have.been.calledOnce);
    expect(onOpen.firstCall.args[0]).to.deep.equal({
      namespace: 'shop.orders',
      query: { ...BASE_QUERY, filter: { total: 5 } },
      droppedHint: true,
    });
  });

  it('combines Favorites with the chosen place and keeps Clear away from them', async function () {
    const clear = Sinon.stub().resolves();
    const { favoriteQueryStorage } = await renderQueryHistory(tmpDir, {
      snapshot: Sinon.stub().resolves({ revision: 1, records: [] }),
      add: Sinon.stub().resolves(true),
      clear,
      remove: Sinon.stub().resolves(),
      size: Sinon.stub().resolves(0),
      onSizeChanged: () => () => undefined,
    });
    Sinon.stub(favoriteQueryStorage, 'loadAll').resolves([
      { ...FAVORITE_QUERY, _ns: 'shop.orders', _dateSaved: new Date() },
    ] as any);
    const favorites = screen.getByRole('button', { name: 'Favorites' });
    const everywhere = screen.getByRole('button', { name: 'Everywhere' });
    userEvent.click(favorites);
    expect(screen.queryByText('Best query')).to.be.null;
    userEvent.click(everywhere);
    expect(await screen.findByText('Best query')).to.be.visible;
    expect(favorites.getAttribute('aria-pressed')).to.equal('true');
    expect(everywhere.getAttribute('aria-pressed')).to.equal('true');
    userEvent.click(screen.getByRole('button', { name: 'Clear…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/Favorites stay\./)).to.exist;
    userEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(clear).to.have.been.calledOnce);
    expect(screen.getByText('Best query')).to.be.visible;
    userEvent.click(favorites);
    expect(favorites.getAttribute('aria-pressed')).to.equal('false');
    expect(await screen.findByText('Your recent queries will appear here.')).to
      .exist;
  });

  context('zero state', function () {
    it('in recents', async function () {
      await renderQueryHistory(tmpDir);
      expect(screen.getByText(/your recent queries will appear here\./i)).to
        .exist;
    });

    it('in favorites', async function () {
      await renderQueryHistory(tmpDir);
      userEvent.click(screen.getByRole('button', { name: 'Favorites' }));
      expect(screen.getByText(/your favorite queries will appear here\./i)).to
        .exist;
    });
  });

  context('renders list of queries', function () {
    it('recent', async function () {
      const { store, recentQueryStorage } = await renderQueryHistory(tmpDir);
      Sinon.stub(recentQueryStorage, 'loadAll').callsFake(() =>
        Promise.resolve([RECENT_QUERY] as any)
      );

      await store.dispatch(fetchRecents());

      const attrs = screen.getAllByTestId('query-history-query-attribute');
      const labels = attrs.map(
        (attr) =>
          within(attr).getByTestId('query-history-query-label').textContent
      );
      expect(labels.sort()).to.deep.equal(Object.keys(BASE_QUERY).sort());
    });

    it('favorite', async function () {
      const { store, favoriteQueryStorage } = await renderQueryHistory(tmpDir);
      Sinon.stub(favoriteQueryStorage, 'loadAll').callsFake(() =>
        Promise.resolve([FAVORITE_QUERY] as any)
      );

      await store.dispatch(fetchFavorites());
      userEvent.click(screen.getByRole('button', { name: 'Favorites' }));

      const attrs = screen.getAllByTestId('query-history-query-attribute');
      const labels = attrs.map(
        (attr) =>
          within(attr).getByTestId('query-history-query-label').textContent
      );
      expect(labels.sort()).to.deep.equal(Object.keys(BASE_QUERY).sort());
      expect(screen.getByText(/best query/i)).to.exist;
    });
  });

  context('deletes a query', function () {
    it('recent', async function () {
      const { store, recentQueryStorage } = await renderQueryHistory(tmpDir);
      Sinon.stub(recentQueryStorage, 'loadAll').callsFake(() =>
        Promise.resolve([RECENT_QUERY] as any)
      );

      await store.dispatch(fetchRecents());

      const spy = Sinon.spy(recentQueryStorage, 'delete');

      const queryCard = screen.getByTestId('recent-query-list-item');
      userEvent.hover(queryCard);

      const deleteButton = within(queryCard).getByRole('button', {
        name: 'Delete Query from List',
      });
      userEvent.click(deleteButton);

      expect(spy.calledOnce).to.be.true;
      expect(spy.firstCall.firstArg).to.equal(RECENT_QUERY._id);
    });

    it('favorite', async function () {
      const { store, favoriteQueryStorage } = await renderQueryHistory(tmpDir);
      Sinon.stub(favoriteQueryStorage, 'loadAll').callsFake(() =>
        Promise.resolve([FAVORITE_QUERY] as any)
      );

      await store.dispatch(fetchFavorites());
      userEvent.click(screen.getByRole('button', { name: 'Favorites' }));

      const spy = Sinon.spy(favoriteQueryStorage, 'delete');

      const queryCard = screen.getByTestId('favorite-query-list-item');
      userEvent.hover(queryCard);

      const deleteButton = within(queryCard).getByRole('button', {
        name: 'Delete Query from List',
      });
      userEvent.click(deleteButton);

      expect(spy.calledOnce).to.be.true;
      expect(spy.firstCall.firstArg).to.equal(FAVORITE_QUERY._id);
    });
  });

  it('saves recent query as favorite', async function () {
    const { store, recentQueryStorage, favoriteQueryStorage } =
      await renderQueryHistory(tmpDir);
    Sinon.stub(recentQueryStorage, 'loadAll').callsFake(() =>
      Promise.resolve([RECENT_QUERY] as any)
    );

    const recentQueryDeleteSpy = Sinon.spy(recentQueryStorage, 'delete');
    const favoriteQuerySaveSpy = Sinon.spy(favoriteQueryStorage, 'saveQuery');

    await store.dispatch(fetchRecents());

    const queryCard = screen.getByTestId('recent-query-list-item');
    userEvent.hover(queryCard);

    const favoriteButton = within(queryCard).getByRole('button', {
      name: 'Favorite Query',
    });
    userEvent.click(favoriteButton);

    const favoriteForm = screen.getByTestId('query-history-favorite-form');
    expect(favoriteForm).to.exist;

    userEvent.type(
      within(favoriteForm).getByRole('textbox', { name: 'Favorite Name' }),
      'compass'
    );
    userEvent.click(
      within(favoriteForm).getByTestId('recent-query-save-favorite-submit')
    );

    expect(favoriteQuerySaveSpy.calledOnce).to.be.true;
    await favoriteQuerySaveSpy.firstCall.returnValue;
    await waitFor(
      () => expect(screen.queryByTestId('recent-query-list-item')).to.be.null
    );

    expect(recentQueryDeleteSpy.calledOnce).to.be.true;
    expect(recentQueryDeleteSpy.firstCall.firstArg).to.equal(RECENT_QUERY._id);

    expect(favoriteQuerySaveSpy.calledOnce).to.be.true;
    const savedQuery = favoriteQuerySaveSpy.firstCall.firstArg;
    expect(savedQuery._name).to.equal('compass');
  });
});
