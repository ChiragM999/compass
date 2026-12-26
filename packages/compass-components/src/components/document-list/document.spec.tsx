import React, { useState } from 'react';
import { expect } from 'chai';
import {
  act,
  render,
  cleanup,
  screen,
  within,
  waitFor,
  userEvent,
  fireEvent,
} from '@mongodb-js/testing-library-compass';
import HadronDocument, { ElementEvents } from '@mongodb-js/hadron-document';
import Document from './document';
import { DocumentFieldsContext } from './document-fields-context';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const reactCompiler = require('@mongodb-js/mocha-config-compass/react-compiler');

const CompiledDocument: typeof Document =
  reactCompiler.requireWithReactCompiler(require.resolve('./document')).default;

const EditableDoc = ({ doc }: { doc: HadronDocument }) => {
  const [editing, setEditing] = useState(false);

  return (
    <Document
      value={doc}
      editable
      editing={editing}
      onEditStart={() => {
        setEditing(true);
      }}
    ></Document>
  );
};

describe('Document', function () {
  let doc: HadronDocument;
  beforeEach(function () {
    doc = new HadronDocument({
      str: 'abc',
      num: 123,
      date: new Date(0),
      null_value: null,
      // Regression test for very large numbers of parameters passed to
      // Math.max(). One test starts to fail at around 62535 line breaks, more
      // after that. It depends on how much data is already on the stack at that
      // point.
      crazy_string: Array.from({ length: 100000 }, () => '\n').join('\n'),
    });
  });

  afterEach(cleanup);

  for (const [build, DocumentComponent] of [
    ['source', Document],
    ['React Compiler', CompiledDocument],
  ] as const) {
    it(`keeps hidden fields in the document and shows them during edits or on request (${build})`, function () {
      const value = new HadronDocument({
        _id: 1,
        visible: 'chosen',
        hidden: 'other',
      });
      const View = ({ editing = false }: { editing?: boolean }) => {
        const [revealed, setRevealed] = useState(false);
        const layout = {
          fields: ['visible'],
          only: true,
          canPin: true,
          toggle() {},
          revealed: new Set(revealed ? [value] : []),
          setRevealed(document: HadronDocument, next: boolean) {
            if (document === value) setRevealed(next);
          },
        };
        return (
          <DocumentFieldsContext.Provider value={layout}>
            <DocumentComponent value={value} editable editing={editing} />
          </DocumentFieldsContext.Provider>
        );
      };
      const { rerender } = render(<View />);
      expect(screen.queryByText('hidden')).to.equal(null);
      fireEvent.click(screen.getByRole('button', { name: '2 more fields' }));
      expect(screen.getByText('hidden')).to.exist;
      fireEvent.click(screen.getByRole('button', { name: 'Fewer fields' }));
      expect(screen.queryByText('hidden')).to.equal(null);
      rerender(<View editing />);
      expect(screen.getByDisplayValue('hidden')).to.exist;
      expect(Object.keys(value.generateObject())).to.deep.equal([
        '_id',
        'visible',
        'hidden',
      ]);
    });
  }

  it('uses the singular label when one field is hidden', function () {
    render(
      <DocumentFieldsContext.Provider
        value={{
          fields: ['_id'],
          only: true,
          canPin: true,
          toggle() {},
          setRevealed() {},
        }}
      >
        <Document value={new HadronDocument({ _id: 1, hidden: 'other' })} />
      </DocumentFieldsContext.Provider>
    );
    expect(screen.getByRole('button', { name: '1 more field' })).to.exist;
  });

  it('shows the timestamp hint from the compact List renderer', function () {
    render(<Document value={new HadronDocument({ time: 1764547200000 })} />);
    const value = screen.getByTitle("Long('1764547200000')");
    fireEvent.pointerOver(value);
    expect(value.title).to.include('If this is a time: December 1, 2025');
  });

  it('should render HadronDocument keys and values', function () {
    render(<Document value={doc}></Document>);
    expect(screen.getByText('str')).to.exist;
    expect(screen.getByTitle('"abc"')).to.exist;

    expect(screen.getByText('num')).to.exist;
    expect(screen.getByTitle('123')).to.exist;

    expect(screen.getByText('date')).to.exist;
    expect(screen.getByTitle('1970-01-01T00:00:00.000+00:00')).to.exist;
  });

  it('isolate the bidi context of editable keys', function () {
    render(<Document value={new HadronDocument({ name: 1 })}></Document>);

    expect(getComputedStyle(screen.getByText('name')).unicodeBidi).to.equal(
      'isolate'
    );
  });

  it('isolate the bidi context of keys that cannot be edited', function () {
    render(<Document value={new HadronDocument({ _id: 1 })}></Document>);

    expect(getComputedStyle(screen.getByText('_id')).unicodeBidi).to.equal(
      'isolate'
    );
  });

  it('renders a readonly document with no fields as an empty document', function () {
    render(<Document value={new HadronDocument({})}></Document>);
    const empty = screen.getByTestId('readonly-document-empty');
    expect(empty).to.exist;
    expect(empty.textContent).to.equal('(empty document)');
  });

  it('does not render the empty document placeholder for editable documents', function () {
    render(<Document value={new HadronDocument({})} editable></Document>);
    expect(screen.queryByTestId('readonly-document-empty')).to.not.exist;
  });

  describe('edit mode', function () {
    it('should change element key name on edit', function () {
      render(<Document value={doc} editable editing></Document>);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('str')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }
      const keyEditor = within(el).getByTestId('hadron-document-key-editor');

      userEvent.clear(keyEditor);
      userEvent.keyboard('new_name');
      userEvent.tab();

      expect(screen.getByDisplayValue('new_name')).to.exist;

      expect(doc.get('new_name')?.key).to.eq('str');
      expect(doc.get('new_name')?.currentKey).to.eq('new_name');
    });

    it('should change element string value on edit', function () {
      render(<Document value={doc} editable editing></Document>);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('str')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }

      const valueEditor = within(el).getByTestId(
        'hadron-document-value-editor'
      );

      userEvent.clear(valueEditor);
      userEvent.keyboard('bla');
      userEvent.tab();

      expect(doc.get('str')?.currentValue).to.eq('bla');
      expect(doc.get('str')?.currentType).to.eq('String');
    });

    it('should change element number value on edit', function () {
      render(<Document value={doc} editable editing></Document>);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('num')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }

      const valueEditor = within(el).getByTestId(
        'hadron-document-value-editor'
      );

      userEvent.clear(valueEditor);
      userEvent.keyboard('321');
      userEvent.tab();

      expect(doc.get('num')?.currentValue?.valueOf()).to.eq(321);
      expect(doc.get('num')?.currentType).to.eq('Int32');
    });

    it('should change element date value on edit', function () {
      render(<Document value={doc} editable editing></Document>);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('date')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }

      const valueEditor = within(el).getByTestId(
        'hadron-document-value-editor'
      );

      userEvent.clear(valueEditor);
      userEvent.keyboard('2000-01-01');
      userEvent.tab();

      expect((doc.get('date')?.currentValue as Date).toISOString()).to.eq(
        '2000-01-01T00:00:00.000Z'
      );
      expect(doc.get('date')?.currentType).to.eq('Date');
    });

    it('should change element date value with the native date picker', async function () {
      const newDate = new Date('2000-01-01T01:02:03.004Z');
      render(<Document value={doc} editable editing></Document>);
      doc.get('date')?.edit(newDate);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('date')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }

      const picker = within(el).getByTestId<HTMLInputElement>(
        'hadron-document-date-picker'
      );

      await waitFor(() => {
        expect(picker.value).to.eq('2000-01-01T01:02:03.004');
      });

      fireEvent.change(picker, {
        target: { value: '2024-06-05T12:34:56.789' },
      });

      expect(doc.get('date')?.currentType).to.eq('Date');
      expect((doc.get('date')?.currentValue as Date).toISOString()).to.eq(
        '2024-06-05T12:34:56.789Z'
      );
    });

    it('should change element type on edit', function () {
      render(<Document value={doc} editable editing></Document>);

      const el = document.querySelector<HTMLElement>(
        `[data-id="${doc.get('num')?.uuid}"]`
      );
      if (!el) {
        throw new Error('Could not find element');
      }

      const typeEditor = within(el).getByTestId('hadron-document-type-editor');

      userEvent.selectOptions(typeEditor, 'String');
      userEvent.tab();

      expect(doc.get('num')?.currentValue?.valueOf()).to.eq('123');
      expect(doc.get('num')?.currentType).to.eq('String');
    });
  });

  it('should render decrypted fields specially', function () {
    const obj = {
      _id: 0,
      key1: 'a',
      key2: 'b',
      key3: 'c',
      [Symbol.for('@@mdb.decryptedKeys')]: ['key1', 'key2'],
    };
    doc = new HadronDocument(obj);
    render(<Document value={doc}></Document>);
    expect(screen.getAllByTitle('Encrypted Field')).to.have.lengthOf(2);
  });

  it('should allow editing the null value (COMPASS-5697)', function () {
    render(<Document value={doc} editable editing></Document>);

    const el = document.querySelector<HTMLElement>(
      `[data-id="${doc.get('null_value')?.uuid}"]`
    );
    if (!el) {
      throw new Error('Could not find element');
    }

    const typeEditor = within(el).getByTestId('hadron-document-type-editor');

    userEvent.selectOptions(typeEditor, 'String');
    userEvent.tab();

    const valueEditor = within(el).getByTestId('hadron-document-value-editor');

    userEvent.clear(valueEditor);
    userEvent.keyboard('foo bar');
    userEvent.tab();

    expect(doc.get('null_value')?.currentValue?.valueOf()).to.eq('foo bar');
    expect(doc.get('null_value')?.currentType).to.eq('String');
  });

  it('refreshes direct edits and conversions, then releases listeners on mode and document changes', function () {
    const first = new HadronDocument({ text: 'before', other: 2 });
    const second = new HadronDocument({ text: 'second' });
    const [text] = first.elements;
    const { rerender, unmount } = render(<Document value={first} editable />);
    expect(first.listenerCount(ElementEvents.Edited)).to.equal(1);
    act(() => text.edit('after'));
    expect(screen.getByTitle('"after"')).to.exist;
    act(() => text.edit({ child: 'nested' }));
    userEvent.click(screen.getByLabelText('Expand field items'));
    expect(screen.getByTitle('"nested"')).to.exist;
    act(() => text.revert());
    expect(screen.getByTitle('"before"')).to.exist;
    expect(screen.queryByText('child')).not.to.exist;
    rerender(<Document value={first} editable editing />);
    expect(first.listenerCount(ElementEvents.Edited)).to.equal(0);
    rerender(<Document value={second} editable />);
    expect(first.listenerCount(ElementEvents.Edited)).to.equal(0);
    expect(screen.getByTitle('"second"')).to.exist;
    unmount();
    expect(second.listenerCount(ElementEvents.Edited)).to.equal(0);
  });

  it('keeps the double-click target after a sibling is inserted before it', function () {
    const model = new HadronDocument({ a: 'first', b: 'second' });
    render(<EditableDoc doc={model} />);
    act(() => {
      model.insertBeginning('start', 'new');
    });
    userEvent.dblClick(screen.getByTitle('"second"'));
    const input = screen.getByDisplayValue('second');
    expect(document.activeElement).to.equal(input);
    userEvent.keyboard('x');
    expect(String(model.get('b')?.currentValue)).to.include('x');
    expect(model.get('a')?.currentValue).to.equal('first');
  });

  it('can hide the last page of nested fields and revert removal of their parent', function () {
    const model = new HadronDocument({
      list: Array.from({ length: 26 }, (_, i) => String(i)),
    });
    model.expand();
    const [list] = model.elements;
    render(<Document value={model} editable />);
    userEvent.click(screen.getByTestId('show-more-fields-button'));
    expect(screen.getByTitle('"25"')).to.exist;
    userEvent.click(screen.getByTestId('hide-fields-button'));
    expect(screen.queryByTitle('"25"')).not.to.exist;
    act(() => list.remove());
    expect(screen.getByTestId('hadron-document-element-type')).to.exist;
    act(() => list.revert());
    expect(screen.queryByTestId('hadron-document-element-type')).not.to.exist;
    expect(screen.getByTitle('"0"')).to.exist;
  });

  function rowFor(field: string) {
    const row = document.querySelector<HTMLElement>(
      `[data-id="${doc.get(field)?.uuid}"]`
    );
    if (!row) throw new Error(`Missing row for ${field}`);
    return row;
  }

  it('should autofocus key editor when double-clicking key', function () {
    render(<EditableDoc doc={doc}></EditableDoc>);

    const el = rowFor('str');

    userEvent.dblClick(within(el).getByTestId('hadron-document-clickable-key'));

    const editor = within(rowFor('str')).getByTestId(
      'hadron-document-key-editor'
    );

    expect(editor).to.eq(document.activeElement);
  });

  it('should autofocus value editor when double-clicking value', function () {
    render(<EditableDoc doc={doc}></EditableDoc>);

    const el = rowFor('str');

    userEvent.dblClick(
      within(el).getByTestId('hadron-document-clickable-value')
    );

    const editor = within(rowFor('str')).getByTestId(
      'hadron-document-value-editor'
    );

    expect(editor).to.eq(document.activeElement);
  });

  it('should autofocus type editor when double-clicking a non-editable value', function () {
    render(<EditableDoc doc={doc}></EditableDoc>);

    const el = rowFor('null_value');

    userEvent.dblClick(
      within(el).getByTestId('hadron-document-clickable-value')
    );

    const editor = within(rowFor('null_value')).getByTestId(
      'hadron-document-type-editor'
    );

    expect(editor).to.eq(document.activeElement);
  });

  it('should render doc in expanded/collapsed mode when the entire doc is expanded/collapsed', async function () {
    const hadronDoc = new HadronDocument({
      names: {
        firstName: 'A',
        lastName: 'B',
      },
    });
    hadronDoc.expand();
    render(<Document value={hadronDoc}></Document>);

    expect(screen.getByText('names')).to.exist;
    expect(screen.getByText('firstName')).to.exist;
    expect(screen.getByText('lastName')).to.exist;

    hadronDoc.collapse();
    await waitFor(() => {
      expect(screen.queryByText('firstName')).to.not.exist;
      expect(screen.queryByText('lastName')).to.not.exist;
    });
  });

  it('should render "Show more" toggle when number of fields are more than allowed visible fields', async function () {
    const hadronDoc = new HadronDocument({
      prop1: 'value1',
      prop2: 'value2',
      prop3: 'value3',
      prop4: 'value4',
    });
    hadronDoc.setMaxVisibleElementsCount(2);
    render(<Document value={hadronDoc}></Document>);
    expect(screen.getByText('prop1')).to.exist;
    expect(screen.getByText('prop2')).to.exist;
    expect(screen.queryByText('prop3')).to.not.exist;
    expect(screen.queryByText('prop4')).to.not.exist;
    expect(screen.getByText('Show 2 more fields')).to.exist;

    hadronDoc.setMaxVisibleElementsCount(25);
    await waitFor(() => {
      expect(screen.getByText('prop3')).to.exist;
      expect(screen.getByText('prop4')).to.exist;
    });
  });

  it('should render "Show more" toggle on element when its nested fields are more than allowed visible fields', async function () {
    const hadronDoc = new HadronDocument({
      nested: {
        prop1: 'value1',
        prop2: 'value2',
        prop3: 'value3',
        prop4: 'value4',
      },
    });
    const [nestedElement] = [...hadronDoc.elements];
    hadronDoc.expand();
    render(<Document value={hadronDoc}></Document>);
    expect(screen.getByText('nested')).to.exist;
    expect(screen.getByText('prop1')).to.exist;
    expect(screen.getByText('prop2')).to.exist;
    expect(screen.getByText('prop3')).to.exist;
    expect(screen.getByText('prop4')).to.exist;

    nestedElement.setMaxVisibleElementsCount(2);
    await waitFor(() => {
      expect(screen.queryByText('prop3')).to.not.exist;
      expect(screen.queryByText('prop4')).to.not.exist;
    });
    expect(screen.getByText('Show 2 more fields in nested')).to.exist;
  });
});
