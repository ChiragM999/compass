import React from 'react';
import { expect } from 'chai';
import Sinon from 'sinon';
import {
  act,
  renderWithConnections,
  cleanup,
  screen,
  waitFor,
  userEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import { WorkspaceTab } from '@mongodb-js/compass-components';
import {
  prepareProductionUnlock,
  setProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { useOpenWorkspace } from './provider';
import type { AnyWorkspacePlugin } from './components/workspaces-provider';
import WorkspacesPlugin, { WorkspacesProvider } from './index';

function mockWorkspace(name: string) {
  return {
    name,
    provider: function Component({
      children,
      props,
    }: {
      children?: React.ReactNode;
      props?: any;
    }) {
      return <div {...props}>{children}</div>;
    },
    content: function Component() {
      return <>{name}</>;
    },
    header: function Component(props: any) {
      return (
        <WorkspaceTab
          {...props}
          name={props.namespace ?? name}
          title={props.namespace ?? name}
          iconGlyph="Home"
          type={name}
        />
      );
    },
  } as unknown as AnyWorkspacePlugin;
}

const TEST_CONNECTION_INFO = {
  id: '1',
  favorite: {
    name: 'Test Connection',
  },
  connectionOptions: {
    connectionString: 'mongodb://localhost:27017',
  },
};

describe('WorkspacesPlugin', function () {
  const sandbox = Sinon.createSandbox();
  const instancesManager = new TestMongoDBInstanceManager();
  const Plugin = WorkspacesPlugin.withMockServices(
    { instancesManager },
    { disableChildPluginRendering: true }
  );
  const onTabChangeSpy = sandbox.spy();
  let openFns: ReturnType<typeof useOpenWorkspace>;

  async function renderPlugin(
    additionalConnections: (typeof TEST_CONNECTION_INFO)[] = []
  ) {
    function OpenWorkspaceFnsGetter() {
      // exposed outside of render loop for testing
      // eslint-disable-next-line react-hooks/globals
      openFns = useOpenWorkspace();
      return null;
    }
    const result = renderWithConnections(
      <WorkspacesProvider
        value={[
          mockWorkspace('Welcome'),
          mockWorkspace('My Queries'),
          mockWorkspace('Databases'),
          mockWorkspace('Performance'),
          mockWorkspace('Collections'),
          mockWorkspace('Collection'),
        ]}
      >
        <Plugin
          onActiveWorkspaceTabChange={onTabChangeSpy}
          // Using modals renderer to get access to the real workspaces methods
          renderModals={() => {
            return <OpenWorkspaceFnsGetter></OpenWorkspaceFnsGetter>;
          }}
        ></Plugin>
      </WorkspacesProvider>,
      {
        connections: [TEST_CONNECTION_INFO, ...additionalConnections],
        connectFn() {
          return {
            listDatabases() {
              return Promise.resolve([
                // Mock the databases and collections so we don't trigger the onNamespaceNotFound
                // fallback handler which redirects collections to the databases view.
                {
                  _id: 'db',
                  name: 'db',
                  inferred_from_privileges: false,
                  collection_count: 0,
                  document_count: 0,
                  index_count: 0,
                  storage_size: 0,
                  data_size: 0,
                  index_size: 0,
                },
              ]);
            },
            listCollections() {
              return Promise.resolve(
                Array.from({
                  length: 3,
                }).map((_, index) => ({
                  _id: `db.coll${index}`,
                  name: `coll${index}`,
                  database: 'db',
                  type: 'collection',
                })) as any
              );
            },
          };
        },
      }
    );
    await result.connectionsStore.actions.connect(TEST_CONNECTION_INFO);
    for (const connection of additionalConnections) {
      await result.connectionsStore.actions.connect(connection);
    }
  }

  afterEach(function () {
    (openFns as any) = null;
    sandbox.restore();
    sandbox.resetHistory();
    cleanup();
  });

  const tabs = [
    ['My Queries', () => openFns.openMyQueriesWorkspace()],
    ['Databases', () => openFns.openDatabasesWorkspace('1')],
    ['Performance', () => openFns.openPerformanceWorkspace('1')],
    ['db', () => openFns.openCollectionsWorkspace('1', 'db')],
    ['db.coll0', () => openFns.openCollectionWorkspace('1', 'db.coll0')],
  ] as const;

  for (const suite of tabs) {
    const [tabName, fn] = suite;
    it(`should open "${tabName}" tab when corresponding open method is called`, async function () {
      await renderPlugin();
      fn();
      await waitFor(() => {
        expect(screen.getByRole('tab', { name: tabName })).to.exist;
      });
    });
  }

  it('should switch tabs when tab is clicked', async function () {
    await renderPlugin();

    expect(onTabChangeSpy).to.have.been.calledWith(null);

    openFns.openCollectionWorkspace('1', 'db.coll0', { newTab: true });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'db.coll0' })).to.exist;
    });

    openFns.openCollectionWorkspace('1', 'db.coll1', { newTab: true });
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'db.coll1' })).to.exist;
    });

    openFns.openCollectionWorkspace('1', 'db.coll2', { newTab: true });

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'db.coll2' })).to.have.attribute(
        'aria-selected',
        'true'
      );
    });

    userEvent.click(screen.getByRole('tab', { name: 'db.coll0' }));

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'db.coll2' })).to.have.attribute(
        'aria-selected',
        'false'
      );
      expect(screen.getByRole('tab', { name: 'db.coll0' })).to.have.attribute(
        'aria-selected',
        'true'
      );
    });

    expect(onTabChangeSpy).to.have.been.calledWithMatch({
      type: 'Collection',
      namespace: 'db.coll1',
    });
  });

  it('shows each visible split connection’s own Production status', async function () {
    const otherConnection = {
      ...TEST_CONNECTION_INFO,
      id: 'production-split-test',
      favorite: { name: 'Other connection with a long name '.repeat(4).trim() },
    };
    await renderPlugin([otherConnection]);
    const firstId = TEST_CONNECTION_INFO.id;
    const otherId = otherConnection.id;
    try {
      act(() => {
        setProductionProtection(firstId, true);
        openFns.openCollectionWorkspace(firstId, 'db.coll0');
        openFns.openCollectionWorkspace(otherId, 'db.coll1', {
          splitView: true,
        });
      });

      const firstIndicator = await screen.findByTestId(
        'workspace-production-indicator'
      );
      expect(firstIndicator).to.contain.text('Writes locked');
      expect(firstIndicator).to.contain.text(
        TEST_CONNECTION_INFO.favorite.name
      );
      const firstSide = firstIndicator.closest('[data-strip-side]');
      expect(firstSide).to.have.attribute('data-strip-side', 'left');

      act(() => {
        setProductionProtection(otherId, true);
        prepareProductionUnlock(otherId)();
      });

      const otherIndicator = screen
        .getAllByTestId('workspace-production-indicator')
        .find((element) =>
          within(element).queryByTitle(otherConnection.favorite.name)
        );
      expect(otherIndicator).to.contain.text('Writes unlocked until');
      expect(
        otherIndicator?.querySelector('time')?.getAttribute('datetime')
      ).to.be.a('string');
      expect(otherIndicator?.closest('[data-strip-side]')).to.have.attribute(
        'data-strip-side',
        'right'
      );
      expect(firstIndicator).to.contain.text('Writes locked');
    } finally {
      act(() => {
        setProductionProtection(firstId, false);
        setProductionProtection(otherId, false);
      });
    }
  });
});
