import React from 'react';
import Sinon from 'sinon';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import toNS from '@mongodb-js/mongodb-ns';
import { expect } from 'chai';
import {
  renderWithConnections,
  cleanup,
  screen,
  waitFor,
  userEvent,
  createDefaultConnectionInfo,
} from '@mongodb-js/testing-library-compass';
import {
  prepareProductionUnlock,
  setProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { DropNamespacePlugin } from '../index';

const mockConnectionInfo = {
  ...createDefaultConnectionInfo(),
  favorite: { name: 'Orders Production' },
};

describe('DropNamespacePlugin', function () {
  const sandbox = Sinon.createSandbox();
  let appRegistry: Sinon.SinonSpiedInstance<AppRegistry>;
  const dataService = {
    dropDatabase: sandbox.stub().resolves(true),
    dropCollection: sandbox.stub().resolves(true),
  };

  beforeEach(async function () {
    const result = renderWithConnections(
      <DropNamespacePlugin></DropNamespacePlugin>,
      {
        connections: [mockConnectionInfo],
        connectFn() {
          return dataService;
        },
      }
    );
    await result.connectionsStore.actions.connect(mockConnectionInfo);
    appRegistry = sandbox.spy(result.globalAppRegistry);
  });

  afterEach(function () {
    sandbox.resetHistory();
    cleanup();
  });

  it('should ask for confirmation and delete collection on `open-drop-collection` event', async function () {
    appRegistry.emit('open-drop-collection', toNS('test.to-drop'), {
      connectionId: mockConnectionInfo.id,
    });

    expect(
      await screen.findByText(
        'Are you sure you want to drop collection "test.to-drop"?'
      )
    ).to.exist;
    expect(screen.queryByTestId('drop-namespace-production-target')).not.to
      .exist;

    const input = screen.getByRole('textbox', {
      name: `Type "to-drop" to confirm your action`,
    });

    userEvent.type(input, 'to-drop');

    const dropButton = screen.getByRole('button', { name: 'Drop Collection' });

    userEvent.click(dropButton);

    await waitFor(() => {
      expect(screen.getByText('Collection "test.to-drop" dropped')).to.exist;
    });

    expect(dataService.dropCollection).to.have.been.calledOnceWithExactly(
      'test.to-drop'
    );
    expect(dataService.dropDatabase).to.have.not.been.called;

    expect(appRegistry.emit).to.have.been.calledWithExactly(
      'collection-dropped',
      'test.to-drop',
      { connectionId: mockConnectionInfo.id }
    );
  });

  it('should ask for confirmation and delete database on `open-drop-database` event', async function () {
    appRegistry.emit('open-drop-database', 'db-to-drop', {
      connectionId: mockConnectionInfo.id,
    });

    expect(
      await screen.findByText(
        'Are you sure you want to drop database "db-to-drop"?'
      )
    ).to.exist;

    const input = screen.getByRole('textbox', {
      name: `Type "db-to-drop" to confirm your action`,
    });

    userEvent.type(input, 'db-to-drop');

    const dropButton = screen.getByRole('button', { name: 'Drop Database' });

    userEvent.click(dropButton);

    await waitFor(() => {
      expect(screen.getByText('Database "db-to-drop" dropped')).to.exist;
    });

    expect(dataService.dropDatabase).to.have.been.calledOnceWithExactly(
      'db-to-drop'
    );
    expect(dataService.dropCollection).to.have.not.been.called;

    expect(appRegistry.emit).to.have.been.calledWithExactly(
      'database-dropped',
      'db-to-drop',
      { connectionId: mockConnectionInfo.id }
    );
  });

  it('shows the Production connection and namespace while retaining typed confirmation', async function () {
    const { id: connectionId } = mockConnectionInfo;
    try {
      setProductionProtection(connectionId, true);
      prepareProductionUnlock(connectionId)();
      appRegistry.emit('open-drop-collection', toNS('test.to-drop'), {
        connectionId,
      });

      const target = await screen.findByTestId(
        'drop-namespace-production-target'
      );
      expect(target).to.contain.text('Orders Production');
      expect(target).to.contain.text('test.to-drop');
      const dropButton = screen.getByRole('button', {
        name: 'Drop Collection',
      });
      expect(dropButton).to.have.attribute('aria-disabled', 'true');

      userEvent.type(
        screen.getByRole('textbox', { name: /Type "to-drop"/ }),
        'to-drop'
      );
      userEvent.click(dropButton);
      await waitFor(() => {
        expect(screen.getByText('Collection "test.to-drop" dropped')).to.exist;
      });
      expect(dataService.dropCollection).to.have.been.calledOnceWithExactly(
        'test.to-drop'
      );
    } finally {
      setProductionProtection(connectionId, false);
    }
  });
});
