import React from 'react';
import { expect } from 'chai';
import {
  createPluginTestHelpers,
  screen,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import type { ConnectionInfo } from '@mongodb-js/compass-connections/provider';
import toNS from '@mongodb-js/mongodb-ns';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import dataModel from '../../test/fixtures/data-model-with-relationships.json';
import { DataModelingWorkspaceTab } from '..';
import { getCurrentModel, openDiagram } from '../store/diagram';
import type { MongoDBDataModelDescription } from '../services/data-model-storage';
import { reselectCollections } from '../store/reselect-collections-wizard';
import ReselectCollectionsModal from './reselect-collections-modal';

const DATA_MODEL_CONNECTION_ID = dataModel.connectionId;
const DATA_MODEL_SELECTED_COLLECTIONS = getCurrentModel(
  dataModel.edits as any
).collections.map((c) => toNS(c.ns).collection);

const MOCK_CONNECTIONS = [
  {
    id: '1',
    connectionOptions: { connectionString: 'mongodb://localhost:27017' },
  },
  {
    id: DATA_MODEL_CONNECTION_ID,
    connectionOptions: { connectionString: 'mongodb://localhost:27018' },
  },
];
const MOCK_COLLECTIONS = ['airlines', 'airports', 'users', 'coupons'];
const MOCK_DATABASES = [
  {
    _id: 'flights',
    name: 'flights',
    collections: [
      ...MOCK_COLLECTIONS.map((name) => ({
        _id: `flights.${name}`,
        name: `flights.${name}`,
      })),
      {
        _id: 'flights.airlineSummary',
        name: 'flights.airlineSummary',
        type: 'view',
      },
    ],
  },
  { _id: 'test', name: 'test', collections: [] },
];
const MOCK_DATA_SERVICE = {
  listDatabases: () => Promise.resolve(MOCK_DATABASES),
  databaseStats: () => Promise.resolve({}),
  listCollections: (db: string) =>
    Promise.resolve(MOCK_DATABASES.find((x) => x._id === db)?.collections),
};

function renderReselectCollectionsModal(props: {
  connections?: ConnectionInfo[];
  connectFn?: (info: ConnectionInfo) => any;
}) {
  const { renderWithConnections } = createPluginTestHelpers(
    DataModelingWorkspaceTab.provider.withMockServices({
      instanceManager: new TestMongoDBInstanceManager({
        databases: MOCK_DATABASES as any,
      }),
    })
  );
  const {
    plugin: { store },
    connectionsStore,
  } = renderWithConnections(<ReselectCollectionsModal />, {
    connections: props.connections || MOCK_CONNECTIONS,
    connectFn:
      props.connectFn || ((() => Promise.resolve(MOCK_DATA_SERVICE)) as any),
  });
  store.dispatch(openDiagram(dataModel as MongoDBDataModelDescription));
  return {
    store,
    connectionsStore,
  };
}

describe('ReselectCollectionsModal', function () {
  context('SELECT_CONNECTION step', function () {
    it('sets data in state when reselect collections is clicked', async function () {
      const { store } = renderReselectCollectionsModal({});
      await store.dispatch(reselectCollections());
      const state = store.getState().reselectCollections;
      expect(state.isOpen).to.be.true;
      expect(state.selectedConnectionId).to.equal(dataModel.connectionId);
      expect(state.selectedDatabase).to.equal(dataModel.database);
      expect(state.selectedCollections).to.have.members(
        DATA_MODEL_SELECTED_COLLECTIONS
      );
    });
    it('shows modal when reselecting collections', async function () {
      const { store } = renderReselectCollectionsModal({});
      await store.dispatch(reselectCollections());
      expect(screen.getByTestId('reselect-collections-modal')).to.exist;
    });
    it('shows list of connections and updates state when selected', async function () {
      const { store } = renderReselectCollectionsModal({});
      await store.dispatch(reselectCollections());
      userEvent.click(
        screen.getByRole('textbox', {
          name: /connection/i,
        })
      );
      userEvent.click(screen.getByLabelText('localhost:27018'));
      expect(
        store.getState().reselectCollections.selectedConnectionId
      ).to.equal(DATA_MODEL_CONNECTION_ID);
    });
    it('shows error when it fails to connect', async function () {
      const { store } = renderReselectCollectionsModal({
        connectFn: () => {
          return Promise.reject(new Error('Failure'));
        },
      });
      await store.dispatch(reselectCollections());
      userEvent.click(
        screen.getByRole('textbox', {
          name: /connection/i,
        })
      );
      userEvent.click(screen.getByLabelText('localhost:27018'));
      userEvent.click(screen.getByRole('button', { name: /connect/i }));

      await waitFor(() => {
        expect(screen.getByText(/failure/i)).to.exist;
      });
    });
    it('shows error when the selected database does not exist', async function () {
      const { store } = renderReselectCollectionsModal({
        connectFn: () => {
          return {
            listDatabases: () => Promise.resolve([]),
          };
        },
      });
      await store.dispatch(reselectCollections());
      userEvent.click(
        screen.getByRole('textbox', {
          name: /connection/i,
        })
      );
      userEvent.click(screen.getByLabelText('localhost:27018'));
      userEvent.click(screen.getByRole('button', { name: /connect/i }));

      await waitFor(() => {
        expect(
          screen.getByText(
            /the selected database does not exist on this connection/i
          )
        ).to.exist;
      });
    });
    it('shows SELECT_COLLECTIONS step when connection succeeds', async function () {
      const { store } = renderReselectCollectionsModal({});
      await store.dispatch(reselectCollections());
      userEvent.click(
        screen.getByRole('textbox', {
          name: /connection/i,
        })
      );
      userEvent.click(screen.getByLabelText('localhost:27018'));
      userEvent.click(screen.getByRole('button', { name: /connect/i }));

      await waitFor(() => {
        expect(store.getState().reselectCollections.isConnecting).to.equal(
          false
        );
      });

      expect(
        store.getState().reselectCollections.databaseCollections
      ).to.have.members(MOCK_COLLECTIONS);

      // We only show the collections from the database.
      for (const collection of MOCK_COLLECTIONS) {
        expect(screen.getByLabelText(collection)).to.exist;
      }
    });
  });
  context('SELECT_COLLECTIONS step', function () {
    it('shows SELECT_COLLECTIONS when its already connected', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());
      await waitFor(() => {
        return (
          store.getState().reselectCollections.step === 'SELECT_COLLECTIONS'
        );
      });

      expect(
        store.getState().reselectCollections.databaseCollections
      ).to.have.members(MOCK_COLLECTIONS);

      // We only show the collections from the database.
      for (const collection of MOCK_COLLECTIONS) {
        expect(screen.getByLabelText(collection)).to.exist;
      }
    });
    it('shows already selected collections as disabled', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      const disabledCollections = MOCK_COLLECTIONS.filter((c) =>
        DATA_MODEL_SELECTED_COLLECTIONS.includes(c)
      );
      for (const collection of disabledCollections) {
        const checkboxInput = screen.getByRole('checkbox', {
          name: collection,
        });
        expect(checkboxInput.ariaDisabled).to.equal('true');
      }
    });
    it('shows the omitted-view count and keeps views out of the selection', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      expect(screen.queryByRole('checkbox', { name: 'airlineSummary' })).not.to
        .exist;
      expect(screen.getByText('1 view is not included')).to.be.visible;
    });

    it('shows already new collections as selectable', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      const selectableCollections = MOCK_COLLECTIONS.filter(
        (c) => !DATA_MODEL_SELECTED_COLLECTIONS.includes(c)
      );
      for (const collection of selectableCollections) {
        const checkboxInput = screen.getByRole('checkbox', {
          name: collection,
        });
        expect(checkboxInput.ariaDisabled).to.equal('false');
      }
    });
    it('selects a new collection', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      // Click on a disabled one
      userEvent.click(
        screen.getByRole('checkbox', { name: 'airlines' }),
        undefined,
        {
          skipPointerEventsCheck: true,
        }
      );
      expect(
        store.getState().reselectCollections.newSelectedCollections
      ).to.deep.equal([]);

      // Click on an enabled one (users)
      userEvent.click(
        screen.getByRole('checkbox', { name: 'users' }),
        undefined,
        {
          skipPointerEventsCheck: true,
        }
      );
      expect(
        store.getState().reselectCollections.newSelectedCollections
      ).to.have.members(['users']);

      // Click on another enabled one (coupons)
      userEvent.click(
        screen.getByRole('checkbox', { name: 'coupons' }),
        undefined,
        {
          skipPointerEventsCheck: true,
        }
      );
      expect(
        store.getState().reselectCollections.newSelectedCollections
      ).to.have.members(['coupons', 'users']);
    });

    it('navigates to DIAGRAM_SETTINGS step when Next is clicked', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      // Wait for SELECT_COLLECTIONS step to appear
      await screen.findByText(/Select collections for/);

      // Select a new collection to enable the Next button
      userEvent.click(
        screen.getByRole('checkbox', { name: 'users' }),
        undefined,
        {
          skipPointerEventsCheck: true,
        }
      );

      // Click Next to go to DIAGRAM_SETTINGS
      userEvent.click(screen.getByRole('button', { name: /next/i }));

      // Verify we're on the DIAGRAM_SETTINGS step by checking for the title and buttons
      await screen.findByText('Diagram settings');
      expect(screen.getByRole('button', { name: /generate/i })).to.exist;
      expect(screen.getByRole('button', { name: /back/i })).to.exist;
    });
  });

  context('DIAGRAM_SETTINGS step', function () {
    async function navigateToDiagramSettingsStep(
      store: ReturnType<typeof renderReselectCollectionsModal>['store'],
      connectionsStore: ReturnType<
        typeof renderReselectCollectionsModal
      >['connectionsStore']
    ) {
      await connectionsStore.actions.connect(MOCK_CONNECTIONS[1]);
      await store.dispatch(reselectCollections());

      // Wait for SELECT_COLLECTIONS step to appear
      await screen.findByText(/Select collections for/);

      // Select a new collection to enable the Next button
      userEvent.click(
        screen.getByRole('checkbox', { name: 'users' }),
        undefined,
        {
          skipPointerEventsCheck: true,
        }
      );

      // Click Next to go to DIAGRAM_SETTINGS
      userEvent.click(screen.getByRole('button', { name: /next/i }));

      // Wait for DIAGRAM_SETTINGS step
      await screen.findByText('Diagram settings');
    }

    it('defaults to Automatic with a 500-document maximum', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await navigateToDiagramSettingsStep(store, connectionsStore);

      expect(
        screen.getByRole('radio', { name: 'Automatic (recommended)' })
      ).to.have.property('checked', true);
      expect(
        screen.getByRole('spinbutton', {
          name: 'Maximum documents per collection',
        })
      ).to.have.value('500');
    });

    it('allows user to change sample size', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await navigateToDiagramSettingsStep(store, connectionsStore);

      userEvent.click(screen.getByRole('radio', { name: 'Fixed number' }));
      const sampleSizeInput = await screen.findByRole('spinbutton', {
        name: 'Sample size',
      });

      userEvent.clear(sampleSizeInput);
      userEvent.type(sampleSizeInput, '50');

      await waitFor(() => {
        expect(sampleSizeInput).to.have.value('50');
      });

      userEvent.click(
        screen.getByRole('radio', { name: 'Automatic (recommended)' })
      );
      expect(screen.queryByRole('spinbutton', { name: 'Sample size' })).not.to
        .exist;
      expect(
        screen.getByRole('spinbutton', {
          name: 'Maximum documents per collection',
        })
      ).to.have.value('500');
    });

    it('navigates back to SELECT_COLLECTIONS when Back is clicked', async function () {
      const { store, connectionsStore } = renderReselectCollectionsModal({});
      await navigateToDiagramSettingsStep(store, connectionsStore);

      // Click Back to go to SELECT_COLLECTIONS
      userEvent.click(screen.getByRole('button', { name: /back/i }));

      // Verify we're back on SELECT_COLLECTIONS step by checking for the title
      await screen.findByText(/Select collections for/);
      expect(screen.getByRole('button', { name: /next/i })).to.exist;
    });
  });
});
