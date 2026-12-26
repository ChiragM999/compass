import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  act,
  fireEvent,
  render,
  screen,
  within,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import AppRegistry, {
  AppRegistryProvider,
} from '@mongodb-js/compass-app-registry';
import {
  type DocumentCommands,
  IsVisibleWorkspaceTabContext,
} from '@mongodb-js/compass-workspaces/provider';
import { ConfirmationModalArea } from '@mongodb-js/compass-components';
import { renderWithQueryBar } from '../../test/render-with-query-bar';
import { useChosenFields } from '../hooks/use-chosen-fields';
import { resetChosenFields } from '../utils/chosen-fields';
import { CrudToolbar } from './crud-toolbar';
import { FieldsMenu } from './fields-menu';

const noop = () => {
  /* noop */
};

const testOutdatedMessageId = 'crud-outdated-message-id';
const testErrorMessageId = 'document-list-error-summary';
const testDocumentsPerPageId = 'crud-document-per-page-selector';

const addDataText = 'Add Data';
const bulkActionsText = 'Bulk';

describe('CrudToolbar Component', function () {
  let preferences: PreferencesAccess;

  function getCrudToolbar(
    props?: Partial<React.ComponentProps<typeof CrudToolbar>>
  ) {
    return (
      <CrudToolbar
        activeDocumentView="List"
        count={55}
        end={20}
        getPage={noop}
        insertDataHandler={noop}
        loadingCount={false}
        onStopLoading={noop}
        isFetching={false}
        docsPerPage={25}
        isWritable
        instanceDescription=""
        onApplyClicked={noop}
        onResetClicked={noop}
        onUpdateButtonClicked={noop}
        onDeleteButtonClicked={noop}
        onExpandAllClicked={noop}
        onCollapseAllClicked={noop}
        openExportFileDialog={noop}
        onOpenExportToLanguage={noop}
        outdated={false}
        page={0}
        readonly={false}
        refreshDocuments={noop}
        resultId="123"
        start={0}
        viewSwitchHandler={noop}
        updateMaxDocumentsPerPage={noop}
        queryLimit={0}
        querySkip={0}
        {...props}
      />
    );
  }

  function renderCrudToolbar(
    props?: Partial<React.ComponentProps<typeof CrudToolbar>>
  ) {
    return renderWithQueryBar(getCrudToolbar(props), { preferences });
  }

  beforeEach(async function () {
    preferences = await createSandboxFromDefaultPreferences();
  });

  it('chooses fields and restores the layout for the same collection name', async function () {
    const namespace = 'staging.chosen-fields-toolbar-test';
    const otherNamespace = 'production.chosen-fields-toolbar-test';
    const docs = [{ _id: 1, status: 'open', total: 500 }];
    function Menu({ ns }: { ns: string }) {
      return (
        <FieldsMenu
          namespace={ns}
          docs={docs}
          view="List"
          choice={useChosenFields(ns)}
          hasProjection={false}
          hasUnsavedEdits={() => false}
        />
      );
    }

    const view = render(<Menu ns={namespace} />);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Fields' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'status' }));
      fireEvent.click(screen.getByRole('radio', { name: 'Only chosen' }));
      const button = screen.getByRole('button', { name: 'Fields' });
      expect(button.textContent).to.equal('2 fields');
      fireEvent.click(screen.getByRole('checkbox', { name: 'status' }));
      expect(button.textContent).to.equal('1 field');
      fireEvent.click(screen.getByRole('checkbox', { name: 'status' }));
      view.unmount();
      render(<Menu ns={otherNamespace} />);
      fireEvent.click(screen.getByRole('button', { name: 'Fields' }));
      expect(screen.getByRole('checkbox', { name: 'status' })).to.have.property(
        'checked',
        true
      );
      expect(
        screen.getByRole('radio', { name: 'Only chosen' })
      ).to.have.property('checked', true);
      fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
      expect(screen.getByRole('checkbox', { name: 'status' })).to.have.property(
        'checked',
        false
      );
      const fields = screen.getByRole('button', { name: 'Fields' });
      for (const role of ['radio', 'checkbox']) {
        const input = screen.getAllByRole(role)[0];
        input.focus();
        expect(document.activeElement).to.equal(input);
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(fields).to.have.attribute('aria-expanded', 'false');
        await waitFor(() => expect(document.activeElement).to.equal(fields));
        fireEvent.click(fields);
      }
    } finally {
      act(() => resetChosenFields(namespace));
    }
  });

  it('offers its commands only while it is visible', function () {
    const registry = new AppRegistry();
    const refreshDocuments = sinon.spy();
    const onReady = sinon.spy();
    registry.on('document-commands-ready', onReady);
    const getToolbar = (isVisible: boolean) => (
      <AppRegistryProvider localAppRegistry={registry}>
        <IsVisibleWorkspaceTabContext.Provider value={isVisible}>
          {getCrudToolbar({ refreshDocuments })}
        </IsVisibleWorkspaceTabContext.Provider>
      </AppRegistryProvider>
    );
    const getCommands = () => {
      const collected: DocumentCommands[] = [];
      registry.emit('get-document-commands', (commands: DocumentCommands) => {
        collected.push(commands);
      });
      return collected;
    };

    const { rerender } = renderWithQueryBar(getToolbar(true), { preferences });
    expect(getCommands()).to.have.lengthOf(1);
    expect(getCommands()[0]).to.include.keys('filter', 'refresh', 'list');

    rerender(getToolbar(false));
    expect(getCommands()).to.have.lengthOf(0);
    onReady.resetHistory();

    rerender(getToolbar(true));
    // A command that switches to the documents waits for this
    expect(onReady).to.have.been.called;
    const commands = getCommands();
    expect(commands).to.have.lengthOf(1);
    commands[0].refresh?.();
    expect(refreshDocuments).to.have.been.calledOnce;
  });

  it('confirms destructive commands once, restores focus on cancel, and runs on discard', async function () {
    const registry = new AppRegistry();
    const refreshDocuments = sinon.spy();
    const onApplyClicked = sinon.spy();
    renderWithQueryBar(
      <AppRegistryProvider localAppRegistry={registry}>
        <ConfirmationModalArea />
        <IsVisibleWorkspaceTabContext.Provider value>
          <input aria-label="Document field" />
          {getCrudToolbar({
            refreshDocuments,
            onApplyClicked,
            hasUnsavedEdits: () => true,
          })}
        </IsVisibleWorkspaceTabContext.Provider>
      </AppRegistryProvider>,
      { preferences }
    );
    let commands: DocumentCommands = {};
    registry.emit('get-document-commands', (value: DocumentCommands) => {
      commands = value;
    });
    const field = screen.getByRole('textbox', { name: 'Document field' });
    field.focus();
    act(() => {
      commands.refresh?.();
      commands.find?.();
    });

    const dialog = await screen.findByRole('dialog');
    expect(dialog).to.contain.text('Discard unsaved changes?');
    expect(refreshDocuments).not.to.have.been.called;
    expect(onApplyClicked).not.to.have.been.called;
    userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).to.equal(field));

    act(() => commands.refresh?.());
    userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Discard',
      })
    );
    await waitFor(() => expect(refreshDocuments).to.have.been.calledOnce);
    expect(onApplyClicked).not.to.have.been.called;
  });

  it('renders the query bar role', function () {
    renderCrudToolbar();

    expect(screen.getByTestId('query-bar')).to.be.visible;
  });

  it('call to change the document view type on click', function () {
    const viewSwitchHandlerSpy = sinon.spy();
    renderCrudToolbar({
      viewSwitchHandler: viewSwitchHandlerSpy,
    });

    expect(viewSwitchHandlerSpy.called).to.be.false;
    const option = within(screen.getByTestId('toolbar-view-table')).getByRole(
      'tab'
    );
    userEvent.click(option);

    expect(viewSwitchHandlerSpy.calledOnce).to.be.true;
    expect(viewSwitchHandlerSpy.firstCall.args[0]).to.equal('Table');
  });

  it('should call to get the next page when the next button is hit', function () {
    const getPageSpy = sinon.spy();
    renderCrudToolbar({
      getPage: getPageSpy,
    });

    expect(getPageSpy.called).to.be.false;
    userEvent.click(screen.getByRole('button', { name: 'Next Page' }));

    expect(getPageSpy.calledOnce).to.be.true;
    expect(getPageSpy.firstCall.args[0]).to.equal(1);
  });

  it('should have the prev page button disabled', function () {
    const getPageSpy = sinon.spy();
    renderCrudToolbar({
      getPage: getPageSpy,
    });

    expect(getPageSpy.called).to.be.false;
    userEvent.click(screen.getByRole('button', { name: 'Previous Page' }));

    expect(
      screen.getByRole('button', { name: 'Previous Page' })
    ).to.have.attribute('aria-disabled', 'true');

    expect(getPageSpy.calledOnce).to.be.false;
    expect(screen.getByRole('button', { name: 'Previous Page' })).to.be.visible;
  });

  context('respecting the docsPerPage setting', () => {
    it('should have the next page button disabled when on the first page without more than a page of documents', function () {
      const getPageSpy = sinon.spy();
      renderCrudToolbar({
        getPage: getPageSpy,
        docsPerPage: 50,
        count: 50,
        page: 0,
        start: 1,
        end: 50,
      });
      expect(getPageSpy.called).to.be.false;
      userEvent.click(screen.getByRole('button', { name: 'Next Page' }));

      expect(
        screen.getByRole('button', { name: 'Next Page' })
      ).to.have.attribute('aria-disabled', 'true');

      expect(getPageSpy.calledOnce).to.be.false;
    });

    it('should have the next page button disabled when on the first page with more than a page of documents', function () {
      const getPageSpy = sinon.spy();
      renderCrudToolbar({
        getPage: getPageSpy,
        docsPerPage: 25,
        count: 50,
        page: 0,
        start: 1,
        end: 25,
      });
      expect(getPageSpy.called).to.be.false;
      userEvent.click(screen.getByRole('button', { name: 'Next Page' }));

      expect(
        screen.getByRole('button', { name: 'Next Page' })
      ).to.have.attribute('aria-disabled', 'false');

      expect(getPageSpy.calledOnce).to.be.true;
      expect(getPageSpy.firstCall.args[0]).to.equal(1);
    });
  });

  it('should call to get the next page when the prev button is hit on a non-first page', function () {
    const getPageSpy = sinon.spy();
    renderCrudToolbar({
      getPage: getPageSpy,
      page: 1,
      start: 20,
      end: 40,
    });
    expect(
      screen.getByRole('button', { name: 'Previous Page' })
    ).to.have.attribute('aria-disabled', 'false');

    expect(getPageSpy.called).to.be.false;
    userEvent.click(screen.getByRole('button', { name: 'Previous Page' }));

    expect(getPageSpy.calledOnce).to.be.true;
    expect(getPageSpy.firstCall.args[0]).to.equal(0);
  });

  it('should have the next page button disabled when on the last page', function () {
    const getPageSpy = sinon.spy();
    renderCrudToolbar({
      getPage: getPageSpy,
      page: 1,
      start: 20,
      end: 39,
      count: 39,
    });

    expect(getPageSpy.called).to.be.false;
    userEvent.click(screen.getByRole('button', { name: 'Next Page' }));

    expect(screen.getByRole('button', { name: 'Next Page' })).to.have.attribute(
      'aria-disabled',
      'true'
    );

    expect(getPageSpy.calledOnce).to.be.false;
  });

  it('should have the next page button enabled when count is unknown', function () {
    const getPageSpy = sinon.spy();
    renderCrudToolbar({
      getPage: getPageSpy,
      page: 2,
      count: undefined,
    });

    const nextButton = screen.getByRole('button', { name: 'Next Page' });
    expect(nextButton).to.have.attribute('aria-disabled', 'false');

    expect(getPageSpy.called).to.be.false;
    userEvent.click(nextButton);

    expect(getPageSpy.calledOnce).to.be.true;
    expect(getPageSpy.firstCall.args[0]).to.equal(3);
  });

  it('should render the add data button when it is not readonly', function () {
    renderCrudToolbar({
      readonly: false,
    });

    expect(
      screen.getByRole('button', {
        name: new RegExp(addDataText, 'i'),
      })
    ).to.be.visible;
  });

  it('should render the start and end count', function () {
    renderCrudToolbar({
      start: 5,
      end: 25,
      count: 200,
    });

    expect(screen.getByTestId('crud-document-count-display')).to.have.text(
      '5–25 of 200'
    );
  });

  it('should not render the add data and bulk actions buttons when it is readonly', function () {
    renderCrudToolbar({
      readonly: true,
    });

    expect(screen.queryByText(addDataText)).to.not.exist;
    expect(screen.queryByText(bulkActionsText)).to.not.exist;
  });

  it('should call to open the export dialog when export is clicked', function () {
    const exportSpy = sinon.spy();
    renderCrudToolbar({
      openExportFileDialog: exportSpy,
    });

    expect(exportSpy.called).to.be.false;
    userEvent.click(screen.getByRole('button', { name: 'Export' }));
    userEvent.click(screen.getByText('Export the full collection…'));

    expect(exportSpy.calledOnce).to.be.true;
    expect(exportSpy.firstCall.args[0]).to.be.true;
  });

  it('offers code export when file export is disabled', async function () {
    await preferences.savePreferences({ enableImportExport: false });
    const onOpenExportToLanguage = sinon.spy();
    renderCrudToolbar({ onOpenExportToLanguage });

    userEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(screen.queryByText('Export query results…')).not.to.exist;
    userEvent.click(screen.getByText('Export query as code…'));
    expect(onOpenExportToLanguage).to.have.been.calledOnce;
  });

  it('sends the query to the dialog for another connection', function () {
    const { localAppRegistry } = renderCrudToolbar();
    const onOpen = sinon.spy();
    localAppRegistry.on('open-query-elsewhere', onOpen);

    userEvent.click(screen.getByRole('button', { name: 'Export' }));
    userEvent.click(screen.getByText('Open query in another connection…'));
    expect(onOpen).to.have.been.calledOnce;
    expect(onOpen.firstCall.args[0]).to.have.nested.property('query.filter');
  });

  describe('bulk actions menu', function () {
    it('should render disabled when the query has a skip', function () {
      renderCrudToolbar({
        querySkip: 10,
      });

      expect(
        screen
          .getByTestId('crud-bulk-actions-show-actions')
          .getAttribute('aria-disabled')
      ).to.equal('true');
    });

    it('should render disabled when the query has a limit', function () {
      renderCrudToolbar({
        queryLimit: 10,
      });

      expect(
        screen
          .getByTestId('crud-bulk-actions-show-actions')
          .getAttribute('aria-disabled')
      ).to.equal('true');
    });

    it('disables Bulk and explains when filter conditions block writes', async function () {
      const reason =
        'Finish editing the filter conditions and run Find to enable bulk writes.';
      renderCrudToolbar({ bulkWriteBlockedReason: reason });
      const bulk = screen.getByRole('button', { name: 'Bulk' });
      expect(bulk).to.have.attribute('aria-disabled', 'true');
      userEvent.hover(bulk);
      expect(await screen.findByText(reason)).to.be.visible;
    });

    it('should propagate bulk update click events', function () {
      const onUpdateButtonClickedSpy = sinon.spy();

      renderCrudToolbar({ onUpdateButtonClicked: onUpdateButtonClickedSpy });

      userEvent.click(screen.getByTestId('crud-bulk-actions-show-actions'));
      userEvent.click(screen.getByText('Bulk update documents'));
      expect(onUpdateButtonClickedSpy).to.have.been.called;
    });

    it('should propagate bulk delete click events', function () {
      const onDeleteButtonClickedSpy = sinon.spy();

      renderCrudToolbar({ onDeleteButtonClicked: onDeleteButtonClickedSpy });

      userEvent.click(screen.getByTestId('crud-bulk-actions-show-actions'));
      userEvent.click(screen.getByText('Bulk delete documents'));
      expect(onDeleteButtonClickedSpy).to.have.been.called;
    });
  });

  describe('Page options', function () {
    describe('table view', function () {
      it('should be disabled', function () {
        renderCrudToolbar({
          activeDocumentView: 'Table',
        });

        userEvent.click(screen.getByTitle('Page options'));
        expect(
          screen.getByRole('menuitem', { name: 'Expand all documents' })
        ).to.have.attribute('aria-disabled', 'true');
        expect(
          screen.getByRole('menuitem', { name: 'Collapse all documents' })
        ).to.have.attribute('aria-disabled', 'true');
        expect(screen.getByRole('menuitem', { name: '25' })).to.have.attribute(
          'aria-current',
          'true'
        );
      });
    });

    describe('other views', function () {
      it('should provide "Expand all documents"', function () {
        const onExpandAllClicked = sinon.spy();
        renderCrudToolbar({
          activeDocumentView: 'JSON',
          onExpandAllClicked,
        });

        userEvent.click(screen.getByTitle('Page options'));
        const expandAllBtn = screen.getByText('Expand all documents');
        expect(expandAllBtn).to.be.visible;
        userEvent.click(expandAllBtn);
        expect(onExpandAllClicked).to.have.been.called;
      });

      it('should provide "Collapse all documents"', function () {
        const onCollapseAllClicked = sinon.spy();
        renderCrudToolbar({
          activeDocumentView: 'JSON',
          onCollapseAllClicked,
        });

        userEvent.click(screen.getByTitle('Page options'));
        const collapseAllBtn = screen.getByText('Collapse all documents');
        expect(collapseAllBtn).to.be.visible;
        userEvent.click(collapseAllBtn);
        expect(onCollapseAllClicked).to.have.been.called;
      });
    });
  });

  it('should not render the outdated message', function () {
    renderCrudToolbar();

    expect(screen.queryByTestId(testOutdatedMessageId)).to.not.exist;
  });

  describe('when the instance is in a writable state (`isWritable` is true)', function () {
    beforeEach(function () {
      renderCrudToolbar({
        isWritable: true,
      });
    });

    it('has the add data button enabled', function () {
      expect(
        screen
          .getByTestId('crud-add-data-show-actions')
          .getAttribute('disabled')
      ).to.equal(null);
    });
  });

  describe('when the instance is not in a writable state (`isWritable` is false)', function () {
    beforeEach(function () {
      renderCrudToolbar({
        isWritable: false,
      });
    });

    it('has the add data button disabled', function () {
      expect(
        screen
          .getByTestId('crud-add-data-show-actions')
          .getAttribute('aria-disabled')
      ).to.equal('true');
    });
  });

  describe('when the documents are outdated', function () {
    beforeEach(function () {
      renderCrudToolbar({
        outdated: true,
      });
    });

    it('should render the outdated message', function () {
      expect(screen.getByTestId(testOutdatedMessageId)).to.be.visible;
    });

    it('should not render an error message', function () {
      expect(screen.queryByTestId(testErrorMessageId)).to.not.exist;
    });
  });

  describe('when there is an error', function () {
    beforeEach(function () {
      renderCrudToolbar({
        error: {
          name: 'test-error',
          message: 'pineapple 123',
        },
      });
    });

    it('should render the message', function () {
      expect(screen.getByTestId(testErrorMessageId)).to.be.visible;
      expect(screen.getByText('pineapple 123')).to.be.visible;
    });
  });

  it('offers a longer retry and Explain after a Find times out', function () {
    const onRetryFind = sinon.spy();
    const onExplainFind = sinon.spy();
    const error = Object.assign(new Error('timeout'), {
      name: 'MongoServerError',
      code: 50,
    });
    renderCrudToolbar({ error, onRetryFind, onExplainFind });

    expect(screen.getByText('Operation exceeded time limit.')).to.be.visible;
    userEvent.click(
      screen.getByRole('button', { name: 'Try again with 5 minutes' })
    );
    expect(onRetryFind).to.have.been.calledOnce;
    const buttons = screen.getAllByRole('button', { name: 'Explain' });
    userEvent.click(buttons[buttons.length - 1]);
    expect(onExplainFind).to.have.been.calledOnce;
  });

  describe('documents per page', function () {
    it('should render a button for page options', async function () {
      renderCrudToolbar();

      await waitFor(
        () => expect(screen.getByTestId(testDocumentsPerPageId)).to.be.visible
      );
    });

    it('should call updateDocumentsPerPage when a page size is selected', async function () {
      const stub = sinon.stub();
      renderCrudToolbar({
        updateMaxDocumentsPerPage: stub,
      });

      const selector = screen.getByTestId(testDocumentsPerPageId);

      await waitFor(() => expect(selector).to.be.visible);
      for (const size of [50, 75, 100]) {
        userEvent.click(selector);
        const option = await screen.findByText(String(size));
        expect(screen.queryByText('250')).not.to.exist;
        expect(screen.queryByText('500')).not.to.exist;
        userEvent.click(option);
        expect(stub).to.be.calledWithExactly(size);
      }
    });

    it('reopens with one click while the new page is loading', function () {
      const updateMaxDocumentsPerPage = sinon.spy();
      const { rerender } = renderCrudToolbar({ updateMaxDocumentsPerPage });

      const range = screen.getByTestId(testDocumentsPerPageId);
      userEvent.click(range);
      userEvent.click(screen.getByTestId('crud-page-size-50'));
      expect(updateMaxDocumentsPerPage).to.have.been.calledOnceWithExactly(50);
      expect(range).to.have.attribute('aria-expanded', 'false');

      rerender(getCrudToolbar({ docsPerPage: 50, isFetching: true }));
      userEvent.click(range);
      expect(range).to.have.attribute('aria-expanded', 'true');
      expect(screen.getByTestId('crud-page-size-50')).to.have.attribute(
        'aria-current',
        'true'
      );
    });
  });

  describe('when the count is unavailable', function () {
    it('shows N/A with an explanation', async function () {
      renderCrudToolbar({
        count: undefined,
      });
      expect(screen.getByText('N/A')).to.be.visible;

      const naText = screen.getByTestId('crud-document-count-unavailable');
      expect(naText).to.be.visible;
      userEvent.hover(naText);

      await waitFor(
        function () {
          expect(screen.getByRole('tooltip')).to.exist;
        },
        {
          timeout: 5000,
        }
      );

      const tooltipText = screen.getByRole('tooltip').textContent;
      expect(tooltipText).to.include('Counting may have failed');
    });
  });

  it('shows the estimated total and query facts while the count is pending', function () {
    renderCrudToolbar({
      count: undefined,
      estimatedCount: 12_300_000,
      loadingCount: true,
      queryTimeMS: 38,
      queryIndex: 'status_1',
    });
    expect(screen.getByText('about 12.3 M')).to.be.visible;
    expect(screen.getByText('38 ms · index status_1')).to.be.visible;
    expect(screen.getByTitle('38 ms · index status_1')).to.exist;
  });

  it('keeps the full scan facts available when the warning is shortened', function () {
    renderCrudToolbar({ queryTimeMS: 38, queryCollectionScan: 'all' });
    const facts = screen.getByTitle('38 ms · whole collection scanned');
    expect(facts.textContent).to.include('whole collection scanned');
    expect(within(facts).getByText('full scan')).to.exist;
  });

  it('offers Count again in the unavailable count popover', async function () {
    const onRetryCount = sinon.spy();
    renderCrudToolbar({ count: undefined, onRetryCount });
    userEvent.click(
      screen.getByRole('button', { name: 'Document count unavailable' })
    );
    userEvent.click(await screen.findByRole('button', { name: 'Count again' }));
    expect(onRetryCount).to.have.been.calledOnce;
  });

  describe('context menu', function () {
    beforeEach(async function () {
      await preferences.savePreferences({ enableImportExport: true });
    });

    it('should open context menu on right click', function () {
      renderCrudToolbar();

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      expect(within(contextMenu).getByText('Expand all documents')).to.be
        .visible;
      expect(within(contextMenu).getByText('Refresh')).to.be.visible;
    });

    it('should call onExpandAllClicked when "Expand all documents" is clicked', function () {
      const onExpandAllClicked = sinon.spy();
      renderCrudToolbar({ onExpandAllClicked });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const expandMenuItem = within(contextMenu).getByText(
        'Expand all documents'
      );
      userEvent.click(expandMenuItem);

      expect(onExpandAllClicked).to.have.been.calledOnce;
    });

    it('should call onCollapseAllClicked when "Collapse all documents" is clicked', function () {
      const onCollapseAllClicked = sinon.spy();
      renderCrudToolbar({ onCollapseAllClicked });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const collapseMenuItem = within(contextMenu).getByText(
        'Collapse all documents'
      );
      userEvent.click(collapseMenuItem);

      expect(onCollapseAllClicked).to.have.been.called;
    });

    it('should call insertDataHandler with "import-file" when "Import JSON or CSV file" is clicked', function () {
      const insertDataHandler = sinon.spy();
      renderCrudToolbar({ insertDataHandler });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const importMenuItem = within(contextMenu).getByText(
        'Import JSON or CSV file'
      );
      userEvent.click(importMenuItem);

      expect(insertDataHandler).to.have.been.calledOnceWithExactly(
        'import-file'
      );
    });

    it('should call insertDataHandler with "insert-document" when "Insert document..." is clicked', function () {
      const insertDataHandler = sinon.spy();
      renderCrudToolbar({ insertDataHandler });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const insertMenuItem =
        within(contextMenu).getByText('Insert document...');
      userEvent.click(insertMenuItem);

      expect(insertDataHandler).to.have.been.calledOnceWithExactly(
        'insert-document'
      );
    });

    it('should call openExportFileDialog with false when "Export query results..." is clicked', function () {
      const openExportFileDialog = sinon.spy();
      renderCrudToolbar({ openExportFileDialog });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const exportQueryMenuItem = within(contextMenu).getByText(
        'Export query results...'
      );
      userEvent.click(exportQueryMenuItem);

      expect(openExportFileDialog).to.have.been.calledOnceWithExactly(false);
    });

    it('should call openExportFileDialog with true when "Export full collection..." is clicked', function () {
      const openExportFileDialog = sinon.spy();
      renderCrudToolbar({ openExportFileDialog });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const exportCollectionMenuItem = within(contextMenu).getByText(
        'Export full collection...'
      );
      userEvent.click(exportCollectionMenuItem);

      expect(openExportFileDialog).to.have.been.calledOnceWithExactly(true);
    });

    it('should call onUpdateButtonClicked when "Bulk update" is clicked', function () {
      const onUpdateButtonClicked = sinon.spy();
      renderCrudToolbar({ onUpdateButtonClicked });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const updateMenuItem = within(contextMenu).getByText('Bulk update');
      userEvent.click(updateMenuItem);

      expect(onUpdateButtonClicked).to.have.been.calledOnce;
    });

    it('should call onDeleteButtonClicked when "Bulk delete" is clicked', function () {
      const onDeleteButtonClicked = sinon.spy();
      renderCrudToolbar({ onDeleteButtonClicked });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const deleteMenuItem = within(contextMenu).getByText('Bulk delete');
      userEvent.click(deleteMenuItem);

      expect(onDeleteButtonClicked).to.have.been.calledOnce;
    });

    it('should call refreshDocuments when "Refresh" is clicked', function () {
      const refreshDocuments = sinon.spy();
      renderCrudToolbar({ refreshDocuments });

      const toolbar = screen.getByTestId('query-bar').closest('div');
      userEvent.click(toolbar!, { button: 2 });

      const contextMenu = screen.getByTestId('context-menu');
      const refreshMenuItem = within(contextMenu).getByText('Refresh');
      userEvent.click(refreshMenuItem);

      expect(refreshDocuments).to.have.been.calledOnce;
    });

    describe('conditional menu items', function () {
      it('should not show import/export items when enableImportExport is false', async function () {
        await preferences.savePreferences({ enableImportExport: false });
        renderCrudToolbar();

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Import JSON or CSV file')).to
          .not.exist;
        expect(within(contextMenu).queryByText('Export query results...')).to
          .not.exist;
        expect(within(contextMenu).queryByText('Export full collection...')).to
          .not.exist;
      });

      it('should not show insert document item when readonly is true', function () {
        renderCrudToolbar({ readonly: true });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Insert document...')).to.not
          .exist;
      });

      it('should not show bulk operations when readonly is true', function () {
        renderCrudToolbar({ readonly: true });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Bulk update')).to.not.exist;
        expect(within(contextMenu).queryByText('Bulk delete')).to.not.exist;
      });

      it('should not show bulk operations when isWritable is false', function () {
        renderCrudToolbar({ isWritable: false });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Bulk update')).to.not.exist;
      });

      it('should not show bulk operations when query has skip', function () {
        renderCrudToolbar({ querySkip: 10 });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Bulk update')).to.not.exist;
      });

      it('should not show bulk operations when query has limit', function () {
        renderCrudToolbar({ queryLimit: 10 });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).queryByText('Bulk update')).to.not.exist;
        expect(within(contextMenu).queryByText('Bulk delete')).to.not.exist;
      });

      it('should show all applicable items when conditions are met', function () {
        renderCrudToolbar({
          readonly: false,
          isWritable: true,
          querySkip: 0,
          queryLimit: 0,
        });

        const toolbar = screen.getByTestId('query-bar').closest('div');
        userEvent.click(toolbar!, { button: 2 });

        const contextMenu = screen.getByTestId('context-menu');
        expect(within(contextMenu).getByText('Expand all documents')).to.be
          .visible;
        expect(within(contextMenu).getByText('Import JSON or CSV file')).to.be
          .visible;
        expect(within(contextMenu).getByText('Insert document...')).to.be
          .visible;
        expect(within(contextMenu).getByText('Export query results...')).to.be
          .visible;
        expect(within(contextMenu).getByText('Export full collection...')).to.be
          .visible;
        expect(within(contextMenu).getByText('Bulk update')).to.be.visible;
        expect(within(contextMenu).getByText('Bulk delete')).to.be.visible;
        expect(within(contextMenu).getByText('Refresh')).to.be.visible;
      });
    });
  });

  describe('insights signal functionality', function () {
    it('should show "Tell me more" button and hide standalone "Learn more" link when insights with onAssistantButtonClick is provided', function () {
      const onAssistantButtonClick = sinon.spy();
      const insights = {
        id: 'test-insight',
        title: 'Test Insight',
        description: 'This is a test insight.',
        learnMoreLink: 'https://example.com',
        onAssistantButtonClick,
      };

      renderCrudToolbar({
        insights,
      });

      userEvent.click(screen.getByRole('button', { name: /insight/i }));

      expect(screen.getByRole('button', { name: 'Tell me more' })).to.exist;
      expect(screen.getByText('Tell me more')).to.exist;

      const learnMoreLinks = screen.getAllByTestId('insight-signal-link');
      expect(learnMoreLinks).to.have.length(1);
    });

    it('should show "Learn more" link and hide "Tell me more" button when insights without onAssistantButtonClick is provided', function () {
      const insights = {
        id: 'test-insight',
        title: 'Test Insight',
        description: 'This is a test insight.',
        learnMoreLink: 'https://example.com',
      };

      renderCrudToolbar({
        insights,
      });

      userEvent.click(screen.getByRole('button', { name: /insight/i }));

      expect(screen.getByTestId('insight-signal-link')).to.exist;
      expect(screen.getByText('Learn more')).to.exist;

      expect(() =>
        screen.getByRole('button', { name: 'Tell me more' })
      ).to.throw();
    });

    it('should call onAssistantButtonClick when "Tell me more" button is clicked', function () {
      const onAssistantButtonClick = sinon.spy();
      const insights = {
        id: 'test-insight',
        title: 'Test Insight',
        description: 'This is a test insight.',
        learnMoreLink: 'https://example.com',
        onAssistantButtonClick,
      };

      renderCrudToolbar({
        insights,
      });

      userEvent.click(screen.getByRole('button', { name: /insight/i }));

      const tellMeMoreButton = screen.getByRole('button', {
        name: 'Tell me more',
      });
      userEvent.click(tellMeMoreButton);

      expect(onAssistantButtonClick).to.have.been.calledOnce;
    });

    it('should not render signal popover when insights is not provided', function () {
      renderCrudToolbar();

      expect(() => screen.getByRole('button', { name: /insight/i })).to.throw();
    });
  });

  describe('Mock Data Generator menu item', function () {
    it('shows the action for an eligible collection when the feature flag is on', async function () {
      await preferences.savePreferences({ enableMockDataGenerator: true });
      renderCrudToolbar({
        isMockDataGeneratorEligible: true,
      });

      // Open the Add Data dropdown menu
      userEvent.click(screen.getByTestId('crud-add-data-show-actions'));

      expect(screen.getByText('Generate mock data script')).to.be.visible;
    });

    it('should not show "Generate mock data script" menu item when not enabled', function () {
      renderCrudToolbar({
        isMockDataGeneratorEligible: false,
      });

      userEvent.click(screen.getByTestId('crud-add-data-show-actions'));

      expect(screen.queryByText('Generate mock data script')).to.not.exist;
    });

    it('should emit "open-mock-data-generator-modal" event when "Generate mock data script" is clicked', async function () {
      await preferences.savePreferences({ enableMockDataGenerator: true });
      const { localAppRegistry } = renderCrudToolbar({
        isMockDataGeneratorEligible: true,
      });
      const emitSpy = sinon.spy(localAppRegistry, 'emit');

      userEvent.click(screen.getByTestId('crud-add-data-show-actions'));
      userEvent.click(screen.getByText('Generate mock data script'));

      expect(emitSpy).to.have.been.calledOnceWith(
        'open-mock-data-generator-modal'
      );
    });

    it('keeps Add data disabled for a non-writable collection', function () {
      renderCrudToolbar({
        isMockDataGeneratorEligible: true,
        isWritable: false,
      });
      expect(
        screen.getByTestId('crud-add-data-show-actions')
      ).to.have.attribute('aria-disabled', 'true');
    });
  });
});
