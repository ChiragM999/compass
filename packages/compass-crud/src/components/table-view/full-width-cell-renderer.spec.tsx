import React from 'react';
import {
  act,
  render,
  screen,
  userEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import HadronDocument from '@mongodb-js/hadron-document';
import { Int32, ObjectId } from 'bson';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  cell,
  editCell,
  expectOnlyActions,
  getCommands,
  renderTable,
  row,
  scrollGrid,
  useTableViewport,
} from '../../../test/document-table-helper';
import FullWidthCellRenderer from './full-width-cell-renderer';
import type { FooterProps } from './table-contract';

function renderFooter(
  mode: FooterProps['entry']['mode'],
  doc = new HadronDocument({ _id: '1', field1: { subfield1: 'value' } })
) {
  const commands = getCommands();
  render(
    <FullWidthCellRenderer
      entry={{ kind: 'footer', doc, mode }}
      commands={commands}
    />
  );
  return { commands, doc };
}

function click(name: string) {
  userEvent.click(
    within(screen.getByTestId('document-footer')).getByRole('button', { name })
  );
}

function draft() {
  const original = { _id: '1', toAdd: '1', toTypeChange: '2' };
  const doc = new HadronDocument(original);
  doc.get('toAdd')?.remove();
  doc.insertEnd('toRemove', new Int32(3));
  doc.get('toTypeChange')?.edit(false);
  return { doc, original };
}

