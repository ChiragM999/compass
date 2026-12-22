import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  render,
  screen,
  cleanup,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { TabNavBar } from '@mongodb-js/compass-components';
import { CrudTabTitle } from './plugin-title';
import { IsVisibleWorkspaceTabContext } from '@mongodb-js/compass-workspaces/provider';
import type { CrudStore } from './stores/crud-store';

type Stats = NonNullable<CrudStore['state']['collectionStats']>;

const unavailableStats: Stats = {
  status: 'fetching',
  document_count: undefined,
  storage_size: undefined,
  free_storage_size: undefined,
  avg_document_size: undefined,
};
const loadingLabel = 'Loading document statistics';

async function renderTitleAndOpenTooltip(collectionStats: Stats) {
  render(<CrudTabTitle collectionStats={collectionStats} />);

  // The tooltip trigger is the badge inside the stats container, so hovering the
  // container itself would not open it.
  userEvent.hover(screen.getByText('10'));

  await waitFor(() => {
    expect(screen.getByTestId('collection-stats-tooltip')).to.exist;
  });

  return screen.getByTestId('collection-stats-tooltip').textContent ?? '';
}

describe('CrudTabTitle', function () {
  afterEach(cleanup);

  it('shows the storage size when the server reported it', async function () {
    const tooltipText = await renderTitleAndOpenTooltip({
      status: 'ready',
      document_count: 10,
      storage_size: 4266,
      free_storage_size: 0,
      avg_document_size: 22,
    });

    expect(tooltipText).to.include('Documents: 10');
    expect(tooltipText).to.include('Storage Size:');
    expect(tooltipText).to.include('Avg. Size:');
  });

  it('omits the storage size when the server did not report it', async function () {
    const tooltipText = await renderTitleAndOpenTooltip({
      status: 'ready',
      document_count: 10,
      storage_size: undefined,
      free_storage_size: undefined,
      avg_document_size: 22,
    });

    expect(tooltipText).to.include('Documents: 10');
    expect(tooltipText).to.not.include('Storage Size');
    expect(tooltipText).to.include('Avg. Size:');
  });
  it('shows a spinner in the badge and tooltip until statistics arrive', async function () {
    const { rerender } = render(
      <CrudTabTitle collectionStats={unavailableStats} />
    );
    const badgeSpinner = screen.getByRole('status', { name: loadingLabel });
    userEvent.hover(badgeSpinner);
    const tooltip = await screen.findByTestId('collection-stats-tooltip');
    expect(tooltip).to.contain.text(loadingLabel);
    expect(
      screen.getAllByRole('status', { name: loadingLabel })
    ).to.have.lengthOf(2);

    rerender(
      <CrudTabTitle
        collectionStats={{
          ...unavailableStats,
          status: 'ready',
          document_count: 0,
        }}
      />
    );
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('0')).to.exist;
    expect(tooltip).to.contain.text('Documents: 0');
  });

  it('updates the Documents badge inside the tab bar', function () {
    const tabBar = (stats: Stats, visible = true) => (
      <IsVisibleWorkspaceTabContext.Provider value={visible}>
        <TabNavBar
          aria-label="Collection tabs"
          activeTabIndex={0}
          onTabClicked={() => {}}
          tabs={[
            {
              name: 'Documents',
              title: <CrudTabTitle collectionStats={stats} />,
              content: <p>Document list</p>,
            },
          ]}
        />
      </IsVisibleWorkspaceTabContext.Provider>
    );
    const { rerender } = render(tabBar(unavailableStats));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;

    rerender(tabBar({ ...unavailableStats, status: 'error' }));
    expect(screen.getByText('N/A')).to.exist;
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;

    const refreshing: Stats = { ...unavailableStats, status: 'refreshing' };
    rerender(tabBar(refreshing));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(tabBar(refreshing, false));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;

    rerender(tabBar(refreshing));
    rerender(
      tabBar({ ...unavailableStats, status: 'ready', document_count: 5 })
    );
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByRole('tab', { name: /Documents/ })).to.contain.text('5');
    expect(screen.getByText('Document list')).to.exist;
  });

  it('shows N/A when statistics fail', function () {
    const { rerender } = render(
      <CrudTabTitle collectionStats={unavailableStats} />
    );
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(
      <CrudTabTitle
        collectionStats={{ ...unavailableStats, status: 'error' }}
      />
    );
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('N/A')).to.exist;
  });

  it('hides statistics when disabled', function () {
    render(<CrudTabTitle collectionStats={unavailableStats} />, {
      preferences: { enableDbAndCollStats: false },
    });
    expect(screen.queryByTestId('collection-stats')).not.to.exist;
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
  });

  it('removes the spinner while the workspace is hidden', function () {
    const title = (visible: boolean) => (
      <IsVisibleWorkspaceTabContext.Provider value={visible}>
        <CrudTabTitle collectionStats={unavailableStats} />
      </IsVisibleWorkspaceTabContext.Provider>
    );
    const { rerender } = render(title(true));
    const spinner = screen.getByRole('status', { name: loadingLabel });
    const cancel = sinon.spy();
    Object.defineProperty(spinner, 'getAnimations', {
      value: () => [{ cancel }],
    });
    rerender(title(false));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(cancel).to.have.been.calledOnce;
    rerender(title(true));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
  });

  it('keeps the previous count while refreshing', function () {
    render(
      <CrudTabTitle
        collectionStats={{
          ...unavailableStats,
          status: 'refreshing',
          document_count: 10,
        }}
      />
    );
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('10')).to.exist;
  });
});
