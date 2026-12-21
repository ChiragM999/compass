import { createElement } from 'react';
import { createPortal } from 'react-dom';
import { expect } from 'chai';
import sinon from 'sinon';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  render,
  fireEvent,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import type {
  Address,
  DocumentTableModel,
  DocumentTableSnapshot,
  Field,
  Viewport,
} from './table-contract';
import { nextCell, useTableKeyboard } from './use-table-keyboard';

function field(id: string, kind: Field['kind'] = 'field'): Field {
  return { id, kind, key: id, path: [id], type: '', parent: 'Object' };
}

function fixture() {
  const a = new HadronDocument({});
  const b = new HadronDocument({});
  const at = (columnId: string, doc = a) => ({ uuid: doc.uuid, columnId });
  const snapshot: DocumentTableSnapshot = {
    entries: [
      { kind: 'document', doc: a, line: 1, revision: 0 },
      { kind: 'footer', doc: a, mode: 'editing' },
      { kind: 'document', doc: b, line: 2, revision: 0 },
      { kind: 'footer', doc: b, mode: 'deleting' },
    ],
    fields: [
      field('number', 'number'),
      field('pinned'),
      field('locked'),
      field('center'),
      field('actions', 'actions'),
    ],
    active: null,
    request: null,
  };
  const commands = {
    canEdit: ({ columnId, uuid }: Address) =>
      uuid === a.uuid && ['pinned', 'center'].includes(columnId),
    begin: sinon.spy(),
    finish: sinon.spy(),
    ack: sinon.spy(),
    value: () => undefined,
    editor: () => undefined,
    rowActions: () => null,
    openFooter: sinon.spy(),
    closeFooter: sinon.spy(),
    undo: sinon.spy(),
    expand: sinon.spy(),
    copy: sinon.spy(),
    clone: sinon.spy(),
    update: sinon.spy(),
    delete: sinon.spy(),
    add: sinon.spy(),
    remove: sinon.spy(),
    rename: sinon.spy(),
    change: sinon.spy(),
  };
  return { snapshot, commands, at, b };
}

describe('nextCell', function () {
  it('follows the full visual order and leaves Tab boundaries to the browser', function () {
    const model = fixture();
    const { at, b } = model;
    expect(nextCell(model, at('number'), { key: 'ArrowRight' })).to.deep.equal(
      at('pinned')
    );
    expect(nextCell(model, at('center'), { key: 'ArrowLeft' })).to.deep.equal(
      at('locked')
    );
    expect(nextCell(model, at('center'), { key: 'Tab' })).to.deep.equal(
      at('actions')
    );
    expect(nextCell(model, at('actions'), { key: 'Tab' })).to.equal(null);
    expect(
      nextCell(model, at('number', b), { key: 'Tab', shiftKey: true })
    ).to.equal(null);
  });

  it('skips locked cells in both directions during editing without wrapping', function () {
    const { snapshot, commands, at } = fixture();
    const tab = (active: Address, shiftKey = false) =>
      nextCell({ snapshot: { ...snapshot, active }, commands }, active, {
        key: 'Tab',
        shiftKey,
      });
    expect(tab(at('pinned'))).to.deep.equal(at('center'));
    expect(tab(at('center'), true)).to.deep.equal(at('pinned'));
    expect(tab(at('center'))).to.equal(null);
    expect(tab(at('pinned'), true)).to.equal(null);
  });

  it('skips intervening and trailing footers and clamps page jumps', function () {
    const model = fixture();
    const { at, b } = model;
    const one = at('center');
    const two = at('center', b);
    expect(nextCell(model, one, { key: 'ArrowDown' })).to.deep.equal(two);
    expect(nextCell(model, two, { key: 'ArrowUp' })).to.deep.equal(one);
    expect(nextCell(model, two, { key: 'ArrowDown' })).to.equal(null);
    expect(nextCell(model, one, { key: 'PageDown' }, 10)).to.deep.equal(two);
    expect(nextCell(model, two, { key: 'PageUp' }, 10)).to.deep.equal(one);
    expect(nextCell(model, one, { key: 'End', ctrlKey: true })).to.deep.equal(
      at('actions', b)
    );
    expect(nextCell(model, two, { key: 'Home' })).to.deep.equal(
      at('number', b)
    );
  });

  it('ignores stale UUIDs and encoded column ids', function () {
    const model = fixture();
    expect(nextCell(model, model.at('gone'), { key: 'Tab' })).to.equal(null);
    expect(
      nextCell(
        model,
        { uuid: 'gone', columnId: 'center' },
        { key: 'ArrowDown' }
      )
    ).to.equal(null);
  });
});

