import React from 'react';
import { expect } from 'chai';
import { ObjectId } from 'bson';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  screen,
  render,
  userEvent,
  fireEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  cell,
  editCell,
  expectOnlyActions,
  getCellProps,
  renderTable,
  useTableViewport,
} from '../../../test/document-table-helper';
import CellEditor from './cell-editor';

function edit(
  doc = new HadronDocument({ _id: '1', field1: 'value' }),
  key = 'field1',
  path: string[] = [],
  others: HadronDocument[] = []
) {
  const view = renderTable([doc, ...others], path);
  editCell(0, key);
  return { ...view, doc };
}

function addField() {
  const view = edit(
    new HadronDocument({ _id: '1', field1: 'value', fieldname: 'original' })
  );
  userEvent.click(button('Add field'));
  userEvent.click(screen.getByTestId('add-field-after'));
  return view;
}

function editEmpty(...values: unknown[]) {
  return edit(
    new HadronDocument({ _id: '1' }),
    'field1',
    [],
    values.map(
      (field1, i) => new HadronDocument({ _id: String(i + 2), field1 })
    )
  );
}

function input(name = 'Value') {
  return screen.getByRole<HTMLInputElement>('textbox', { name });
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

function finish(target: HTMLElement, key = 'Enter') {
  fireEvent.keyDown(target, { key, keyCode: key === 'Enter' ? 13 : 27 });
  expect(screen.queryByTestId('table-view-cell-editor-value-input')).not.to
    .exist;
  expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to.exist;
}

function expectNoButtons(...names: string[]) {
  for (const name of names)
    expect(screen.queryByRole('button', { name })).not.to.exist;
}

describe('<CellEditor />', function () {
  useTableViewport();

  describe('#render', function () {
    describe('editable element', function () {
      it('renders the input field and type dropdown', function () {
        const { container } = edit();
        expect(container.querySelector('.table-view-cell-editor')).to.exist;
        expect(
          container.querySelector('.editable-element-value-wrapper-is-string')
        ).to.exist;
        expect(input().value).to.equal('value');
        expect(button(/Field type/).textContent).to.include('String');
      });

      it('renders the add field and remove field buttons', function () {
        edit();
        expect(button('Add field')).to.exist;
        expect(button('Remove field')).to.exist;
        expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to
          .exist;
        expectNoButtons('Expand field');
      });
    });

    describe('newly added element', function () {
      it('renders fieldname input, value input, and type dropdown', function () {
        addField();
        expect(input('Field Name')).to.exist;
        expect(input()).to.exist;
        expect(button(/Field type/)).to.exist;
        expectNoButtons('Add field', 'Remove field', 'Expand field');
      });
    });

    describe('empty element', function () {
      it('renders input field, type dropdown, and add button', function () {
        editEmpty('value');
        expect(input()).to.exist;
        expect(button(/Field type/)).to.exist;
        expect(button('Add field')).to.exist;
        expectNoButtons('Remove field', 'Expand field');
        expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to
          .exist;
      });
    });

    describe('expandable element', function () {
      it('renders type dropdown, expand, add, and remove buttons', function () {
        edit(new HadronDocument({ _id: '1', field1: { subfield1: 'value' } }));
        expect(button(/Field type/)).to.exist;
        expect(button('Expand field')).to.exist;
        expect(button('Add field')).to.exist;
        expect(button('Remove field')).to.exist;
        expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
        expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to
          .exist;
      });
    });

    describe('ObjectId', function () {
      it('top-level _id renders add field button only', function () {
        edit(new HadronDocument({ _id: new ObjectId() }), '_id');
        expect(button('Add field')).to.exist;
        expect(screen.queryByRole('button', { name: /Field type/ })).not.to
          .exist;
        expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
        expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to
          .exist;
        expectNoButtons('Remove field', 'Expand field');
      });

      it('sub-level _id renders type dropdown, add, remove buttons', function () {
        edit(
          new HadronDocument({ _id: '1', field1: { _id: new ObjectId() } }),
          '_id',
          ['field1']
        );
        expect(button(/Field type/)).to.exist;
        expect(button('Add field')).to.exist;
        expect(button('Remove field')).to.exist;
        expect(input()).to.exist;
        expect(screen.queryByRole('textbox', { name: 'Field Name' })).not.to
          .exist;
        expectNoButtons('Expand field');
      });
    });
  });

  describe('#actions', function () {
    describe('editable element', function () {
      it('handle edit - updates hadronElement and calls API on change', function () {
        const { doc } = edit();
        const value = input();
        userEvent.clear(value);
        userEvent.type(value, 'new input');
        expect(value.value).to.equal('new input');
        expect(doc.get('field1')?.currentValue).to.equal('new input');
        finish(value, 'Escape');
        expect(within(cell(0, 'field1')).getByText('new input')).to.exist;
      });

      it('routes paste to the active editor and finishes once on Enter', function () {
        const props = getCellProps(
          new HadronDocument({ _id: '1', field1: 'value' })
        );
        const address = {
          uuid: props.entry.doc.uuid,
          columnId: props.field.id,
        };
        props.commands.editor.returns({
          value: 'value',
          fieldName: 'field1',
          wasEmpty: false,
        });
        render(<CellEditor {...props} active editing />);
        const target = input();
        fireEvent.paste(target);
        fireEvent.change(target, { target: { value: '{broken}' } });
        expect(props.commands.change).to.have.been.calledOnceWithExactly(
          address,
          '{broken}',
          true
        );
        fireEvent.change(target, { target: { value: 'next' } });
        expect(props.commands.change.secondCall.args).to.deep.equal([
          address,
          'next',
          false,
        ]);
        fireEvent.keyDown(target, { key: 'Enter', keyCode: 13 });
        expect(props.commands.finish).to.have.been.calledOnce;
      });

      it('falls back to text when pasted JSON is invalid', function () {
        const { doc } = edit();
        const target = input();
        fireEvent.paste(target);
        fireEvent.change(target, { target: { value: '{broken}' } });
        finish(target);
        expect(doc.get('field1')?.currentValue).to.equal('{broken}');
        expect(cell(0, 'field1').textContent).to.contain('{broken}');
      });

      describe('handle type change', function () {
        it('when valid - updates the hadronElement type', function () {
          const { doc, actions } = edit(
            new HadronDocument({ _id: '1', field1: '100' })
          );
          const value = doc.get('field1');
          expect(value?.currentType).to.equal('String');
          const select = button(/Field type/);
          userEvent.click(select);
          const listbox = screen.getByRole('listbox');
          expect(listbox.id).to.equal(select.getAttribute('aria-controls'));
          userEvent.click(within(listbox).getByText('Int32'));
          expect(value?.currentType).to.equal('Int32');
          expect(value?.currentValue?.valueOf()).to.equal(100);
          finish(input());
          expect(actions.elementTypeChanged).to.have.been.calledOnceWithExactly(
            'field1',
            'Int32',
            doc.uuid
          );
        });
      });

      it('handle remove - clicking trash button marks element as removed', function () {
        const { doc, actions } = edit();
        userEvent.click(button('Remove field'));
        expect(doc.get('field1')?.isRemoved()).to.equal(true);
        expect(actions.elementMarkRemoved).to.have.been.calledOnceWithExactly(
          'field1',
          doc.uuid
        );
        expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
        expect(screen.getByText('Deleted field')).to.exist;
      });

      it('handle remove - for added element, calls elementRemoved', function () {
        const doc = new HadronDocument({ _id: '1' });
        const value = doc.insertEnd('field1', 'value');
        const { actions } = edit(doc);
        userEvent.click(button('Remove field'));
        expect(value.isRemoved()).to.equal(true);
        expect(actions.elementRemoved).to.have.been.calledOnceWithExactly(
          'field1',
          doc.uuid,
          false
        );
        expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
      });
    });

    describe('newly added element', function () {
      it('set field name - allows typing field name', function () {
        const { actions, doc } = addField();
        const fieldInput = input('Field Name');
        userEvent.clear(fieldInput);
        userEvent.type(fieldInput, 'newName');
        expect(fieldInput.value).to.equal('newName');
        finish(fieldInput);
        expect(actions.renameColumn).to.have.been.calledOnceWithExactly(
          '$new',
          'newName'
        );
        expect(doc.get('newName')).to.exist;
        expect(cell(0, 'newName')).to.exist;
      });

      it('cancels the edit when the field name duplicates an existing column', function () {
        const { actions, doc } = addField();
        const fieldInput = input('Field Name');
        userEvent.clear(fieldInput);
        userEvent.type(fieldInput, 'fieldname');
        expect(fieldInput.value).to.equal('fieldname');
        finish(fieldInput);
        expect(actions.removeColumn).to.have.been.calledOnceWithExactly('$new');
        expect(actions.renameColumn).not.to.have.been.called;
        expect(doc.get('$new')).not.to.exist;
        expect(cell(0, 'fieldname').textContent).to.include('original');
      });
    });

    describe('empty element', function () {
      function expectDefault(type: string, ...values: unknown[]) {
        const { doc, actions } = editEmpty(...values);
        expect(doc.get('field1')?.currentType).to.equal(type);
        expectOnlyActions(actions);
        finish(cell(0, 'field1'));
        expect(doc.get('field1')).not.to.exist;
        expect(cell(0, 'field1').textContent).to.include('No field');
        expectOnlyActions(actions);
      }
      it('header exists - sets initial type from header bsonType', function () {
        expectDefault('Date', new Date(0));
      });
      it('header with mixed type - sets initial type to String', function () {
        expectDefault('String', 'text', new Date(0));
      });
      it('header with Undefined type - sets initial type to Undefined', function () {
        expectDefault('Undefined', undefined);
      });
      it('close with editing - allows typing value', function () {
        const { doc, actions } = editEmpty('value');
        const target = input();
        userEvent.clear(target);
        userEvent.type(target, 'new input');
        expect(target.value).to.equal('new input');
        expect(doc.get('field1')?.currentValue).to.equal('new input');
        finish(target);
        expect(actions.elementAdded).to.have.been.calledOnceWithExactly(
          'field1',
          'String',
          doc.uuid
        );
        expect(cell(0, 'field1').textContent).to.include('new input');
      });
    });

    describe('expandable element', function () {
      it('clicking on expand calls drillDown action and finishes editing', function () {
        const { doc, actions } = edit(
          new HadronDocument({ _id: '1', field1: { subfield1: 'value' } })
        );
        userEvent.click(button('Expand field'));
        expect(actions.drillDown).to.have.been.calledOnceWithExactly(
          doc,
          doc.get('field1')
        );
        expect(screen.queryByRole('button', { name: /Field type/ })).not.to
          .exist;
        expectOnlyActions(actions, 'drillDown');
      });
    });
  });
});
