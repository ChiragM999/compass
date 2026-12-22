import React from 'react';
import { expect } from 'chai';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { render, screen } from '@mongodb-js/testing-library-compass';
import { IsVisibleWorkspaceTabContext } from '@mongodb-js/compass-workspaces/provider';
import type { CollectionStats } from '../modules/collection-stats';
import PipelineBuilderInputDocuments from './pipeline-builder-input-documents';

const loadingLabel = 'Loading document count';
const inputDocuments = {
  documents: [],
  isExpanded: false,
  isLoading: false,
  count: 0,
};

function preview(collectionStats: CollectionStats, visible = true) {
  const store = createStore(() => ({ collectionStats, inputDocuments }));
  return (
    <Provider store={store}>
      <IsVisibleWorkspaceTabContext.Provider value={visible}>
        <PipelineBuilderInputDocuments />
      </IsVisibleWorkspaceTabContext.Provider>
    </Provider>
  );
}

describe('PipelineBuilderInputDocuments', function () {
  it('shows a spinner until the document count arrives', function () {
    const { rerender } = render(preview({ status: 'fetching' }));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(preview({ status: 'ready', document_count: 1 }));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('1')).to.exist;
    expect(screen.getByText('Document')).to.exist;
  });

  it('shows N/A when statistics fail', function () {
    const { rerender } = render(preview({ status: 'fetching' }));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(preview({ status: 'error' }));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
    expect(screen.getByText('N/A')).to.exist;
  });

  it('removes the spinner when the sub-tab is hidden', function () {
    const stats: CollectionStats = { status: 'fetching' };
    const { rerender } = render(preview(stats));
    expect(screen.getByRole('status', { name: loadingLabel })).to.exist;
    rerender(preview(stats, false));
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
  });

  it('does not show a spinner when statistics are disabled', function () {
    render(preview({ status: 'fetching' }), {
      preferences: { enableDbAndCollStats: false },
    });
    expect(screen.queryByRole('status', { name: loadingLabel })).not.to.exist;
  });
});
