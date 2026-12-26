import React from 'react';
import { Provider } from 'react-redux';
import {
  act,
  cleanup,
  render,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import { setProductionProtection } from '@mongodb-js/compass-connections/provider';
import { createNoopLogger } from '@mongodb-js/compass-logging/provider';
import { createNoopTrack } from '@mongodb-js/compass-telemetry/provider';
import { configureStore } from '../stores/import-store';
import { openImport, selectImportFile } from '../modules/import';
import { createFile } from '../../test/files';
import ImportModal from './import-modal';

function renderModal() {
  const store = configureStore({
    globalAppRegistry: {},
    workspaces: {},
    logger: createNoopLogger(),
    track: createNoopTrack(),
    connections: {
      getConnectionById: () => ({ info: { id: 'TEST' } }),
    },
  } as any);
  render(
    <Provider store={store}>
      <ImportModal />
    </Provider>
  );
  return store;
}

describe('ImportModal Component', function () {
  let clickSpy: sinon.SinonSpy;

  beforeEach(function () {
    clickSpy = sinon.spy(HTMLInputElement.prototype, 'click');
  });

  afterEach(function () {
    clickSpy.restore();
    cleanup();
  });

  it('show the modal with a file button when opened without a file', async function () {
    const store = renderModal();

    store.dispatch(
      openImport({
        connectionId: 'TEST',
        namespace: 'test.coll',
        origin: 'menu',
      }) as any
    );

    expect(await screen.findByTestId('import-modal')).to.be.visible;
    expect(screen.getByRole('button', { name: /Select a file/ })).to.be.visible;
    expect(clickSpy).to.not.have.been.called;
  });

  it('keeps the import dialog open and shows the Production lock without reading the file', async function () {
    const store = renderModal();
    const connectionId = 'TEST';
    const file = createFile(['[{"value":1}]'], 'data.json');
    await act(async () => {
      store.dispatch(
        openImport({ connectionId, namespace: 'test.coll', origin: 'menu' })
      );
      await store.dispatch(selectImportFile(file));
    });
    const stream = sinon.spy(file, 'stream');

    try {
      setProductionProtection(connectionId, true);
      userEvent.click(screen.getByRole('button', { name: 'Import' }));

      expect(screen.getByTestId('import-modal')).to.be.visible;
      expect(
        screen.getByText(/Writes are locked for this production connection/)
      ).to.be.visible;
      expect(stream).not.to.have.been.called;
    } finally {
      stream.restore();
      setProductionProtection(connectionId, false);
    }
  });
});
