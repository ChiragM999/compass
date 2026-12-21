import React from 'react';
import { expect } from 'chai';
import { Binary, Int32 } from 'bson';
import HadronDocument from '@mongodb-js/hadron-document';
import { DocumentList } from '@mongodb-js/compass-components';
import {
  render,
  screen,
  userEvent,
  fireEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  getCellProps,
  expectOnlyCommand,
  expectOnlyActions,
  renderTable,
  cell,
  useTableViewport,
} from '../../../test/document-table-helper';
import CellRenderer from './cell-renderer';

function renderCell(doc: HadronDocument, editing = false) {
  const props = getCellProps(doc);
  const view = render(<CellRenderer {...props} editing={editing} />);
  return {
    ...view,
    ...props,
    address: { uuid: doc.uuid, columnId: props.field.id },
  };
}

function undo(doc: HadronDocument) {
  const { actions } = renderTable([
    doc,
    new HadronDocument({ _id: '2', field1: 'other' }),
  ]);
  const target = cell(0, 'field1');
  userEvent.hover(target);
  userEvent.click(within(target).getByRole('button', { name: 'Undo change' }));
  return actions;
}

describe('<CellRenderer />', function () {
  useTableViewport();

  describe('#render', function () {
    describe('element is valid', function () {
      it('renders the element value correctly', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        renderCell(doc);
        expect(screen.getByText('value')).to.exist;
      });

      it('does not render the undo button', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        renderCell(doc);
        expect(screen.queryByLabelText('Undo change')).to.not.exist;
      });
    });

    describe('element is added', function () {
      it('renders the cell as added with value and undo button', function () {
        const doc = new HadronDocument({ _id: '1' });
        doc.insertEnd('field1', 'value');
        const { container } = renderCell(doc);
        expect(screen.getByText('value')).to.exist;
        expect(container.querySelector('.table-view-cell-is-added')).to.exist;
        expect(screen.getByLabelText('Undo change')).to.exist;
      });
    });

    describe('element is modified', function () {
      it('renders the element as modified with undo button', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        doc.get('field1')?.edit('a new value');
        const { container } = renderCell(doc);
        expect(screen.getByText('a new value')).to.exist;
        expect(container.querySelector('.table-view-cell-is-edited')).to.exist;
        expect(screen.getByLabelText('Undo change')).to.exist;
      });
    });

    describe('element is removed', function () {
      it('renders the element as removed with undo button', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        doc.get('field1')?.remove();
        const { container } = renderCell(doc);
        expect(container.querySelector('.table-view-cell-is-deleted')).to.exist;
        expect(screen.getByText('Deleted field')).to.exist;
        expect(screen.getByLabelText('Undo change')).to.exist;
      });
    });

    describe('element is invalid', function () {
      it('renders the element as invalid', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        doc.get('field1')?.setInvalid('invalid', 'String', 'message');
        const { container } = renderCell(doc);
        expect(container.querySelector('.table-view-cell-is-invalid')).to.exist;
        expect(screen.getByText('invalid')).to.exist;
      });
    });

    describe('element is empty', function () {
      it('clears an added field while its column is being removed', function () {
        const doc = new HadronDocument({ _id: '1' });
        doc.insertEnd('field1', 'draft');
        const props = getCellProps(doc);
        const { rerender } = render(<CellRenderer {...props} />);
        expect(screen.getByText('draft')).to.exist;
        rerender(<CellRenderer {...props} element={undefined} />);
        expect(screen.getByText('No field')).to.exist;
        expect(screen.queryByLabelText('Undo change')).not.to.exist;
      });

      it('renders the element as empty without undo button', function () {
        const doc = new HadronDocument({ _id: '1' });
        const { container } = renderCell(doc);
        expect(container.querySelector('.table-view-cell-is-empty')).to.exist;
        expect(screen.getByText('No field')).to.exist;
        expect(screen.queryByLabelText('Undo change')).not.to.exist;
        expect(screen.queryByLabelText('Expand')).to.not.exist;
      });
    });

    describe('index of element is out of range', function () {
      it('renders the element as uneditable', function () {
        const doc = new HadronDocument({ _id: '1', array: [1, 2] });
        renderTable(
          [doc, new HadronDocument({ _id: '2', array: [1, 2, 3, 4, 5] })],
          [],
          {
            table: {
              doc: null,
              editParams: null,
              path: ['array'],
              types: ['Array'],
            },
          }
        );
        const uneditable = cell(0, '4').querySelector(
          '.table-view-cell-is-uneditable'
        );
        expect(uneditable).to.exist;
        expect(uneditable?.textContent).to.equal('');
        expect(screen.queryByLabelText('Expand')).to.not.exist;
      });
    });

    describe('parent type of element is incorrect', function () {
      it('is array, object expected - renders as uneditable', function () {
        const doc = new HadronDocument({ _id: '1', array: [1, 2] });
        renderTable(
          [doc, new HadronDocument({ _id: '2', array: { 1: 'one' } })],
          [],
          {
            table: {
              doc: null,
              editParams: null,
              path: ['array'],
              types: ['Object'],
            },
          }
        );
        const uneditable = cell(0, '1').querySelector(
          '.table-view-cell-is-uneditable'
        );
        expect(uneditable).to.exist;
        expect(uneditable?.textContent).to.equal('');
        expect(screen.queryByLabelText('Expand')).to.not.exist;
      });

      it('is object, array expected - renders as uneditable', function () {
        const doc = new HadronDocument({
          _id: '1',
          obj: { field1: 1, field2: 2 },
        });
        renderTable([doc, new HadronDocument({ _id: '2', obj: ['one'] })], [], {
          table: {
            doc: null,
            editParams: null,
            path: ['obj'],
            types: ['Array'],
          },
        });
        const uneditable = cell(0, '0').querySelector(
          '.table-view-cell-is-uneditable'
        );
        expect(uneditable).to.exist;
        expect(uneditable?.textContent).to.equal('');
        expect(screen.queryByLabelText('Expand')).to.not.exist;
      });
    });

    describe('element is expandable', function () {
      it('shows the expand button when the pointer enters the cell', function () {
        const doc = new HadronDocument({ _id: '1', field1: { subfield1: 1 } });
        renderCell(doc);
        const label = screen.getByText('{} 1 fields');
        expect(screen.queryByLabelText('Expand field')).not.to.exist;
        userEvent.hover(label);
        expect(screen.getByLabelText('Expand field')).to.exist;
      });
    });

    describe('element is array', function () {
      it('renders the element correctly', function () {
        const doc = new HadronDocument({ _id: '1', field1: [1, 2, 3] });
        renderCell(doc);
        expect(screen.getByText('[] 3 elements')).to.exist;
      });
    });

    describe('element is expandable and modified', function () {
      it('renders both undo and expand buttons', function () {
        const doc = new HadronDocument({ _id: '1', field1: { subfield1: 1 } });
        doc.getChild(['field1', 'subfield1'])?.edit('a new value');
        const { container } = renderCell(doc);
        expect(container.querySelector('.table-view-cell-circle-button-left'))
          .to.exist;
        expect(screen.getByLabelText('Undo change')).to.exist;
        expect(screen.getByLabelText('Expand field')).to.exist;
      });
    });
  });

  describe('display options', function () {
    it('updates timezone and legacy UUID text on the same mounted cells', function () {
      const date = getCellProps(
        new HadronDocument({
          _id: '1',
          field1: new Date('2024-01-01T00:00:00Z'),
        })
      );
      const binary = getCellProps(
        new HadronDocument({
          _id: '2',
          field1: Binary.createFromHexString(
            '0123456789abcdef0123456789abcdef',
            Binary.SUBTYPE_UUID_OLD
          ),
        })
      );
      const cells = (
        <>
          <CellRenderer {...date} />
          <CellRenderer {...binary} />
        </>
      );
      const { container, rerender } = render(
        <DocumentList.BSONDisplayOptionsProvider
          timezone="UTC"
          legacyUUIDDisplayEncoding=""
        >
          {cells}
        </DocumentList.BSONDisplayOptionsProvider>
      );
      const hint = () =>
        screen.getByTestId('date-with-timezone-hint').textContent;
      const utc = hint();
      expect(utc).to.include('2024');
      expect(container.textContent).to.include(
        "Binary.createFromBase64('ASNFZ4mrze8BI0VniavN7w==', 3)"
      );
      rerender(
        <DocumentList.BSONDisplayOptionsProvider
          timezone="America/New_York"
          legacyUUIDDisplayEncoding="LegacyJavaUUID"
        >
          {cells}
        </DocumentList.BSONDisplayOptionsProvider>
      );
      expect(hint()).not.to.equal(utc);
      expect(hint()).to.include('2023');
      expect(container.textContent).to.include(
        "LegacyJavaUUID('efcdab89-6745-2301-efcd-ab8967452301')"
      );
    });
    it('shows the decrypted indicator with the field value', function () {
      renderCell(
        new HadronDocument({
          _id: '1',
          field1: 'value',
          [Symbol.for('@@mdb.decryptedKeys')]: ['field1'],
        })
      );
      expect(screen.getByText('value')).to.exist;
      expect(screen.getByTestId('hadron-document-element-decrypted-icon')).to
        .exist;
    });
  });

  describe('#actions', function () {
    describe('undo', function () {
      it('clicking undo on an element reverts it to original value', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        const value = doc.get('field1');
        value?.edit('a new value');
        undo(doc);
        expect(value?.isModified()).to.equal(false);
        expect(within(cell(0, 'field1')).getByText('value')).to.exist;
      });

      it('clicking undo on an added element calls elementRemoved action', function () {
        const doc = new HadronDocument({ _id: '1' });
        doc.insertEnd('field1', 'value');
        const actions = undo(doc);
        expect(actions.elementRemoved).to.have.been.calledOnceWithExactly(
          'field1',
          doc.uuid,
          false
        );
        expectOnlyActions(actions, 'elementRemoved');
        expect(within(cell(0, 'field1')).getByText('No field')).to.exist;
      });

      it('clicking undo on a type changed element calls elementTypeChanged action', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        doc.get('field1')?.edit(new Int32(100));
        const actions = undo(doc);
        expect(actions.elementTypeChanged).to.have.been.calledOnceWithExactly(
          'field1',
          'String',
          doc.uuid
        );
        expectOnlyActions(actions, 'elementTypeChanged');
        expect(within(cell(0, 'field1')).getByText('value')).to.exist;
      });

      it('clicking undo on a removed element calls elementAdded action', function () {
        const doc = new HadronDocument({ _id: '1', field1: 'value' });
        doc.get('field1')?.remove();
        const actions = undo(doc);
        expect(actions.elementAdded).to.have.been.calledOnceWithExactly(
          'field1',
          'String',
          doc.uuid
        );
        expectOnlyActions(actions, 'elementAdded');
        expect(within(cell(0, 'field1')).getByText('value')).to.exist;
      });
    });

    describe('drill down', function () {
      it('clicking expand button calls drillDown action', function () {
        const doc = new HadronDocument({ _id: '1', field1: { subfield1: 1 } });
        const { actions } = renderTable([doc]);
        userEvent.hover(screen.getByText('{} 1 fields'));
        userEvent.click(screen.getByRole('button', { name: 'Expand field' }));
        expect(actions.drillDown).to.have.been.calledOnceWithExactly(
          doc,
          doc.get('field1')
        );
        expectOnlyActions(actions, 'drillDown');
      });
    });

    describe('in non-editing mode', function () {
      it('clicking does not start editing', function () {
        const { commands } = renderCell(
          new HadronDocument({ _id: '1', field1: 'value' })
        );
        fireEvent.click(screen.getByText('value'));
        expectOnlyCommand(commands);
      });
    });

    describe('in editing mode', function () {
      it('clicking starts editing', function () {
        const { commands, address } = renderCell(
          new HadronDocument({ _id: '1', field1: 'value' }),
          true
        );
        fireEvent.click(screen.getByText('value'));
        expect(commands.begin).to.have.been.calledOnceWithExactly(address);
        expectOnlyCommand(commands, 'begin');
      });
    });
  });
});