function table() {
  const { snapshot, commands, at, b } = fixture();
  const mounted = new Map<string, HTMLElement>();
  const reveal = sinon.spy();
  const viewport: Viewport = {
    reveal,
    cell: (target) => mounted.get(JSON.stringify(target)),
  };
  function Grid({ model, hide }: { model: DocumentTableModel; hide?: string }) {
    const { gridProps, cellProps, pending } = useTableKeyboard(model, viewport);
    const { entries, fields } = model.snapshot;
    return createElement(
      'div',
      { role: 'grid', ...gridProps, 'data-pending': pending?.columnId },
      fields.map(({ id }, i) =>
        createElement(
          'div',
          {
            key: id,
            role: 'columnheader',
            tabIndex: -1,
            'aria-colindex': i + 1,
          },
          id
        )
      ),
      entries.flatMap((e) =>
        e.kind === 'document'
          ? fields.map(({ id }) => {
              if (id === hide) {
                return null;
              }
              const address = at(id, e.doc);
              const key = JSON.stringify(address);
              return createElement(
                'div',
                {
                  key,
                  role: 'gridcell',
                  ...cellProps(address),
                  ref: (node: HTMLDivElement | null): void => {
                    if (node) {
                      mounted.set(key, node);
                    } else {
                      mounted.delete(key);
                    }
                  },
                  'aria-label': id + e.line,
                },
                id === 'pinned' && e.line === 1 ? createElement('input') : null,
                id === 'center' && e.line === 1
                  ? createPortal(
                      createElement('button', {}, 'Menu'),
                      document.body
                    )
                  : null
              );
            })
          : []
      )
    );
  }
  const view = (overrides: Partial<DocumentTableSnapshot>, hide?: string) =>
    createElement(Grid, {
      model: { snapshot: { ...snapshot, ...overrides }, commands },
      hide,
    });
  const { rerender } = render(view({}));
  const update = (overrides: Partial<DocumentTableSnapshot>, hide?: string) =>
    rerender(view(overrides, hide));
  const cell = (name: string) => screen.getByRole('gridcell', { name });
  return { snapshot, commands, at, b, reveal, update, cell };
}

