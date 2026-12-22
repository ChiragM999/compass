import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import AppRegistry, {
  AppRegistryProvider,
} from '@mongodb-js/compass-app-registry';
import {
  createDefaultConnectionInfo,
  renderWithActiveConnection,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { ExplainPlanCollectionTabModal } from './lazy-plugins';

const metadata = {
  namespace: 'shop.orders',
  isReadonly: false,
  isTimeSeries: false,
  isClustered: false,
  isFLE: false,
  isSearchIndexesSupported: false,
  isDataLake: false,
  isAtlas: false,
  serverVersion: '8.0.0',
};

describe('lazy plugins', function () {
  before(async function () {
    // The first load compiles the package, which takes longer than a click waits
    this.timeout(60_000);
    await import('@mongodb-js/compass-explain-plan');
  });

  it('starts one explain per click after the tab was unmounted', async function () {
    const localAppRegistry = new AppRegistry();
    const explainFind = sinon.stub().rejects(new Error('stubbed'));
    const tab = (
      <AppRegistryProvider
        localAppRegistry={localAppRegistry}
        deactivateOnUnmount={false}
      >
        <ExplainPlanCollectionTabModal {...metadata} />
      </AppRegistryProvider>
    );
    const { rerender } = await renderWithActiveConnection(
      tab,
      createDefaultConnectionInfo(),
      {
        connectFn: () => ({
          explainFind,
          isCancelError: (error): error is Error => error === undefined,
        }),
      }
    );
    const explain = () =>
      localAppRegistry.emit('open-explain-plan-modal', { query: {} });
    explain();
    await waitFor(() => expect(explainFind).to.have.been.calledOnce);
    rerender(<div />);
    rerender(tab);
    explain();
    await waitFor(() => expect(explainFind).to.have.been.calledTwice);
    // The dialog mounts later and must not repeat the click
    await waitFor(
      () =>
        expect(document.querySelector('[data-testid="explain-plan-modal"]')).to
          .exist
    );
    expect(explainFind).to.have.been.calledTwice;
  });
});
