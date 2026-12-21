import React from 'react';
import { expect } from 'chai';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  render,
  screen,
  userEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  getCellProps,
  expectOnlyCommand,
  renderTable,
  editCell,
  row,
  useTableViewport,
} from '../../../test/document-table-helper';
import AddFieldButton from './add-field-button';

function openMenu() {
  userEvent.click(screen.getByRole('button', { name: 'Add field' }));
}

function renderButton(field1: string | string[] | { subfield1: string }) {
  const props = getCellProps(new HadronDocument({ _id: '1', field1 }));
  render(<AddFieldButton {...props} active editing />);
  openMenu();
  return props;
}

function insert(doc: HadronDocument, action: string, path: string[] = []) {
  const { actions } = renderTable(
    [new HadronDocument({ _id: '1' }), new HadronDocument({ _id: '2' }), doc],
    path
  );
  editCell(2, 'field1');
  openMenu();
  userEvent.click(screen.getByTestId(action));
  return actions;
}

describe('<AddFieldButton />', function () {
  useTableViewport();

  it('renders actions for an object', function () {
    const { commands, entry, field } = renderButton({ subfield1: 'value' });
    expect(screen.queryByTestId('add-field-after')).to.exist;
    expect(screen.queryByTestId('add-child-to-object')).to.exist;
    expect(screen.queryByTestId('add-element-to-array')).to.not.exist;
    userEvent.click(screen.getByTestId('add-child-to-object'));
    expect(commands.add).to.have.been.calledOnceWithExactly(
      { uuid: entry.doc.uuid, columnId: field.id },
      true
    );
    expectOnlyCommand(commands, 'add');
  });

  it('renders actions for an array', function () {
    renderButton(['item1', 'item2']);
    expect(screen.queryByTestId('add-field-after')).to.exist;
    expect(screen.queryByTestId('add-child-to-object')).to.not.exist;
    expect(screen.queryByTestId('add-element-to-array')).to.exist;
  });

  it('renders actions for a non expandable value', function () {
    const { commands, entry, field } = renderButton('value');
    expect(screen.queryByTestId('add-field-after')).to.exist;
    expect(screen.queryByTestId('add-child-to-object')).to.not.exist;
    expect(screen.queryByTestId('add-element-to-array')).to.not.exist;
    userEvent.click(screen.getByTestId('add-field-after'));
    expect(commands.add).to.have.been.calledOnceWithExactly(
      { uuid: entry.doc.uuid, columnId: field.id },
      false
    );
    expectOnlyCommand(commands, 'add');
  });

  describe('add next field actions', function () {
    it('clicking add-field-after calls addColumn action at top level', function () {
      const doc = new HadronDocument({
        _id: '3',
        field1: 'value',
        field3: 'value3',
      });
      const actions = insert(doc, 'add-field-after');
      expect(actions.addColumn).to.have.been.calledOnceWithExactly(
        '$new',
        'field1',
        2,
        [],
        false,
        false,
        doc.uuid
      );
      expect(within(row(2)).getByRole('textbox', { name: 'Field Name' })).to
        .exist;
    });

    it('clicking add-field-after adds element after current element', function () {
      const doc = new HadronDocument({
        _id: '3',
        field1: 'value',
        field3: 'value3',
      });
      insert(doc, 'add-field-after');
      expect(doc.get('field1')?.nextElement?.currentKey).to.equal('$new');
      expect(doc.get('$new')?.nextElement?.currentKey).to.equal('field3');
    });

    it('clicking add-field-after in nested object view calls addColumn correctly', function () {
      const doc = new HadronDocument({ _id: '3', field0: { field1: 'value' } });
      const actions = insert(doc, 'add-field-after', ['field0']);
      expect(actions.addColumn).to.have.been.calledOnceWithExactly(
        '$new',
        'field1',
        2,
        ['field0'],
        false,
        false,
        doc.uuid
      );
      expect(
        doc.getChild(['field0', 'field1'])?.nextElement?.currentKey
      ).to.equal('$new');
    });
  });

  describe('add element to object actions', function () {
    it('clicking add-child-to-object calls drillDown action', function () {
      const doc = new HadronDocument({
        _id: '3',
        field1: { subfield1: 'value' },
      });
      const actions = insert(doc, 'add-child-to-object');
      expect(actions.drillDown).to.have.been.calledOnceWithExactly(
        doc,
        doc.get('field1'),
        { colId: '$new', rowIndex: 2 }
      );
      expect(
        doc.getChild(['field1', 'subfield1'])?.nextElement?.currentKey
      ).to.equal('$new');
    });
  });

  describe('add element to array actions', function () {
    it('clicking add-element-to-array calls drillDown action', function () {
      const doc = new HadronDocument({
        _id: '3',
        field1: ['value0', 'value1', 'value2'],
      });
      const actions = insert(doc, 'add-element-to-array');
      expect(actions.drillDown).to.have.been.calledOnceWithExactly(
        doc,
        doc.get('field1'),
        { colId: 3, rowIndex: 2 }
      );
      expect(doc.get('field1')?.elements?.lastElement?.currentKey).to.equal(3);
    });
  });
});
