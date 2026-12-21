import React from 'react';
import { flushSync } from 'react-dom';
import sinon from 'sinon';
import { expect } from 'chai';
import type HadronDocument from '@mongodb-js/hadron-document';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@mongodb-js/testing-library-compass';
import configureActions from '../src/actions';
import configureStore from '../src/stores/grid-store';
import DocumentTableView, {
  type DocumentTableViewProps,
} from '../src/components/table-view/document-table-view';
import {
  TEST_IDS,
  type CellProps,
  type DocumentTableCommands,
} from '../src/components/table-view/table-contract';

export function getCommands() {
  function command<K extends keyof DocumentTableCommands>() {
    return sinon.stub<
      Parameters<DocumentTableCommands[K]>,
      ReturnType<DocumentTableCommands[K]>
    >();
  }
  return {
    value: command<'value'>(),
    canEdit: command<'canEdit'>().returns(true),
    begin: command<'begin'>(),
    finish: command<'finish'>(),
    ack: command<'ack'>(),
    openFooter: command<'openFooter'>(),
    closeFooter: command<'closeFooter'>(),
    undo: command<'undo'>(),
    expand: command<'expand'>(),
    copy: command<'copy'>(),
    clone: command<'clone'>(),
    rowActions: command<'rowActions'>().returns('all'),
    update: command<'update'>(),
    delete: command<'delete'>(),
    add: command<'add'>(),
    remove: command<'remove'>(),
    rename: command<'rename'>(),
    change: command<'change'>(),
    editor: command<'editor'>(),
  } satisfies DocumentTableCommands;
}

export function expectOnlyCommand(
  commands: ReturnType<typeof getCommands>,
  expected?: keyof DocumentTableCommands
) {
  const reads = ['value', 'canEdit', 'rowActions', 'editor'];
  for (const [name, spy] of Object.entries(commands)) {
    if (!reads.includes(name)) {
      expect(spy.callCount, name).to.equal(name === expected ? 1 : 0);
    }
  }
}

export function getEntry(doc: HadronDocument): CellProps['entry'] {
  return { kind: 'document', doc, line: 1, revision: 0 };
}

export function getCellProps(doc: HadronDocument) {
  const key = 'field1';
  const commands = getCommands();
  const element = doc.get(key);
  commands.value.returns(element);
  const field: CellProps['field'] = {
    kind: 'field',
    id: JSON.stringify(['field', key]),
    path: [key],
    key,
    type: element?.currentType ?? 'String',
    parent: 'Object',
  };
  return {
    entry: getEntry(doc),
    field,
    element,
    commands,
    active: false,
    editing: false,
  } satisfies CellProps;
}

export function tableProps(docs: HadronDocument[], path: string[] = []) {
  const gridStore = configureStore({ actions: configureActions() });
  const actions = {
    addColumn: sinon.spy(gridStore.addColumn.bind(gridStore)),
    removeColumn: sinon.spy(gridStore.removeColumn.bind(gridStore)),
    renameColumn: sinon.spy(gridStore.renameColumn.bind(gridStore)),
    replaceDoc: sinon.spy(gridStore.replaceDoc.bind(gridStore)),
    cleanCols: sinon.spy(gridStore.cleanCols.bind(gridStore)),
    resetColumns: sinon.spy(gridStore.resetColumns.bind(gridStore)),
    elementAdded: sinon.spy(gridStore.elementAdded.bind(gridStore)),
    elementRemoved: sinon.spy(gridStore.elementRemoved.bind(gridStore)),
    elementMarkRemoved: sinon.spy(gridStore.elementMarkRemoved.bind(gridStore)),
    elementTypeChanged: sinon.spy(gridStore.elementTypeChanged.bind(gridStore)),
    removeDocument: sinon.stub().resolves(),
    replaceDocument: sinon.stub().resolves(),
    updateDocument: sinon.stub().resolves(),
    pathChanged: sinon.spy(),
    drillDown: sinon.spy(),
    copyToClipboard: sinon.spy(),
  };
  const props: DocumentTableViewProps = {
    ...actions,
    docs,
    table: {
      doc: path.length ? docs[0] : null,
      path,
      editParams: null,
      types: path.map(() => 'Object'),
    },
    store: { gridStore },
    ns: 'database.collection',
    start: 1,
    isEditable: true,
    columnWidths: {},
    onColumnWidthChange: sinon.spy(),
  };
  return { props, actions };
}