describe('useTableKeyboard', function () {
  it('moves a single tab stop between cells and navigates headers', function () {
    const { cell } = table();
    expect(cell('number1').tabIndex).to.equal(0);
    fireEvent.keyDown(cell('number1'), { key: 'ArrowRight' });
    expect(document.activeElement).to.equal(cell('pinned1'));
    expect(
      screen.getAllByRole('gridcell').filter((c) => c.tabIndex === 0)
    ).to.deep.equal([cell('pinned1')]);
    fireEvent.keyDown(cell('pinned1'), { key: 'ArrowUp' });
    const pinned = screen.getByRole('columnheader', { name: 'pinned' });
    expect(document.activeElement).to.equal(pinned);
    fireEvent.keyDown(pinned, { key: 'ArrowRight' });
    const locked = screen.getByRole('columnheader', { name: 'locked' });
    expect(document.activeElement).to.equal(locked);
    fireEvent.keyDown(locked, { key: 'ArrowDown' });
    expect(document.activeElement).to.equal(cell('locked1'));
    expect(fireEvent.keyDown(cell('actions1'), { key: 'Tab' })).to.equal(true);
  });

  it('waits for mount and only starts the latest request, once, after reveal', function () {
    const { at, commands, reveal, update, cell } = table();
    const first = { target: at('center'), sequence: 1, edit: true };
    update({ request: first }, 'center');
    expect(screen.getByRole('grid').getAttribute('data-pending')).to.equal(
      'center'
    );
    expect(commands.begin.called).to.equal(false);
    expect(commands.ack.called).to.equal(false);
    const request = { ...first, sequence: 2, target: at('pinned') };
    const focus = sinon.spy(cell('pinned1'), 'focus');
    update({ request });
    update({ request });
    sinon.assert.callOrder(reveal, focus, commands.begin, commands.ack);
    sinon.assert.calledOnceWithExactly(focus, { preventScroll: true });
    sinon.assert.calledOnceWithExactly(commands.begin, at('pinned'));
    sinon.assert.calledOnceWithExactly(commands.ack, 2);
  });

  it('completes an offscreen Tab after mount, even when a footer moves', function () {
    const { update, snapshot, commands, at, reveal, cell } = table();
    update({ active: at('pinned') }, 'center');
    fireEvent.keyDown(cell('pinned1'), { key: 'Tab' });
    sinon.assert.calledOnceWithExactly(reveal, at('center'));
    sinon.assert.calledOnce(commands.finish);
    expect(commands.begin.called).to.equal(false);
    update({ entries: snapshot.entries.filter((e) => e.kind === 'document') });
    expect(document.activeElement).to.equal(cell('center1'));
    sinon.assert.calledOnceWithExactly(commands.begin, at('center'));
    sinon.assert.calledOnce(reveal);
    sinon.assert.calledOnce(commands.finish);
  });

  it('focuses a read-only request without starting an editor', function () {
    const { update, commands, at, cell } = table();
    update({ request: { target: at('locked'), sequence: 1, edit: true } });
    expect(document.activeElement).to.equal(cell('locked1'));
    expect(commands.begin.called).to.equal(false);
    sinon.assert.calledOnceWithExactly(commands.ack, 1);
  });

  it('drops a pending edit if the document or column disappears before mount', function () {
    const { at, commands, update, snapshot } = table();
    const request = { target: at('center'), sequence: 1, edit: true };
    update({ request }, 'center');
    update({ request, entries: snapshot.entries.slice(2) });
    update({
      request,
      fields: snapshot.fields.filter((f) => f.id !== 'center'),
    });
    expect(commands.begin.called).to.equal(false);
    expect(commands.ack.called).to.equal(false);
  });

  it('starts permitted edits and leaves controls and portals alone', function () {
    const { commands, cell, at, update } = table();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowRight' });
    const menu = screen.getByRole('button');
    fireEvent.keyDown(menu, { key: 'Enter' });
    fireEvent.doubleClick(menu);
    fireEvent.doubleClick(cell('locked1'));
    expect(commands.begin.called).to.equal(false);
    fireEvent.keyDown(cell('pinned1'), { key: 'Enter' });
    sinon.assert.calledOnceWithExactly(commands.begin, at('pinned'));
    update({ active: at('pinned') });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(commands.finish.called).to.equal(false);
    fireEvent.keyDown(cell('pinned1'), { key: 'Escape' });
    sinon.assert.calledOnce(commands.finish);
    update({ active: null });
    userEvent.dblClick(cell('center1'));
    sinon.assert.calledWithExactly(commands.begin, at('center'));
  });

  it('restores focus after the selected row disappears', function () {
    const { snapshot, update, cell } = table();
    fireEvent.keyDown(cell('number1'), { key: 'ArrowDown' });
    expect(document.activeElement).to.equal(cell('number2'));
    update({ entries: snapshot.entries.slice(0, 2) });
    expect(document.activeElement).to.equal(cell('number1'));
  });
});