describe('<FullWidthCellRenderer />', function () {
  useTableViewport();

  describe('#render', function () {
    it('renders footer with cancel and update buttons in editing mode (unmodified)', function () {
      renderFooter('editing');
      expect(screen.getByTestId('document-footer')).to.exist;
      expect(screen.getByRole('button', { name: 'Cancel' })).to.exist;
      expect(screen.getByRole('button', { name: 'Update' })).to.exist;
    });

    it('renders footer with Modified status when document is modified', function () {
      const { doc } = draft();
      renderFooter('editing', doc);
      expect(screen.getByTestId('document-footer').dataset.status).to.equal(
        'Modified'
      );
      expect(screen.getByRole('button', { name: 'Cancel' })).to.exist;
      expect(screen.getByRole('button', { name: 'Update' })).to.exist;
    });

    it('renders footer with Deleting status and delete button in deleting mode', function () {
      renderFooter('deleting');
      expect(screen.getByTestId('document-footer').dataset.status).to.equal(
        'Deleting'
      );
      expect(screen.getByRole('button', { name: 'Cancel' })).to.exist;
      expect(screen.getByRole('button', { name: 'Delete' })).to.exist;
    });
  });

  describe('#actions', function () {
    describe('cancel update with valid element', function () {
      it('cancels document changes and removes footer', function () {
        const { doc, original } = draft();
        const { actions } = renderTable([doc]);
        editCell(0, 'toTypeChange');
        click('Cancel');
        expect(screen.queryByTestId('document-footer')).not.to.exist;
        expect(screen.queryByRole('button', { name: /Field type/ })).not.to
          .exist;
        expect(actions.replaceDoc).to.have.been.calledOnceWithExactly(
          doc.uuid,
          doc.uuid,
          original
        );
        expect(actions.cleanCols).to.have.been.calledOnce;
        expectOnlyActions(actions, 'replaceDoc', 'cleanCols');
        expect(doc.generateObject()).to.deep.equal(original);
        expect(cell(0, 'toAdd').textContent).to.include('1');
      });
    });

    describe('cancel update with uneditable row', function () {
      it('does not call replaceDoc or cleanCols but removes footer', function () {
        const { doc, original } = draft();
        const { actions } = renderTable([doc], ['field does not exist']);
        click('Cancel');
        expect(screen.queryByTestId('document-footer')).not.to.exist;
        expect(actions.replaceDoc).not.to.have.been.called;
        expect(actions.cleanCols).not.to.have.been.called;
        expectOnlyActions(actions);
        expect(doc.generateObject()).to.deep.equal(original);
      });
    });

    describe('cancel delete', function () {
      it('finishes editing and removes footer', function () {
        const { commands, doc } = renderFooter('deleting');
        click('Cancel');
        expect(commands.finish).to.have.been.calledOnce;
        expect(commands.closeFooter).to.have.been.calledOnceWithExactly(
          doc.uuid
        );
        sinon.assert.callOrder(commands.finish, commands.closeFooter);
        expect(commands.delete).not.to.have.been.called;
        expect(commands.update).not.to.have.been.called;
      });
    });

    describe('confirm update', function () {
      it('finishes editing and calls updateDocument', function () {
        const doc = new HadronDocument({ _id: new ObjectId(), toRemove: 1 });
        doc.insertEnd('newfield', 'value');
        doc.get('toRemove')?.remove();
        const { commands } = renderFooter('editing', doc);
        expect(screen.getByTestId('document-footer').dataset.status).to.equal(
          'Modified'
        );
        click('Update');
        expect(commands.finish).to.have.been.calledOnce;
        expect(commands.update).to.have.been.calledOnceWithExactly(
          doc.uuid,
          false
        );
        sinon.assert.callOrder(commands.finish, commands.update);
      });

      it('keeps server errors across scrolling and reviews a blocked update', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'before' });
        const docs = [
          doc,
          ...Array.from(
            { length: 60 },
            (_, i) =>
              new HadronDocument({ _id: String(i + 2), field1: 'next-' + i })
          ),
        ];
        const { actions } = renderTable(docs);
        editCell(0, 'field1');
        const target = screen.getByRole('textbox', { name: 'Value' });
        userEvent.clear(target);
        userEvent.type(target, 'after');
        click('Update');
        expect(actions.updateDocument).to.have.been.calledOnceWithExactly(doc);
        expect(doc.get('field1')?.currentValue).to.equal('after');
        expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
        scrollGrid(0, 28 * 40 + 38);
        expect(cell(40, 'field1').textContent).to.contain('next-39');
        act(() => doc.onUpdateError(new Error('server rejected draft')));
        scrollGrid(0, 0);
        expect(screen.getByTestId('document-footer').textContent).to.include(
          'server rejected draft'
        );
        click('Update');
        act(() => doc.onUpdateBlocked());
        actions.updateDocument.resetHistory();
        click('Review changes');
        expect(actions.updateDocument).to.have.been.calledOnceWithExactly(
          doc,
          true
        );
        act(() => doc.onUpdateSuccess({ _id: '1', field1: 'saved' }));
        expect(screen.queryByTestId('document-footer')).not.to.exist;
        expect(cell(0, 'field1').textContent).to.include('saved');
      });
    });

    describe('confirm delete', function () {
      it('finishes editing and calls removeDocument', function () {
        const { commands, doc } = renderFooter(
          'deleting',
          new HadronDocument({ _id: new ObjectId(), field: 'value' })
        );
        expect(screen.getByTestId('document-footer').dataset.status).to.equal(
          'Deleting'
        );
        click('Delete');
        expect(commands.finish).to.have.been.calledOnce;
        expect(commands.delete).to.have.been.calledOnceWithExactly(doc.uuid);
        sinon.assert.callOrder(commands.finish, commands.delete);
      });

      it('removes only the confirmed document on asynchronous success', function () {
        const doc = new HadronDocument({ _id: '1', name: 'first' });
        const { actions } = renderTable([
          doc,
          new HadronDocument({ _id: '2', name: 'second' }),
        ]);
        userEvent.hover(row(0));
        userEvent.click(within(row(0)).getByTitle('Delete Document'));
        click('Delete');
        expect(actions.removeDocument).to.have.been.calledOnceWithExactly(doc);
        expect(cell(0, 'name').textContent).to.include('first');
        act(() => doc.onRemoveSuccess());
        expect(screen.queryByTestId('document-footer')).not.to.exist;
        expect(cell(0, 'name').textContent).to.include('second');
      });
    });
  });
});
