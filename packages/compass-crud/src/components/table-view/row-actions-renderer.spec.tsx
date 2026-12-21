import React from 'react';
import {
  render,
  screen,
  userEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import HadronDocument from '@mongodb-js/hadron-document';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  getEntry,
  getCommands,
  expectOnlyCommand,
  renderTable,
  row,
  useTableViewport,
} from '../../../test/document-table-helper';
import RowActionsRenderer from './row-actions-renderer';

function renderActions(access: 'all' | 'edit' | null = 'all') {
  const entry = getEntry(new HadronDocument({ _id: '1', field1: 'value' }));
  const commands = getCommands();
  commands.rowActions.returns(access);
  const selectRow = sinon.spy();
  render(
    <div role="row" tabIndex={-1} onClick={selectRow} onKeyDown={selectRow}>
      <RowActionsRenderer entry={entry} commands={commands} />
    </div>
  );
  expect(commands.rowActions).to.have.been.calledWithExactly(entry.doc.uuid);
  return { commands, uuid: entry.doc.uuid, selectRow };
}

describe('<RowActionsRenderer />', function () {
  useTableViewport();

  describe('#render', function () {
    it('renders all action buttons at top-level', function () {
      const { commands, uuid, selectRow } = renderActions();
      expect(screen.getByTitle('Edit Document')).to.exist;
      expect(screen.getByTitle('Copy Document')).to.exist;
      expect(screen.getByTitle('Clone Document')).to.exist;
      expect(screen.getByTitle('Delete Document')).to.exist;
      userEvent.click(screen.getByRole('button', { name: 'Copy Document' }));
      expect(commands.copy).to.have.been.calledOnceWithExactly(uuid);
      expectOnlyCommand(commands, 'copy');
      expect(selectRow).not.to.have.been.called;
    });

    it('restores actions after cancelling a draft and copies without selecting the row', function () {
      const doc = new HadronDocument({ _id: '1', field1: 'value' });
      const { actions } = renderTable([doc]);
      for (const name of ['Edit Document', 'Delete Document']) {
        userEvent.hover(row(0));
        userEvent.click(within(row(0)).getByTitle(name));
        expect(within(row(0)).queryByTestId('table-view-row-actions')).not.to
          .exist;
        userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        userEvent.hover(row(0));
        expect(
          within(
            within(row(0)).getByTestId('table-view-row-actions')
          ).getAllByRole('button')
        ).to.have.length(4);
      }
      userEvent.click(within(row(0)).getByTitle('Copy Document'));
      expect(actions.copyToClipboard).to.have.been.calledOnceWithExactly(doc);
    });

    it('renders only edit button when nested', function () {
      renderActions('edit');
      expect(screen.getByTitle('Edit Document')).to.exist;
      expect(screen.queryByTitle('Copy Document')).to.not.exist;
      expect(screen.queryByTitle('Clone Document')).to.not.exist;
      expect(screen.queryByTitle('Delete Document')).to.not.exist;
    });

    it('does not render buttons when not editable', function () {
      renderActions(null);
      expect(screen.queryByTitle('Edit Document')).to.not.exist;
      expect(screen.queryByTitle('Copy Document')).to.not.exist;
      expect(screen.queryByTitle('Clone Document')).to.not.exist;
      expect(screen.queryByTitle('Delete Document')).to.not.exist;
    });
  });

  describe('#actions', function () {
    it('clicking edit button opens the editing footer', function () {
      const { commands, uuid } = renderActions();
      userEvent.click(screen.getByTitle('Edit Document'));
      expect(commands.openFooter).to.have.been.calledOnceWithExactly(
        uuid,
        'editing'
      );
      expectOnlyCommand(commands, 'openFooter');
    });

    it('clicking clone button clones the selected document', function () {
      const { commands, uuid } = renderActions();
      userEvent.click(screen.getByTitle('Clone Document'));
      expect(commands.clone).to.have.been.calledOnceWithExactly(uuid);
      expectOnlyCommand(commands, 'clone');
    });

    it('clicking delete button opens the deleting footer', function () {
      const { commands, uuid } = renderActions();
      userEvent.click(screen.getByTitle('Delete Document'));
      expect(commands.openFooter).to.have.been.calledOnceWithExactly(
        uuid,
        'deleting'
      );
      expectOnlyCommand(commands, 'openFooter');
    });

    it('clicking edit button when nested opens the editing footer', function () {
      const { commands, uuid } = renderActions('edit');
      userEvent.click(screen.getByTitle('Edit Document'));
      expect(commands.openFooter).to.have.been.calledOnceWithExactly(
        uuid,
        'editing'
      );
      expectOnlyCommand(commands, 'openFooter');
    });
  });
});
