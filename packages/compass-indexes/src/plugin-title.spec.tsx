import React from 'react';
import { expect } from 'chai';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { render, screen, userEvent } from '@mongodb-js/testing-library-compass';
import type { CollectionStats } from './modules/collection-stats';
import { TabNavBar } from '@mongodb-js/compass-components';
import { IndexesTabTitle } from './plugin-title';

const loadingLabel = 'Loading index statistics';
const loading: CollectionStats = {
  status: 'fetching',
  index_count: undefined,
  index_size: undefined,
  pipeline: [],
};

function title(collectionStats: CollectionStats) {
  const store = createStore(() => ({ collectionStats }));
  return (
    <Provider store={store}>
      <TabNavBar
        aria-label="Collection tabs"
        activeTabIndex={0}
        onTabClicked={() => {}}
        tabs={[
          {
            name: 'Indexes',
            title: <IndexesTabTitle />,
            content: <p>Index list</p>,
          },
        ]}
      />
    </Provider>
  );
}

describe('IndexesTabTitle', function () {
  it('shows a spinner in the badge and tooltip until statistics arrive', async function () {
    const { rerender } = render(title(loading));
    userEvent.hover(screen.getByRole('status', { name: loadingLabel }));
    const tooltip = await screen.findByTestId('collection-stats-tooltip');
    expect(tooltip).to.contain.text(loadingLabel);
    expect(
      screen.getAllByRole('status', { name: loadingLabel })
    ).to.have.lengthOf(2);

    rerender(
      title({ ...loading, status: 'ready', index_count: 2, index_size: 200 })
    );
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('2')).to.exist;
    expect(tooltip).to.contain.text('Indexes: 2');
  });

  it('shows N/A when statistics fail', function () {
    const { rerender } = render(title(loading));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(title({ ...loading, status: 'error' }));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('N/A')).to.exist;
  });

  it('hides statistics when disabled', function () {
    render(title(loading), { preferences: { enableDbAndCollStats: false } });
    expect(screen.queryByTestId('collection-stats')).not.to.exist;
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
  });
});
