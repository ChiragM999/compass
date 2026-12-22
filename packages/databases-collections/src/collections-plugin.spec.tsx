import React from 'react';
import { createStatsLoader } from './stores/collections-store';
import { MongoDBInstance } from '@mongodb-js/mongodb-instance-model';
import type { RenderWithConnectionsResult } from '@mongodb-js/testing-library-compass';
import {
  render,
  screen,
  cleanup,
  waitFor,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import Sinon from 'sinon';
import {
  type PreferencesAccess,
  createSandboxFromDefaultPreferences,
} from '@mongodb-js/compass-preferences-model';
import { CollectionsWorkspaceTab } from './';

describe('Collections [Plugin]', function () {
  let dataService: any;
  let mongodbInstance: Sinon.SinonSpiedInstance<MongoDBInstance>;
  let appRegistry: Sinon.SinonSpiedInstance<
    RenderWithConnectionsResult['globalAppRegistry']
  >;
  let preferences: PreferencesAccess;

  beforeEach(async function () {
    preferences = await createSandboxFromDefaultPreferences();
    mongodbInstance = Sinon.spy(
      new MongoDBInstance({
        databases: [
          {
            _id: 'foo',
            name: 'foo',
            collections: [],
          },
        ],
        topologyDescription: { type: 'ReplicaSetWithPrimary' },
        preferences,
      } as any)
    );
    for (const db of mongodbInstance.databases) {
      Sinon.spy(db);
    }

    dataService = {
      listCollections() {
        return Promise.resolve([
          { _id: 'foo.bar', name: 'bar' },
          { _id: 'foo.buz', name: 'buz' },
        ]);
      },
    };
  });

  afterEach(function () {
    mongodbInstance.removeAllListeners();
    Sinon.resetHistory();
    cleanup();
  });

  it('limits stats requests and replaces pending rows on scroll', async function () {
    const database = mongodbInstance.databases.get('foo');
    if (!database) throw new Error('No test database');
    const release: (() => void)[] = [];
    const requests = Array.from({ length: 8 }, (_, i) => {
      const collection = database.collections.add({
        _id: 'foo.c' + i,
        name: 'c' + i,
      });
      return Sinon.stub(collection, 'fetch').callsFake(
        () => new Promise<void>((resolve) => release.push(resolve))
      );
    });
    const stats = createStatsLoader(database, dataService);
    stats.show(['foo.c0', 'foo.c1', 'foo.c2', 'foo.c3', 'foo.c4', 'foo.c5']);
    expect(release).to.have.length(4);
    stats.show(['foo.c6']);
    release[0]();
    await Promise.resolve();
    expect(requests[4]).not.to.have.been.called;
    expect(requests[5]).not.to.have.been.called;
    expect(requests[6]).to.have.been.calledOnce;
    expect(requests[7]).not.to.have.been.called;
    release.forEach((resolve) => resolve());
  });

  it('asks again once for statistics that failed before the tab opened', async function () {
    const database = mongodbInstance.databases.get('foo');
    if (!database) throw new Error('No test database');
    const collection = database.collections.add({
      _id: 'foo.orders',
      name: 'orders',
      status: 'error',
    });
    const fetch = Sinon.stub(collection, 'fetch').resolves();
    const stats = createStatsLoader(database, dataService);
    stats.show(['foo.orders']);
    await Promise.resolve();
    stats.show([]);
    stats.show(['foo.orders']);
    expect(fetch).to.have.been.calledOnce;
  });

  describe('with loaded collections', function () {
    before(() => {
      process.env.COMPASS_DISABLE_VIRTUAL_TABLE_RENDERING = 'true';
    });

    beforeEach(async function () {
      const Plugin = CollectionsWorkspaceTab.provider.withMockServices({
        instance: mongodbInstance,
        database: mongodbInstance.databases.get('foo'),
        dataService,
      });

      const { globalAppRegistry } = render(
        <Plugin namespace="foo">
          <CollectionsWorkspaceTab.content namespace="foo" />
        </Plugin>
      );
      appRegistry = Sinon.spy(globalAppRegistry);

      await waitFor(() => {
        expect(screen.getByTestId('collections-list-row-bar')).to.exist;
        expect(screen.getByTestId('collections-list-row-buz')).to.exist;
      });
    });

    it('renders a list of collections', function () {
      const list = screen.getByTestId('collections-list');
      expect(
        list.querySelectorAll('[data-lgid="lg-table-row"]')
      ).to.have.lengthOf(2);
    });

    it('initiates action to create a collection', function () {
      userEvent.click(
        screen.getByRole('button', { name: /Create collection/ })
      );
      expect(appRegistry.emit).to.have.been.calledWithMatch(
        'open-create-collection',
        { ns: 'foo' },
        // this event is supposed to emit always with a connectionId and this
        // connection id is the default provided by the connectionInfoProvider
        { connectionId: 'TEST' }
      );
    });

    it('initiates action to refresh collections', function () {
      userEvent.click(screen.getByRole('button', { name: /Refresh/ }));
      // eslint-disable-next-line @typescript-eslint/unbound-method
      expect(mongodbInstance.databases.get('foo')?.fetchCollectionsDetails).to
        .have.been.called;
    });

    it('initiates action to drop a collection', function () {
      const row = screen.getByTestId('collections-list-row-bar');
      userEvent.hover(row);
      userEvent.click(
        row.querySelector('[aria-label="Delete bar"]') as Element
      );
      expect(appRegistry.emit).to.have.been.calledWithMatch(
        'open-drop-collection',
        { ns: 'foo.bar' },
        // this event is supposed to emit always with a connectionId and this
        // connection id is the default provided by the connectionInfoProvider
        { connectionId: 'TEST' }
      );
    });

    it('updates when instance model updates', async function () {
      (mongodbInstance.databases.get('foo') as any).set({
        collections: [{ _id: 'foo.testdb', name: 'testdb' }],
      });

      await waitFor(() => {
        expect(screen.queryByTestId('collections-list-row-bar')).to.not.exist;
        expect(screen.getByTestId('collections-list-row-testdb')).to.exist;
      });

      expect(screen.getByRole('button', { name: /Create collection/ })).to
        .exist;

      (mongodbInstance as any).set({
        topologyDescription: { type: 'Unknown' },
      });

      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /Create collection/ })).to
          .not.exist;
      });
    });
  });
});
