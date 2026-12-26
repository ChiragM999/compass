import React from 'react';
import HadronDocument from '@mongodb-js/hadron-document';
import { expect } from 'chai';
import sinon from 'sinon';
import { ObjectId } from 'bson';
import { useTabState } from '@mongodb-js/compass-workspaces/provider';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  userEvent,
  waitFor,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  cell,
  editCell,
  grid,
  queryCell,
  renderTable,
  row,
  rows,
  scrollGrid,
  tableProps,
  useTableViewport,
} from '../../../test/document-table-helper';
import DocumentTableView from './document-table-view';
import { RetainedView, useViewRetention } from './retained-view';
import { useDocumentTable } from './use-document-table';
import CellRenderer from './cell-renderer';
import { useColumnPinning, usePinnedColumns } from './use-column-pinning';

function documents(count: number, columns = 1) {
  return Array.from({ length: count }, (_, i) => {
    const data: Record<string, string> = Object.create(null);
    data._id = 'doc-' + i;
    for (let j = 0; j < columns; j++) data['f' + j] = `row-${i}-field-${j}`;
    return new HadronDocument(data);
  });
}

function header(key: string) {
  const found = Array.from(
    grid().querySelectorAll<HTMLElement>('[role="columnheader"]')
  ).find((node) => node.dataset.field === key);
  if (!found) throw new Error('Missing header for ' + key);
  return found;
}

function utility(index: number, which: 'number' | 'actions') {
  const cells = row(index).querySelectorAll<HTMLElement>('[role="gridcell"]');
  return cells[which === 'number' ? 0 : cells.length - 1];
}

function expectField(index: number, column: number) {
  const el = cell(index, 'f' + column);
  expect(el.textContent).to.include(`row-${index}-field-${column}`);
  expect(el.getAttribute('aria-colindex')).to.equal(String(column + 3));
  return el;
}

