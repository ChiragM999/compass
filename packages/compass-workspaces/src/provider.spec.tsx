import React from 'react';
import { expect } from 'chai';
import { act, render, screen } from '@mongodb-js/testing-library-compass';
import type { WorkspaceTab } from '@mongodb-js/workspace-info';
import { WorkspacesServiceProvider, useActiveWorkspace } from './provider';

function ActiveTab() {
  const tab = useActiveWorkspace();
  return <div>{tab?.type === 'Collection' ? tab.subTab : tab?.id}</div>;
}

describe('useActiveWorkspace', function () {
  it('subscribes to the injected service and unsubscribes on unmount', function () {
    let active: WorkspaceTab = { type: 'Welcome', id: 'first' };
    const listeners = new Set<() => void>();
    const noop = () => {};
    const service = {
      getActiveWorkspace: () => ({ ...active }),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      openMyQueriesWorkspace: noop,
      openDataModelingWorkspace: noop,
      openShellWorkspace: noop,
      openDatabasesWorkspace: noop,
      openPerformanceWorkspace: noop,
      openCollectionsWorkspace: noop,
      openCollectionWorkspace: noop,
      openCollectionWorkspaceSubtab: noop,
      openEditViewWorkspace: noop,
    };
    const { unmount } = render(
      <WorkspacesServiceProvider value={service}>
        <ActiveTab />
      </WorkspacesServiceProvider>
    );
    expect(screen.getByText('first')).to.exist;
    act(() => {
      active = { type: 'Welcome', id: 'second' };
      listeners.forEach((notify) => notify());
    });
    expect(screen.getByText('second')).to.exist;
    const collection: WorkspaceTab = {
      id: 'collection',
      type: 'Collection',
      namespace: 'db.coll',
      connectionId: 'connection',
      subTab: 'Documents',
    };
    act(() => {
      active = collection;
      listeners.forEach((notify) => notify());
    });
    expect(screen.getByText('Documents')).to.exist;
    act(() => {
      active = { ...collection, subTab: 'Indexes' };
      listeners.forEach((notify) => notify());
    });
    expect(screen.getByText('Indexes')).to.exist;
    unmount();
    expect(listeners.size).to.equal(0);
  });
});
