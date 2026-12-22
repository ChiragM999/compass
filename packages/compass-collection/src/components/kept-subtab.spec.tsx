import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import { act, render, screen } from '@mongodb-js/testing-library-compass';
import { TabNavBar } from '@mongodb-js/compass-components';
import {
  IsActiveWorkspaceTabContext,
  IsVisibleWorkspaceTabContext,
  useIsActiveWorkspaceTab,
  useIsVisibleWorkspaceTab,
} from '@mongodb-js/compass-workspaces/provider';
import { KeptSubtab, useOnSubtabFailed } from './kept-subtab';

describe('KeptSubtab', function () {
  let clock: sinon.SinonFakeTimers;
  let onFailed: () => void;

  beforeEach(function () {
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });

  afterEach(function () {
    clock.restore();
  });

  function Documents() {
    const isVisible = useIsVisibleWorkspaceTab();
    const isActive = useIsActiveWorkspaceTab();
    onFailed = useOnSubtabFailed();
    return (
      <input
        data-testid="documents"
        data-visible={isVisible}
        data-active={isActive}
      />
    );
  }

  const tabs = [
    {
      name: 'Documents',
      title: 'Documents',
      keepMounted: true,
      content: (
        <KeptSubtab>
          <Documents />
        </KeptSubtab>
      ),
    },
    { name: 'Schema', title: 'Schema', content: null },
  ];

  function Workspace({
    subtab,
    isVisible = true,
    isActive = isVisible,
  }: {
    subtab: 0 | 1;
    isVisible?: boolean;
    isActive?: boolean;
  }) {
    return (
      <IsActiveWorkspaceTabContext.Provider value={isActive}>
        <IsVisibleWorkspaceTabContext.Provider value={isVisible}>
          <TabNavBar
            aria-label="Collection Tabs"
            activeTabIndex={subtab}
            onTabClicked={() => undefined}
            tabs={tabs}
          />
        </IsVisibleWorkspaceTabContext.Provider>
      </IsActiveWorkspaceTabContext.Provider>
    );
  }

  function wait(ms: number) {
    act(() => {
      clock.tick(ms);
    });
  }

  function expectState(visible: boolean, active: boolean) {
    const element = screen.getByTestId('documents');
    expect(element).to.have.attribute('data-visible', String(visible));
    expect(element).to.have.attribute('data-active', String(active));
  }

  it('is neither visible nor active while another sub-tab is selected', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    expectState(true, true);
    rerender(<Workspace subtab={1} />);
    expectState(false, false);
    rerender(<Workspace subtab={0} />);
    expectState(true, true);
  });

  it('follows the workspace tab while it is selected', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    rerender(<Workspace subtab={0} isActive={false} />);
    expectState(true, false);
    rerender(<Workspace subtab={0} isVisible={false} />);
    expectState(false, false);
    wait(10_000);
    expect(screen.getByTestId('documents')).to.exist;
  });

  it('stays mounted as long as the workspace tab is visible', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    const element = screen.getByTestId('documents');
    rerender(<Workspace subtab={1} />);
    wait(10_000);
    // The other side of a split
    rerender(<Workspace subtab={1} isActive={false} />);
    wait(10_000);
    rerender(<Workspace subtab={0} />);
    expect(screen.getByTestId('documents')).to.eq(element);
  });

  it('unmounts when the workspace tab goes to the background', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    const element = screen.getByTestId('documents');
    rerender(<Workspace subtab={1} />);
    rerender(<Workspace subtab={1} isVisible={false} />);
    wait(10_000);
    expect(screen.queryByTestId('documents')).to.not.exist;

    rerender(<Workspace subtab={1} />);
    expect(screen.queryByTestId('documents')).to.not.exist;

    rerender(<Workspace subtab={0} />);
    expect(screen.getByTestId('documents')).to.not.eq(element);
    expectState(true, true);
  });

  it('survives a short look at another workspace tab', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    const element = screen.getByTestId('documents');
    rerender(<Workspace subtab={1} />);
    rerender(<Workspace subtab={1} isVisible={false} />);
    wait(100);
    rerender(<Workspace subtab={1} />);
    wait(10_000);
    expect(screen.getByTestId('documents')).to.eq(element);
  });

  it('mounts again after an error when the sub-tab is selected again', function () {
    const { rerender } = render(<Workspace subtab={0} />);
    const element = screen.getByTestId('documents');
    act(() => {
      onFailed();
    });
    expect(screen.getByTestId('documents')).to.eq(element);
    rerender(<Workspace subtab={1} />);
    expect(screen.queryByTestId('documents')).to.not.exist;
    rerender(<Workspace subtab={0} />);
    expect(screen.getByTestId('documents')).to.not.eq(element);
  });
});