describe('<DocumentTableView />', function () {
  useTableViewport(1080, 306);

  it('offers query operators on a date cell without collection links', function () {
    const day = new Date('2025-12-01T00:00:00Z');
    const { props } = tableProps([
      new HadronDocument({ _id: 'order', created: day }),
    ]);
    const update = sinon.spy();
    render(<DocumentTableView {...props} onUpdateQuery={update} />);
    fireEvent.contextMenu(cell(0, 'created'));
    expect(screen.getByText('Add to query')).to.exist;
    expect(screen.getByText('Greater than')).to.exist;
    fireEvent.click(screen.getByText('Less than'));
    expect(update.lastCall.args).to.deep.equal(['created', day, '$lt']);
  });

  it('shows an ObjectId creation time only after hovering a fast table cell', function () {
    const id = new ObjectId('692cda800000000000000000');
    const { props } = tableProps([new HadronDocument({ _id: id })]);
    render(<DocumentTableView {...props} />);
    const value = within(cell(0, '_id')).getByTitle(id.toHexString());
    fireEvent.mouseEnter(value);
    expect(value.title).to.include('Created ');
  });

  it('shows a possible date when hovering a plain number cell', function () {
    renderTable([new HadronDocument({ _id: 1, time: 1764547200000 })]);
    const value = cell(0, 'time').querySelector<HTMLElement>('.element-value');
    if (!value) throw new Error('Number did not render');
    expect(value.title).to.include('1764547200000');
    expect(value.title).not.to.include('If this is a time');
    fireEvent.pointerOver(value);
    expect(value.title).to.include('If this is a time: December 1, 2025');
  });

  it('reveals a search hit in an off-screen row and temporarily shows its hidden column', async function () {
    const docs = documents(70, 5);
    const { props } = tableProps(docs);
    const layout = { pinnedColumns: ['f0'], onlyChosen: true };
    const { rerender } = render(<DocumentTableView {...props} {...layout} />);
    expect(queryCell(0, 'f4')).to.equal(undefined);
    rerender(
      <DocumentTableView
        {...props}
        {...layout}
        found={{ docIndex: 47, uuid: docs[47].uuid, path: ['f4'], sequence: 1 }}
      />
    );
    await waitFor(() =>
      expect(cell(47, 'f4')).to.have.attribute('data-loaded-search-match')
    );
    rerender(<DocumentTableView {...props} {...layout} />);
    expect(queryCell(47, 'f4')).to.equal(undefined);
  });

  it('shows the full table when editing a document in Only chosen mode', function () {
    renderTable(
      [new HadronDocument({ _id: 1, chosen: 'before', hidden: 'other' })],
      [],
      { pinnedColumns: ['chosen'], onlyChosen: true }
    );
    expect(queryCell(0, 'hidden')).to.equal(undefined);
    editCell(0, 'chosen');
    expect(cell(0, 'hidden').textContent).to.include('other');
  });

  it('keeps time-series rows readable without edit or delete actions', function () {
    const doc = new HadronDocument({ _id: 'measurement', reading: 'ready' });
    const { props, actions } = tableProps([doc]);
    render(<DocumentTableView {...props} isTimeSeries />);
    expect(cell(0, 'reading')).to.contain.text('ready');
    editCell(0, 'reading');
    expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
    expect(screen.queryByRole('button', { name: /edit document/i })).not.to
      .exist;
    expect(screen.queryByRole('button', { name: /delete document/i })).not.to
      .exist;
    expect(actions.updateDocument).not.to.have.been.called;
    expect(actions.removeDocument).not.to.have.been.called;
  });

  describe('#render', function () {
    context('when the documents have objects for ids', function () {
      it('renders the document table view with persisted widths', function () {
        renderTable(
          [
            new HadronDocument({
              _id: '6909a21e9e548506e786c1e5',
              name: 'test-1',
            }),
          ],
          [],
          { isEditable: false, columnWidths: { name: 1337 } }
        );
        expect(screen.getByRole('grid')).to.equal(grid());
        expect(cell(0, 'name').textContent).to.include('test-1');
        expect(header('name').style.width).to.equal('1337px');
        expect(header('_id').style.width).to.equal('200px');
        expect(within(header('name')).getByRole('separator')).to.exist;
        expect(within(row(0)).queryByTitle('Edit Document')).not.to.exist;
      });

      it('renders the breadcrumb component', function () {
        renderTable(documents(1));
        expect(screen.getByText('collection')).to.exist;
      });
    });
  });

  for (const index of [0, 1]) {
    it(
      'distinguishes Add Child from literal $new keys with the empty row at ' +
        index,
      function () {
        const empty = new HadronDocument({ _id: 'empty', o: {} });
        const real = new HadronDocument({
          _id: 2,
          o: { $new: 'real', $new$: 'other' },
        });
        const docs = index ? [real, empty] : [empty, real];
        const { props, actions } = tableProps(docs);
        const view = render(<DocumentTableView {...props} />);
        editCell(index, 'o');
        userEvent.click(
          within(row(index)).getByRole('button', { name: 'Add field' })
        );
        userEvent.click(screen.getByTestId('add-child-to-object'));
        const editParams = { colId: '', rowIndex: index };
        expect(actions.drillDown).to.have.been.calledOnceWithExactly(
          empty,
          empty.get('o'),
          editParams
        );
        view.rerender(
          <DocumentTableView
            {...props}
            table={{ doc: empty, path: ['o'], types: ['Object'], editParams }}
          />
        );
        const input = within(row(index)).getByRole('textbox', {
          name: 'Field Name',
        });
        expect(empty.generateObject()).to.deep.equal({ _id: 'empty', o: {} });
        userEvent.type(input, 'extra');
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(empty.generateObject()).to.deep.equal({
          _id: 'empty',
          o: { extra: '' },
        });
        expect(cell(1 - index, '$new').textContent).to.include('real');
        expect(cell(1 - index, '$new$').textContent).to.include('other');
        const { updateDoc } =
          empty.generateUpdateUnlessChangedInBackgroundQuery();
        expect(JSON.stringify(updateDoc)).not.to.include('$new');
        expect(JSON.stringify(updateDoc)).to.include('extra');
        userEvent.click(screen.getByTestId('cancel-button'));
        expect(empty.generateObject()).to.deep.equal({ _id: 'empty', o: {} });
      }
    );
  }

  for (const { name, value, draft, expected } of [
    { name: 'string', value: 'before', draft: 'typed', expected: 'typed' },
    {
      name: 'date',
      value: new Date(0),
      draft: '2020-01-02T00:00:00.000Z',
      expected: '2020-01-02T00:00:00.000Z',
    },
  ]) {
    it(`keeps a ${name} cell draft when the table unmounts`, function () {
      const doc = new HadronDocument({ _id: 1, field: value });
      const { props } = tableProps([doc]);
      const { result, unmount } = renderHook(() => useDocumentTable(props));
      const field = result.current.snapshot.fields.find(
        (column) => column.key === 'field'
      );
      if (!field) throw new Error('Missing column for field');
      const address = { uuid: doc.uuid, columnId: field.id };
      act(() => result.current.commands.begin(address));
      act(() => result.current.commands.change(address, draft, false));
      unmount();

      const current: unknown = doc.get('field')?.currentValue;
      expect(
        current instanceof Date ? current.toISOString() : current
      ).to.equal(expected);
      const remounted = renderHook(() => useDocumentTable(props));
      expect(
        remounted.result.current.snapshot.entries.some(
          (entry) => entry.kind === 'footer'
        )
      ).to.equal(true);
    });
  }

  describe('virtual scrolling', function () {
    it('uses row overscan across scripted scrollend events and settles after scrolling stops', function () {
      renderTable(documents(100));
      const isMounted = (index: number) =>
        rows().some((el) => el.dataset.documentIndex === String(index));
      const clock = sinon.useFakeTimers();
      try {
        const frame = (top: number) => {
          scrollGrid(0, top);
          fireEvent(grid(), new Event('scrollend'));
          act(() => {
            clock.tick(30);
          });
        };
        for (let top = 10; top < 80; top += 10) {
          frame(top);
          expect(isMounted(20)).to.equal(false);
          for (
            let index = Math.floor(top / 28);
            index <= Math.floor((top + 279) / 28);
            index++
          ) {
            expectField(index, 0);
          }
        }
        frame(80);
        expectField(22, 0);
        frame(90);
        expect(isMounted(23)).to.equal(false);
        act(() => {
          clock.tick(150);
        });
        expectField(23, 0);
      } finally {
        clock.restore();
      }
    });

    it('covers the visible nested rows during fast flings in both directions', function () {
      const docs = Array.from(
        { length: 100 },
        (_, i) =>
          new HadronDocument({
            _id: i,
            outer: { inner: { name: 'nested-' + i } },
          })
      );
      renderTable(docs, ['outer', 'inner'], {
        pinnedColumns: ['name'],
        compactDocuments: true,
      });
      const viewport = grid();
      viewport.scrollBy = (x?: number | ScrollToOptions, y?: number) => {
        if (typeof x === 'number' && typeof y === 'number') {
          viewport.scrollTop += y;
        }
      };
      const pinnedHeader = header('name');
      expect(pinnedHeader.style.position).to.equal('sticky');
      for (const [deltaY, top] of [
        [26 * 75, 75],
        [-26 * 75, 0],
      ]) {
        expect(fireEvent.wheel(viewport, { deltaY })).to.equal(false);
        expect(header('name')).to.equal(pinnedHeader);
        for (let i = top; i <= top + 10; i++) {
          const pinned = cell(i, 'name');
          expect(pinned.style.position).to.equal('absolute');
          expect(pinned.style.left).to.equal(pinnedHeader.style.left);
          expect(pinned.textContent).to.include('nested-' + i);
        }
      }
    });

    it('bounds the mounted rows and renders the correct page lines after a large jump', function () {
      renderTable(documents(650), [], { start: 101, isEditable: false });
      expect(grid().getAttribute('aria-rowcount')).to.equal('651');
      expect(
        rows().map((el) => Number(el.dataset.documentIndex))
      ).to.deep.equal(Array.from({ length: 20 }, (_, i) => i));
      expectField(0, 0);
      expect(utility(0, 'number').textContent).to.equal('101');
      scrollGrid(0, 15800);
      const first = Math.floor(15800 / 28);
      // One partially visible row at each end. The roving tab stop can stay mounted.
      const mounted = rows()
        .map((el) => Number(el.dataset.documentIndex))
        .filter((i) => i !== 0);
      expect(mounted).to.deep.equal(
        Array.from({ length: 31 }, (_, i) => first - 10 + i)
      );
      for (let i = first; i <= first + 10; i++) {
        expectField(i, 0);
        expect(row(i).getAttribute('aria-rowindex')).to.equal(String(i + 2));
        expect(utility(i, 'number').textContent).to.equal(String(101 + i));
      }
    });

    it('mounts entering columns and drops departing columns on both axes', function () {
      renderTable(documents(80, 32), [], { isEditable: false });
      expect(grid().getAttribute('aria-colcount')).to.equal('35');
      expectField(0, 0);
      expect(queryCell(0, 'f15')).not.to.exist;
      const viewport = grid();
      viewport.scrollBy = (x?: number | ScrollToOptions, y?: number) => {
        if (typeof x === 'number' && typeof y === 'number') {
          viewport.scrollLeft += x;
          viewport.scrollTop += y;
        }
      };
      expect(
        fireEvent.wheel(viewport, { deltaX: 3000, ctrlKey: true })
      ).to.equal(true);
      expect(fireEvent.wheel(viewport, { deltaX: 5 })).to.equal(true);
      expect(viewport.scrollLeft).to.equal(0);
      expect(
        fireEvent.wheel(viewport, { deltaX: 3000, deltaY: 28 * 35 })
      ).to.equal(false);
      expect(queryCell(35, 'f0')).not.to.exist;
      expect(queryCell(35, 'f12')).not.to.exist;
      expectField(35, 13);
      for (let i = 35; i < 45; i++)
        for (let j = 15; j <= 18; j++) expectField(i, j);
      expect(header('f15').textContent).to.include('f15');
      expectField(35, 24);
      expect(queryCell(35, 'f25')).not.to.exist;
      scrollGrid(2800, 28 * 35);
      const ahead = expectField(35, 8);
      expect(queryCell(35, 'f20')).not.to.exist;
      // Programmatic scrolling can emit scrollend after each animation frame.
      const clock = sinon.useFakeTimers();
      try {
        fireEvent(grid(), new Event('scrollend'));
        act(() => {
          clock.tick(50);
        });
        expect(queryCell(35, 'f8')).to.equal(ahead);
        scrollGrid(2600, 28 * 35);
        act(() => {
          clock.tick(200);
        });
        expect(queryCell(35, 'f8')).to.equal(ahead);
        expectField(35, 13);
        fireEvent(grid(), new Event('scrollend'));
        act(() => {
          clock.tick(200);
        });
        expect(queryCell(35, 'f8')).not.to.exist;
        expectField(35, 16);
      } finally {
        clock.restore();
      }
      scrollGrid(0, 28 * 35);
      expectField(35, 0);
      expect(queryCell(35, 'f15')).not.to.exist;
    });

    it('places a 38 px footer below its row without shifting the next document index', function () {
      const docs = documents(45);
      const { actions } = renderTable(docs, [], { start: 51 });
      editCell(0, 'f0');
      const footer = screen
        .getByTestId('document-footer')
        .closest<HTMLElement>('[role="row"]');
      expect(footer?.style.height).to.equal('38px');
      expect(footer?.style.top).to.equal('54px');
      expect(footer?.getAttribute('aria-rowindex')).to.equal('3');
      expect(
        footer?.querySelector('[role="gridcell"]')?.getAttribute('aria-colspan')
      ).to.equal('4');
      expect(row(1).style.top).to.equal('92px');
      expect(utility(1, 'number').textContent).to.equal('52');
      expectField(1, 0);
      editCell(1, 'f0');
      userEvent.click(
        within(row(1)).getByRole('button', { name: 'Add field' })
      );
      userEvent.click(screen.getByTestId('add-field-after'));
      expect(actions.addColumn).to.have.been.calledOnceWithExactly(
        '$new',
        'f0',
        1,
        [],
        false,
        false,
        docs[1].uuid
      );
      const name = within(row(1)).getByRole('textbox', { name: 'Field Name' });
      expect(document.activeElement).to.equal(name);
      userEvent.type(name, 'extra');
      scrollGrid(0, 28 * 25 + 76);
      expectField(25, 0);
      expect(within(row(1)).getByDisplayValue('extra')).to.equal(name);
      scrollGrid(0, 0);
      fireEvent.keyDown(name, { key: 'Enter' });
      expect(docs[0].get('extra')).not.to.exist;
      expect(docs[1].get('extra')).to.exist;
      expect(utility(2, 'number').textContent).to.equal('53');
    });

    it('keeps row numbers, default _id, user pins and actions sticky at both offsets', function () {
      const { props } = tableProps(documents(2, 24));
      const persist = sinon.spy();
      function Table() {
        const [pins, setPins] = React.useState<(string | number)[]>();
        return (
          <DocumentTableView
            {...props}
            pinnedColumns={pins}
            onPinnedColumnsChange={(next) => {
              persist(next);
              setPins(next);
            }}
          />
        );
      }
      render(<Table />);
      function toggle(key: string, name: string) {
        userEvent.click(within(header(key)).getByRole('button', { name }));
      }
      expect(header('_id').style.position).to.equal('sticky');
      expect(header('f1').style.position).not.to.equal('sticky');
      toggle('f1', 'Pin column');
      expect(persist).to.have.been.calledOnceWithExactly(['_id', 'f1']);
      for (const left of [0, 1500]) {
        scrollGrid(left, 0);
        const number = utility(0, 'number');
        expect(number.textContent).to.equal('1');
        expect(number.style.position).to.equal('absolute');
        expect(number.style.left).to.equal('0px');
        for (const el of [header('_id'), cell(0, '_id')]) {
          expect(el.style.position).to.equal(
            el.getAttribute('role') === 'columnheader' ? 'sticky' : 'absolute'
          );
          expect(el.style.left).to.equal('30px');
        }
        expect(cell(0, '_id').textContent).to.include('doc-0');
        for (const el of [header('f1'), cell(0, 'f1')]) {
          expect(el.style.position).to.equal(
            el.getAttribute('role') === 'columnheader' ? 'sticky' : 'absolute'
          );
          expect(el.style.left).to.equal('230px');
          expect(el.getAttribute('aria-colindex')).to.equal('3');
        }
        expect(cell(0, 'f1').textContent).to.include('row-0-field-1');
        expect(utility(0, 'actions').style.position).to.equal('absolute');
        expect(utility(0, 'actions').style.right).to.equal('0px');
      }
      toggle('f1', 'Unpin column');
      expect(persist.secondCall.args).to.deep.equal([['_id']]);
      expect(queryCell(0, 'f1')).not.to.exist;
      scrollGrid(0, 0);
      expect(expectField(0, 1).style.position).not.to.equal('sticky');
    });

    it('aligns both pinned edges with center cells across scroll, editing and a nested path', function () {
      const docs = Array.from(
        { length: 50 },
        (_, i) => new HadronDocument({ _id: i, child: { x: i }, f: i })
      );
      const { props } = tableProps(docs);
      const { rerender } = render(<DocumentTableView {...props} />);
      const check = (
        index: number,
        key: string,
        top: number,
        height: number
      ) => {
        const center = cell(index, key);
        const pane = center.closest('.table-view-pane');
        expect(pane).to.exist;
        expect(center.style.position).to.equal('fixed');
        expect(center.style.top).to.equal('var(--row-top)');
        expect(center.style.height).to.equal('var(--row-height)');
        const line = row(index);
        expect(line.style.top).to.equal(top + 'px');
        expect(line.style.height).to.equal(height + 'px');
        expect(line.style.getPropertyValue('--row-top')).to.equal(
          line.style.top
        );
        expect(line.style.getPropertyValue('--row-height')).to.equal(
          line.style.height
        );
        for (const edge of [
          utility(index, 'number'),
          utility(index, 'actions'),
        ]) {
          expect(edge.closest('.table-view-pane')).to.equal(pane);
          expect(edge.closest('[role="row"]')).to.equal(line);
        }
      };
      scrollGrid(0, 28 * 20);
      check(21, 'f', 614, 28);
      editCell(20, 'f');
      check(21, 'f', 652, 28);
      const input = within(row(20)).getByRole('textbox', { name: 'Value' });
      scrollGrid(0, 28 * 38);
      expect(within(row(20)).getByRole('textbox', { name: 'Value' })).to.equal(
        input
      );
      rerender(
        <DocumentTableView
          {...props}
          compactDocuments
          table={{ ...props.table, path: ['child'], types: ['Object'] }}
        />
      );
      check(40, 'x', 1104, 26);
    });

    it('keeps the same focused editor when scrolling ten rows up', function () {
      renderTable(documents(80));
      scrollGrid(0, 28 * 20);
      editCell(20, 'f0');
      const editor = within(row(20)).getByRole('textbox', { name: 'Value' });
      expect(document.activeElement).to.equal(editor);
      scrollGrid(0, 28 * 10);
      expect(within(row(20)).getByRole('textbox', { name: 'Value' })).to.equal(
        editor
      );
      expect(document.activeElement).to.equal(editor);
    });

    it('keeps keyboard focus on the original document across a 300-row jump', function () {
      renderTable(documents(400));
      const target = expectField(2, 0);
      act(() => target.focus());
      for (const offset of [300, 0]) {
        scrollGrid(0, offset * 28);
        expectField(offset, 0);
        expect(document.activeElement).to.equal(target);
        expect(expectField(2, 0)).to.equal(target);
      }
    });

    function retainedTable(docs: HadronDocument[]) {
      const { props } = tableProps(docs);
      function Switch({
        page,
        visible,
      }: {
        page: HadronDocument[];
        visible: boolean;
      }) {
        const { retain, invalidate } = useViewRetention(page, true);
        return (
          <RetainedView visible={visible} retain={retain}>
            <DocumentTableView
              {...props}
              docs={page}
              onDraftStart={invalidate}
            />
          </RetainedView>
        );
      }
      const { rerender } = render(<Switch page={docs} visible />);
      return (visible: boolean, page = docs) =>
        rerender(<Switch page={page} visible={visible} />);
    }

    it('unmounts a hidden Table when a new page arrives', function () {
      const show = retainedTable(documents(40));
      const old = grid();
      show(false);
      expect(old.isConnected).to.equal(true);
      const next = [new HadronDocument({ _id: 'new', f0: 'replacement' })];
      show(false, next);
      expect(old.isConnected).to.equal(false);
      show(true, next);
      expect(cell(0, 'f0').textContent).to.include('replacement');
    });

    it('does not retain a Table draft when the first document changes', function () {
      const docs = documents(40);
      const show = retainedTable(docs);
      editCell(5, 'f0');
      const old = grid();
      const next = [
        new HadronDocument({ _id: 'new', f0: 'replacement' }),
        ...docs.slice(1),
      ];
      show(true, next);
      expect(grid()).to.equal(old);
      expect(within(row(5)).getByRole('textbox', { name: 'Value' })).to.exist;
      show(false, next);
      expect(old.isConnected).to.equal(false);
    });

    it('restores retained grid focus only when the keyboard was in the grid', function () {
      const show = retainedTable(documents(40));
      const target = cell(2, 'f0');
      act(() => target.focus());
      show(false);
      // JSDOM does not blur when Suspense hides the subtree.
      act(() => target.blur());
      show(true);
      expect(document.activeElement).to.equal(target);
      act(() => target.blur());
      show(false);
      show(true);
      expect(document.activeElement).to.equal(document.body);
    });

    it('disconnects a retained view while hidden and invalidates it when a draft starts', function () {
      const { props } = tableProps(documents(40));
      const renders = sinon.spy();
      function Table() {
        renders();
        return <DocumentTableView {...props} />;
      }
      function Switch({ visible }: { visible: boolean }) {
        const { retain } = useViewRetention(props.docs, true);
        return (
          <RetainedView visible={visible} retain={retain}>
            <Table />
          </RetainedView>
        );
      }
      const { rerender } = render(<Switch visible={false} />);
      expect(renders).not.to.have.been.called;
      rerender(<Switch visible />);
      const node = grid();
      const first = cell(0, 'f0');
      const disconnect = sinon.spy(ResizeObserver.prototype, 'disconnect');
      try {
        renders.resetHistory();
        rerender(<Switch visible={false} />);
        expect(screen.queryByRole('grid')).not.to.exist;
        expect(node.isConnected).to.equal(true);
        expect(disconnect).to.have.been.called;
        expect(fireEvent.wheel(node, { deltaX: 500 })).to.equal(true);
        rerender(<Switch visible={false} />);
        expect(renders).not.to.have.been.called;
        rerender(<Switch visible />);
        expect(grid()).to.equal(node);
        expect(cell(0, 'f0')).to.equal(first);
        rerender(<Switch visible={false} />);
        act(() => props.docs[0].startEditing());
        expect(node.isConnected).to.equal(false);
      } finally {
        disconnect.restore();
      }
    });

    it('keeps a pending edit while an appended batch adds new fields and mixed types', function () {
      const docs = documents(2);
      const { props } = tableProps(docs);
      props.table.editParams = { colId: 'f0', rowIndex: 1 };
      const { result, rerender } = renderHook(
        (page: HadronDocument[]) => useDocumentTable({ ...props, docs: page }),
        { initialProps: docs }
      );
      const request = result.current.snapshot.request;
      expect(request?.edit).to.equal(true);
      expect(request?.target.uuid).to.equal(docs[1].uuid);
      rerender([
        ...docs,
        new HadronDocument({ _id: 'third', f0: 42, another: true }),
      ]);
      const { snapshot } = result.current;
      expect(snapshot.request).to.equal(request);
      expect(snapshot.fields.find((f) => f.key === 'f0')?.type).to.equal(
        'Mixed'
      );
      expect(snapshot.fields.find((f) => f.key === 'another')).to.exist;
    });

    it('moves Tab and Shift+Tab across unmounted cells without wrapping to another document', function () {
      renderTable(documents(3, 24), [], { isEditable: false });
      const first = utility(1, 'number');
      act(() => first.focus());
      expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).to.equal(
        true
      );
      expect(document.activeElement).to.equal(first);
      const from = expectField(1, 2);
      act(() => from.focus());
      scrollGrid(3000, 0);
      expect(queryCell(1, 'f3')).not.to.exist;
      expect(fireEvent.keyDown(from, { key: 'Tab' })).to.equal(false);
      fireEvent.scroll(grid());
      expect(document.activeElement).to.equal(expectField(1, 3));
      expect(grid().scrollLeft).to.be.lessThan(3000);
      scrollGrid(3000, 0);
      expect(queryCell(1, 'f2')).not.to.exist;
      expect(
        fireEvent.keyDown(cell(1, 'f3'), { key: 'Tab', shiftKey: true })
      ).to.equal(false);
      fireEvent.scroll(grid());
      expect(document.activeElement).to.equal(expectField(1, 2));
      expect(grid().scrollLeft).to.be.lessThan(3000);
      const last = utility(1, 'actions');
      act(() => last.focus());
      expect(fireEvent.keyDown(last, { key: 'Tab' })).to.equal(true);
      expect(document.activeElement).to.equal(last);
    });
  });

  it('keeps rendering the table while workspace tab state is removed', function () {
    type TabStateTestApi = {
      cleanupTabState(tabId: string): void;
      WorkspaceTabStateProvider: React.ComponentType<{
        id: string;
        children: React.ReactElement;
      }>;
    };
    function isTabStateTestApi(value: unknown): value is TabStateTestApi {
      return (
        typeof value === 'object' &&
        value !== null &&
        'cleanupTabState' in value &&
        typeof value.cleanupTabState === 'function' &&
        'WorkspaceTabStateProvider' in value &&
        typeof value.WorkspaceTabStateProvider === 'function'
      );
    }
    // Load the runtime store used by the hook without compiling sibling source
    // into the CRUD package's TypeScript project.
    const provider: unknown = require('../../../../compass-workspaces/src/components/workspace-tab-state-provider');
    if (!isTabStateTestApi(provider)) {
      throw new Error('Workspace tab state test helpers are unavailable');
    }
    const { cleanupTabState, WorkspaceTabStateProvider } = provider;
    const tabId = 'table-closing-tab';
    const { props } = tableProps(documents(2));

    function ClosingTabTable() {
      const [columnWidths] = useTabState<Record<string, number>>(
        'columnWidths',
        {}
      );
      const pins = usePinnedColumns(props.table.path);
      return (
        <DocumentTableView {...props} {...pins} columnWidths={columnWidths} />
      );
    }

    render(
      <WorkspaceTabStateProvider id={tabId}>
        <ClosingTabTable />
      </WorkspaceTabStateProvider>
    );
    expect(header('_id').style.position).to.equal('sticky');
    expect(header('f0').style.width).to.equal('200px');
    expectField(0, 0);

    act(() => cleanupTabState(tabId));

    expect(header('_id').style.position).to.equal('sticky');
    expect(header('f0').style.width).to.equal('200px');
    expectField(0, 0);
  });

  describe('focus and updates', function () {
    it('keeps the replacement focused after saving a scrolled document', function () {
      const docs = documents(100);
      const { props, actions } = tableProps(docs);
      const { rerender } = render(<DocumentTableView {...props} />);
      const top = 75 * 28;
      scrollGrid(0, top);
      editCell(80, 'f0');
      const input = within(row(80)).getByRole('textbox', { name: 'Value' });
      fireEvent.change(input, { target: { value: 'updated' } });
      const save = within(screen.getByTestId('document-footer')).getByRole(
        'button',
        { name: 'Update' }
      );
      userEvent.click(save);
      expect(document.activeElement).to.equal(save);
      expect(actions.updateDocument).to.have.been.calledOnceWithExactly(
        docs[80]
      );
      const saved = { _id: 'doc-80', f0: 'updated' };
      act(() => docs[80].onUpdateSuccess(saved));
      expect(grid().scrollTop).to.equal(top);
      expect(row(80).contains(document.activeElement)).to.equal(true);
      // The store publishes another Document instance after the success event.
      const refreshed = docs.slice();
      refreshed[80] = new HadronDocument(saved);
      rerender(<DocumentTableView {...props} docs={refreshed} />);
      expect(grid().scrollTop).to.equal(top);
      expect(cell(80, 'f0').textContent).to.include('updated');
      expect(row(80).contains(document.activeElement)).to.equal(true);
    });

    it('keeps focus on the following document after deleting a scrolled row', function () {
      const docs = documents(100);
      const { actions } = renderTable(docs);
      const top = 75 * 28;
      scrollGrid(0, top);
      act(() => cell(80, 'f0').focus());
      userEvent.click(within(row(80)).getByTitle('Delete Document'));
      const confirm = within(screen.getByTestId('document-footer')).getByRole(
        'button',
        { name: 'Delete' }
      );
      userEvent.click(confirm);
      expect(document.activeElement).to.equal(confirm);
      expect(actions.removeDocument).to.have.been.calledOnceWithExactly(
        docs[80]
      );
      act(() => docs[80].onRemoveSuccess());
      expect(grid().scrollTop).to.equal(top);
      expect(cell(80, 'f0').textContent).to.include('row-81-field-0');
      expect(utility(80, 'number').textContent).to.equal('81');
      expect(row(80).contains(document.activeElement)).to.equal(true);
    });

    it('stores ordered pins independently for each document path', function () {
      const initialProps: (string | number)[] = ['address'];
      const { result, rerender } = renderHook(
        (path: (string | number)[]) => {
          const { pinnedColumns, onPinnedColumnsChange } =
            usePinnedColumns(path);
          return useColumnPinning({
            path,
            pinned: pinnedColumns,
            onChange: onPinnedColumnsChange,
          });
        },
        { initialProps }
      );
      expect(result.current.left).to.deep.equal([]);
      act(() => result.current.pin('city'));
      expect(result.current.left).to.deep.equal(['city']);
      rerender([]);
      expect(result.current.left).to.deep.equal(['_id']);
      act(() => result.current.pin('name'));
      rerender(['address']);
      expect(result.current.left).to.deep.equal(['city']);
      rerender(['address', 0]);
      expect(result.current.left).to.deep.equal([]);
      act(() => result.current.pin('name'));
      rerender(['address', '0']);
      expect(result.current.left).to.deep.equal([]);
      rerender([]);
      expect(result.current.left).to.deep.equal(['_id', 'name']);
    });

    it('renders only the edited cell on input and at most two cells on a horizontal move', function () {
      const docs = documents(8, 3);
      renderTable(docs);
      editCell(1, 'f0');
      const input = within(row(1)).getByRole<HTMLInputElement>('textbox', {
        name: 'Value',
      });
      const renders = sinon.spy(CellRenderer.prototype, 'render');
      try {
        fireEvent.change(input, { target: { value: 'typed' } });
        expect(input.value).to.equal('typed');
        expect(docs[1].get('f0')?.currentValue).to.equal('typed');
        expect(renders).to.have.been.calledOnce;
        const edited: unknown = renders.firstCall.thisValue;
        if (!(edited instanceof CellRenderer))
          throw new Error('Missing cell renderer');
        expect(edited.props.entry.doc).to.equal(docs[1]);
        expect(edited.props.field.key).to.equal('f0');
        fireEvent.keyDown(input, { key: 'Enter' });
        const from = cell(1, 'f0');
        act(() => from.focus());
        renders.resetHistory();
        fireEvent.keyDown(from, { key: 'ArrowRight' });
        expect(document.activeElement).to.equal(expectField(1, 1));
        expect(renders.callCount).to.be.at.most(2);
      } finally {
        renders.restore();
      }
    });

    it('moves between headers without scrolling the current documents away', function () {
      renderTable(documents(100, 8), [], { isEditable: false });
      const top = 1500;
      scrollGrid(0, top);
      act(() => header('f0').focus());
      fireEvent.keyDown(header('f0'), { key: 'ArrowRight' });
      expect(document.activeElement).to.equal(header('f1'));
      expect(grid().scrollTop).to.equal(top);
      expectField(54, 1);
      fireEvent.keyDown(header('f1'), { key: 'Tab' });
      expect(document.activeElement).to.equal(header('f2'));
      expect(grid().scrollTop).to.equal(top);
      expectField(54, 2);
    });

    it('finishes the last editable field on Tab and leaves default navigation to the browser', function () {
      const docs = documents(3, 2);
      renderTable(docs);
      editCell(1, 'f1');
      const input = within(row(1)).getByRole('textbox', { name: 'Value' });
      fireEvent.change(input, { target: { value: 'last field' } });
      expect(fireEvent.keyDown(input, { key: 'Tab' })).to.equal(true);
      expect(screen.queryByRole('textbox', { name: 'Value' })).not.to.exist;
      expect(cell(1, 'f1').textContent).to.include('last field');
      expect(docs[1].get('f1')?.currentValue).to.equal('last field');
      expectField(2, 0);
    });
  });
});