type TableActions = ReturnType<typeof tableProps>['actions'];

export function expectOnlyActions(
  actions: TableActions,
  ...allowed: (keyof TableActions)[]
) {
  const actual = Object.entries(actions)
    .filter(([name, action]) => name !== 'resetColumns' && action.called)
    .map(([name]) => name);
  expect(actual).to.have.members(allowed);
}

export function renderTable(
  docs: HadronDocument[],
  path: string[] = [],
  overrides: Partial<DocumentTableViewProps> = {}
) {
  const { props, actions } = tableProps(docs, path);
  const view = render(
    React.createElement(DocumentTableView, { ...props, ...overrides })
  );
  // Mount replays removals from existing drafts. Spies should only count user actions.
  for (const spy of Object.values(actions)) spy.resetHistory();
  return { ...view, actions };
}

export function grid() {
  return screen.getByTestId(TEST_IDS.grid);
}

export function rows() {
  return within(grid()).getAllByTestId(TEST_IDS.row);
}

export function row(index: number) {
  const match = rows().find((el) => el.dataset.documentIndex === String(index));
  if (!match) throw new Error(`Document ${index} is not mounted`);
  return match;
}

export function queryCell(index: number, field: string) {
  return Array.from(
    row(index).querySelectorAll<HTMLElement>('[data-field]')
  ).find((el) => el.dataset.field === field);
}

export function cell(index: number, field: string) {
  const match = queryCell(index, field);
  if (!match)
    throw new Error(`Field ${field} in document ${index} is not mounted`);
  return match;
}

export function editCell(index: number, field: string) {
  const target = cell(index, field);
  // Commit autoFocus and its nested focus updates while React's act scope is open.
  act(() => {
    flushSync(() =>
      fireEvent.doubleClick(target.querySelector('.element-value') ?? target)
    );
  });
}

export function scrollGrid(left: number, top: number) {
  fireEvent.scroll(grid(), { target: { scrollLeft: left, scrollTop: top } });
}

// JSDOM has no layout. Only the grid gets a viewport, even when a menu
// or another component is measuring itself during the same test.
export function useTableViewport(width = 1080, height = 306) {
  const restore: (() => void)[] = [];
  function override(
    target: object,
    key: string,
    descriptor: PropertyDescriptor
  ) {
    const previous = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, ...descriptor });
    restore.push(() => {
      if (previous) Object.defineProperty(target, key, previous);
      else Reflect.deleteProperty(target, key);
    });
  }
  beforeEach(function () {
    for (const [key, size] of Object.entries({
      clientWidth: width,
      offsetWidth: width,
      clientHeight: height,
      offsetHeight: height,
    })) {
      const original =
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, key) ??
        Object.getOwnPropertyDescriptor(Element.prototype, key);
      override(HTMLElement.prototype, key, {
        get(this: HTMLElement) {
          return this.dataset.testid === TEST_IDS.grid
            ? size
            : original?.get?.call(this);
        },
      });
    }
    class GridResizeObserver implements ResizeObserver {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        if (target.getAttribute('data-testid') !== TEST_IDS.grid) return;
        const size = [{ inlineSize: width, blockSize: height }];
        this.callback(
          [
            {
              target,
              contentRect: new window.DOMRect(0, 0, width, height),
              borderBoxSize: size,
              contentBoxSize: size,
              devicePixelContentBoxSize: size,
            },
          ],
          this
        );
      }
      unobserve() {}
      disconnect() {}
    }
    for (const target of new Set([globalThis, window])) {
      override(target, 'ResizeObserver', { value: GridResizeObserver });
    }
  });
  afterEach(function () {
    try {
      cleanup();
    } finally {
      while (restore.length) restore.pop()?.();
    }
  });
}
