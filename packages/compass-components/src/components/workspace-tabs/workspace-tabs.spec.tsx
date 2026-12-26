import React from 'react';
import {
  fireEvent,
  waitFor,
  render,
  screen,
  cleanup,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';

import { Modal } from '../leafygreen';
import { WorkspaceTabs } from './workspace-tabs';
import { Tab, type WorkspaceTabCoreProps } from './tab';

function mockTab(tabId: number): {
  id: string;
  renderTab: (tabProps: WorkspaceTabCoreProps) => ReturnType<typeof Tab>;
} {
  return {
    id: `${tabId}-content`,
    renderTab: (tabProps: WorkspaceTabCoreProps) => (
      <Tab
        {...tabProps}
        type="Documents"
        title={`mock-tab-${tabId}`}
        id={`${tabId}-content`}
        iconGlyph="Folder"
      />
    ),
  };
}

describe('WorkspaceTabs', function () {
  let onCreateNewTabSpy: sinon.SinonSpy;
  let onCloseTabSpy: sinon.SinonSpy;
  let onSelectSpy: sinon.SinonSpy;
  let onSelectNextSpy: sinon.SinonSpy;
  let onSelectPrevSpy: sinon.SinonSpy;
  let onMoveTabSpy: sinon.SinonSpy;
  let onDuplicateSpy: sinon.SinonSpy;
  let onCloseAllOthersSpy: sinon.SinonSpy;

  beforeEach(function () {
    onCreateNewTabSpy = sinon.spy();
    onCloseTabSpy = sinon.spy();
    onSelectSpy = sinon.spy();
    onSelectNextSpy = sinon.spy();
    onSelectPrevSpy = sinon.spy();
    onMoveTabSpy = sinon.spy();
    onDuplicateSpy = sinon.spy();
    onCloseAllOthersSpy = sinon.spy();
  });

  afterEach(cleanup);

  describe('when rendered', function () {
    beforeEach(function () {
      render(
        <WorkspaceTabs
          aria-label="Workspace Tabs"
          onCreateNewTab={onCreateNewTabSpy}
          onCloseTab={onCloseTabSpy}
          onSelectTab={onSelectSpy}
          onSelectNextTab={onSelectNextSpy}
          onSelectPrevTab={onSelectPrevSpy}
          onMoveTab={onMoveTabSpy}
          onDuplicateTab={onDuplicateSpy}
          onCloseAllOtherTabs={onCloseAllOthersSpy}
          tabs={[]}
          selectedTabIndex={-1}
          split={{ activeSide: 'right', otherTabId: 'left' }}
          onToggleSplit={onSelectSpy}
        />
      );
    });

    it('routes close and new tab shortcuts in the empty group', function () {
      fireEvent.keyDown(document.body, { ctrlKey: true, code: 'KeyW' });
      expect(onCloseTabSpy).to.have.been.calledOnceWith(-1);
      fireEvent.keyDown(document.body, { ctrlKey: true, code: 'KeyT' });
      expect(onCreateNewTabSpy).to.have.been.calledOnce;
      screen.getByLabelText('End split view').click();
      expect(onSelectSpy).to.have.been.calledOnce;
    });

    it('should render a create new tab button', async function () {
      expect(await screen.findByLabelText('Create new tab')).to.be.visible;
    });

    it('should call to create a new tab when the create new tab button is clicked', async function () {
      expect(onCreateNewTabSpy.callCount).to.equal(0);

      const newTabButton = await screen.findByLabelText('Create new tab');
      newTabButton.click();

      expect(onCreateNewTabSpy.callCount).to.equal(1);
    });
  });

  describe('when rendered with multiple tabs', function () {
    beforeEach(function () {
      render(
        <WorkspaceTabs
          aria-label="Workspace Tabs"
          onCreateNewTab={onCreateNewTabSpy}
          onCloseTab={onCloseTabSpy}
          onSelectTab={onSelectSpy}
          onSelectNextTab={onSelectNextSpy}
          onSelectPrevTab={onSelectPrevSpy}
          onMoveTab={onMoveTabSpy}
          onDuplicateTab={onDuplicateSpy}
          onCloseAllOtherTabs={onCloseAllOthersSpy}
          tabs={[1, 2, 3].map((tabId) => mockTab(tabId))}
          selectedTabIndex={1}
        />
      );
    });

    for (const code of ['KeyW', 'Tab']) {
      it(`leaves an open modal in control of Ctrl+${code}`, async function () {
        render(
          <Modal open setOpen={() => undefined}>
            <input aria-label="Draft name" />
          </Modal>
        );
        const input = await screen.findByLabelText('Draft name');
        input.focus();
        expect(document.activeElement).to.equal(input);
        fireEvent.keyDown(input, {
          ctrlKey: true,
          key: code === 'KeyW' ? 'w' : 'Tab',
          code,
        });
        expect(onCloseTabSpy).not.to.have.been.called;
        expect(document.querySelector('[aria-label="Switch tab"]')).to.be.null;
      });
    }
    it('ignores shortcuts when the dialog does not have focus', function () {
      render(<div role="alertdialog" aria-modal="true" />);
      fireEvent.keyDown(document.body, { ctrlKey: true, code: 'KeyT' });
      expect(onCreateNewTabSpy).not.to.have.been.called;
    });

    it('cancels an active preview when a dialog appears', async function () {
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'Tab' });
      expect(screen.getByRole('listbox')).to.exist;
      render(<div role="dialog" />);
      await waitFor(() => {
        expect(document.querySelector('[aria-label="Switch tab"]')).to.be.null;
      });
      fireEvent.keyUp(window, { key: 'Control' });
      expect(onSelectSpy).not.to.have.been.called;
    });

    it('gives the focus back when the window loses it', function () {
      render(<input aria-label="Filter" />);
      const input = screen.getByLabelText('Filter');
      input.focus();
      fireEvent.keyDown(input, { ctrlKey: true, key: 'Tab' });
      expect(document.activeElement).to.equal(screen.getByRole('listbox'));
      fireEvent.blur(window);
      expect(screen.queryByRole('listbox')).to.not.exist;
      expect(document.activeElement).to.equal(input);
      expect(onSelectSpy).not.to.have.been.called;
    });

    it('previews in strip order, wraps and commits on Control release', function () {
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'Tab' });
      expect(
        screen.getByRole('listbox').getAttribute('aria-activedescendant')
      ).to.equal('preview-3-content');
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'Tab' });
      expect(onSelectSpy).not.to.have.been.called;
      fireEvent.keyUp(window, { key: 'Control' });
      expect(onSelectSpy).to.have.been.calledOnceWith(0);
    });
    it('moves the preview with the up and down arrow keys', function () {
      const selected = () => screen.getByRole('option', { selected: true }).id;
      expect(
        fireEvent.keyDown(document.body, { ctrlKey: true, key: 'ArrowDown' })
      ).to.equal(true);
      expect(screen.queryByRole('listbox')).to.not.exist;

      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'Tab' });
      expect(selected()).to.equal('preview-3-content');
      expect(
        fireEvent.keyDown(document.body, { ctrlKey: true, key: 'ArrowUp' })
      ).to.equal(false);
      expect(selected()).to.equal('preview-2-content');
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'ArrowDown' });
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'ArrowDown' });
      expect(selected()).to.equal('preview-1-content');
      expect(onSelectSpy).not.to.have.been.called;
      fireEvent.keyUp(window, { key: 'Control' });
      expect(onSelectSpy).to.have.been.calledOnceWith(0);
    });
    it('cancels a reverse preview and supports clicking a row', function () {
      fireEvent.keyDown(document.body, {
        ctrlKey: true,
        shiftKey: true,
        key: 'Tab',
      });
      expect(screen.getByRole('option', { selected: true }).id).to.equal(
        'preview-1-content'
      );
      fireEvent.keyDown(document.body, { key: 'Escape' });
      fireEvent.keyUp(window, { key: 'Control' });
      expect(onSelectSpy).not.to.have.been.called;
      fireEvent.keyDown(document.body, { ctrlKey: true, key: 'Tab' });
      fireEvent.click(screen.getAllByRole('option')[0]);
      expect(onSelectSpy).to.have.been.calledOnceWith(0);
    });
    it('should render all of the tab namespaces', function () {
      expect(screen.getByText('mock-tab-1')).to.be.visible;
      expect(screen.getByText('mock-tab-2')).to.be.visible;
      expect(screen.getByText('mock-tab-3')).to.be.visible;
    });

    it('should render the active tab aria-selected', function () {
      const tabs = screen.getAllByRole('tab');
      expect(tabs[0].getAttribute('aria-selected')).to.equal('false');
      expect(tabs[1].getAttribute('aria-selected')).to.equal('true');
      expect(tabs[2].getAttribute('aria-selected')).to.equal('false');
    });

    describe('when the tab is focused and the left arrow is clicked', function () {
      it('should call to select the previous tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[1];
        tabElement.focus();
        userEvent.keyboard('{arrowleft}');
        expect(onSelectSpy).to.be.calledOnceWith(0);
      });
    });

    describe('when the tab is focused and the right arrow is clicked', function () {
      it('should call to select the next tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[1];
        tabElement.focus();
        userEvent.keyboard('{arrowright}');
        expect(onSelectSpy).to.be.calledOnceWith(2);
      });
    });

    describe('when the tab is focused and the home key is clicked', function () {
      it('should call to select the first tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[1];
        tabElement.focus();
        userEvent.keyboard('{home}');
        expect(onSelectSpy).to.be.calledOnceWith(0);
      });
    });

    describe('when the tablist is focused and the end key is clicked', function () {
      it('should call to select the last tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[1];
        tabElement.focus();
        userEvent.keyboard('{end}');
        expect(onSelectSpy).to.be.calledOnceWith(2);
      });
    });
  });

  describe('when the first tab is selected', function () {
    beforeEach(function () {
      render(
        <WorkspaceTabs
          aria-label="Workspace Tabs"
          onCreateNewTab={onCreateNewTabSpy}
          onCloseTab={onCloseTabSpy}
          onSelectTab={onSelectSpy}
          onSelectNextTab={onSelectNextSpy}
          onSelectPrevTab={onSelectPrevSpy}
          onMoveTab={onMoveTabSpy}
          onDuplicateTab={onDuplicateSpy}
          onCloseAllOtherTabs={onCloseAllOthersSpy}
          tabs={[1, 2].map((tabId) => mockTab(tabId))}
          selectedTabIndex={0}
        />
      );
    });

    describe('when the tablist is focused and the left arrow is clicked', function () {
      it('should not call to select a no existant tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[0];
        tabElement.focus();
        userEvent.keyboard('{arrowleft}');
        expect(onSelectSpy.callCount).to.equal(0);
      });
    });
  });

  describe('when the last tab is selected', function () {
    beforeEach(function () {
      render(
        <WorkspaceTabs
          aria-label="Workspace Tabs"
          onCreateNewTab={onCreateNewTabSpy}
          onCloseTab={onCloseTabSpy}
          onSelectTab={onSelectSpy}
          onSelectNextTab={onSelectNextSpy}
          onSelectPrevTab={onSelectPrevSpy}
          onMoveTab={onMoveTabSpy}
          onDuplicateTab={onDuplicateSpy}
          onCloseAllOtherTabs={onCloseAllOthersSpy}
          tabs={[1, 2].map((tabId) => mockTab(tabId))}
          selectedTabIndex={1}
        />
      );
    });

    describe('when the tablist is focused and the right arrow is clicked', function () {
      it('should not call to select a no existant tab', function () {
        expect(onSelectSpy.callCount).to.equal(0);
        const tabElement = screen.getAllByRole('tab')[1];
        tabElement.focus();
        userEvent.keyboard('{arrowright}');
        expect(onSelectSpy.callCount).to.equal(0);
      });
    });
  });
});
