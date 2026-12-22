import React from 'react';
import type { RenderConnectionsOptions } from '@mongodb-js/testing-library-compass';
import {
  createDefaultConnectionInfo,
  render,
  screen,
  userEvent,
  wait,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { registerCompassPlugin } from '@mongodb-js/compass-app-registry';
import { expect } from 'chai';
import { connectionsLocator } from './provider';

function renderCompassConnections(opts?: RenderConnectionsOptions) {
  return render(
    <div>
      {/* it's a bit weird, but testing-library-compass already renders CompassConnections for us */}
    </div>,
    opts
  );
}

describe('CompassConnections', function () {
  it('autoconnects and does not save autoconnect info when mounted', async function () {
    const { connectionsStore, connectionStorage } = renderCompassConnections({
      onAutoconnectInfoRequest() {
        return Promise.resolve({
          id: 'autoconnect',
          connectionOptions: {
            connectionString: 'mongodb://autoconnect',
          },
        });
      },
    });

    await waitFor(() => {
      expect(connectionsStore.getState().connections.byId)
        .to.have.property('autoconnect')
        .have.property('status', 'connected');
    });

    const storedConnection = await connectionStorage.load({
      id: 'autoconnect',
    });

    // autoconnect info should never be saved
    expect(storedConnection).to.eq(undefined);

    connectionsStore.actions.editConnection('autoconnect');
    expect(connectionsStore.getState()).to.have.property(
      'isEditingConnectionInfoModalOpen',
      true
    );
    await connectionsStore.actions.saveEditedConnection(
      connectionsStore.getState().connections.byId.autoconnect.info
    );
    expect(connectionsStore.getState()).to.have.property(
      'isEditingConnectionInfoModalOpen',
      false
    );
    expect(await connectionStorage.load({ id: 'autoconnect' })).to.eq(
      undefined
    );
  });

  it('asks before Edit Connection disconnects', async function () {
    const connection = createDefaultConnectionInfo();
    let canDisconnect = false;
    const Guard = registerCompassPlugin(
      {
        name: 'Guard',
        component: () => null,
        activate(_props, { connections }, { addCleanup, cleanup }) {
          addCleanup(
            connections.addBeforeDisconnectHandler(() => canDisconnect)
          );
          return { store: { state: {} }, deactivate: cleanup };
        },
      },
      { connections: connectionsLocator }
    );
    const { connectionsStore } = render(<Guard />, {
      connections: [connection],
    });
    const getStatus = () =>
      connectionsStore.getState().connections.byId[connection.id].status;
    await connectionsStore.actions.connect(connection);
    connectionsStore.actions.editConnection(connection.id);
    const button = await screen.findByRole('button', { name: 'Disconnect' });
    userEvent.click(button);
    await wait(10);
    expect(getStatus()).to.equal('connected');
    canDisconnect = true;
    userEvent.click(button);
    await waitFor(() => expect(getStatus()).to.equal('disconnected'));
  });

  it('cleans-up connections when unmounted', async function () {
    const conn1 = createDefaultConnectionInfo();
    const conn2 = createDefaultConnectionInfo();

    const result = renderCompassConnections({ connections: [conn1, conn2] });

    await result.connectionsStore.actions.connect(conn1);

    expect(
      result.connectionsStore.getState().connections.byId[conn1.id]
    ).to.have.property('status', 'connected');

    result.unmount();

    expect(
      result.connectionsStore.getState().connections.byId[conn1.id]
    ).to.have.property('status', 'disconnected');
  });
});
