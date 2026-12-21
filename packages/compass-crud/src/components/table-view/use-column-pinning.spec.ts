import React from 'react';
import { expect } from 'chai';
import { LeafyGreenProvider } from '@mongodb-js/compass-components';
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import HeaderCellRenderer from './header-cell-renderer';
import type { Field, HeaderProps } from './table-contract';
import { useColumnPinning } from './use-column-pinning';

type Args = Parameters<typeof useColumnPinning>[0];

describe('useColumnPinning', function () {
  afterEach(cleanup);

  it('defaults to _id only at the root and respects explicit unpinning', function () {
    const changes: Args['pinned'][] = [];
    const initialProps: Args = {
      path: [],
      pinned: undefined,
      onChange: (keys) => changes.push(keys),
    };
    const { result, rerender } = renderHook(useColumnPinning, { initialProps });
    expect(result.current.left).to.deep.equal(['_id']);
    result.current.unpin('_id');
    expect(changes).to.deep.equal([[]]);
    rerender({ ...initialProps, pinned: [] });
    expect(result.current.isPinned('_id')).to.be.false;
    rerender({ ...initialProps, path: ['nested', 0] });
    expect(result.current.left).to.be.empty;
    rerender(initialProps);
    expect(result.current.isPinned('_id')).to.be.true;
  });

  it('preserves absent and literal keys in order and distinguishes indexes from strings', function () {
    const changes: Args['pinned'][] = [];
    const initialProps: Args = {
      pinned: ['missing', 'a.b', '0'],
      path: ['items'],
      onChange: (keys) => changes.push(keys),
    };
    const { result, rerender } = renderHook(useColumnPinning, { initialProps });
    result.current.pin('a.b');
    result.current.unpin(0);
    expect(changes).to.be.empty;
    result.current.pin(0);
    expect(changes).to.deep.equal([['missing', 'a.b', '0', 0]]);
    expect(result.current.isPinned(0)).to.be.false;
    rerender({ ...initialProps, pinned: changes[0] });
    expect(result.current.isPinned(0)).to.be.true;
    result.current.unpin('0');
    expect(changes[1]).to.deep.equal(['missing', 'a.b', 0]);
  });

  it('keeps stable actions that use the latest pins and callback', function () {
    const changes: Args['pinned'][] = [];
    const initialProps: Args = {
      pinned: undefined,
      path: [],
      onChange: () => expect.fail('stale callback'),
    };
    const { result, rerender } = renderHook(useColumnPinning, { initialProps });
    const first = result.current;
    const onChange: Args['onChange'] = (keys) => changes.push(keys);
    rerender({ ...initialProps, path: [], onChange });
    expect(result.current).to.equal(first);
    rerender({ pinned: ['x'], path: [], onChange });
    expect(result.current.pin).to.equal(first.pin);
    expect(result.current.unpin).to.equal(first.unpin);
    first.pin('y');
    first.unpin('x');
    expect(changes).to.deep.equal([['x', 'y'], []]);
  });
});

const field: Field = {
  kind: 'field',
  key: 'a.b',
  path: ['a.b'],
  id: 'field-a.b',
  type: 'Mixed',
  parent: 'Object',
};

function Header({
  column,
  onResizeStart,
}: {
  column: Field;
  onResizeStart?: HeaderProps['onResizeStart'];
}) {
  const [pinned, onChange] = React.useState<Args['pinned']>();
  const pinning = useColumnPinning({ pinned, onChange, path: [] });
  return React.createElement(HeaderCellRenderer, {
    field: column,
    pinning,
    onResizeStart,
  });
}

describe('HeaderCellRenderer', function () {
  afterEach(cleanup);

  for (const darkMode of [false, true]) {
    it(`pins by keyboard and unpins by mouse in ${darkMode ? 'dark' : 'light'} mode`, function () {
      render(
        React.createElement(
          LeafyGreenProvider,
          { darkMode },
          React.createElement(Header, { column: field })
        )
      );
      expect(screen.getByText('a.b')).to.be.visible;
      expect(screen.getByText('Mixed')).to.be.visible;
      const button = screen.getByRole('button', { name: 'Pin column' });
      expect(getComputedStyle(button).opacity).to.equal('0');
      userEvent.tab();
      expect(document.activeElement).to.equal(button);
      userEvent.keyboard('{Enter}');
      const unpin = screen.getByRole('button', { name: 'Unpin column' });
      userEvent.tab();
      expect(document.activeElement).not.to.equal(unpin);
      expect(getComputedStyle(unpin).opacity).not.to.equal('0');
      userEvent.click(unpin);
      const pin = screen.getByRole('button', { name: 'Pin column' });
      expect(document.activeElement).to.equal(pin);
      expect(getComputedStyle(pin).opacity).not.to.equal('0');
    });
  }

  it('forwards both mouse and touch resize starts', function () {
    const starts: string[] = [];
    render(
      React.createElement(Header, {
        column: field,
        onResizeStart: (event) => starts.push(event.type),
      })
    );
    const handle = screen.getByRole('separator');
    fireEvent.mouseDown(handle);
    fireEvent.touchStart(handle);
    expect(starts).to.deep.equal(['mousedown', 'touchstart']);
  });

  it('hides utility labels and only offers pinning on real fields', function () {
    function header(kind: Field['kind'], key: Field['key']) {
      return React.createElement(Header, { column: { ...field, kind, key } });
    }
    const { rerender, container } = render(header('number', 'Row'));
    expect(container.textContent).to.equal('');
    rerender(header('actions', 'Actions'));
    expect(container.textContent).to.equal('');
    rerender(header('parentId', '$_id'));
    expect(screen.getByText('_id')).to.be.visible;
    expect(screen.queryByRole('button')).to.be.null;
    rerender(header('placeholder', '$new'));
    expect(screen.getByText('New Field')).to.be.visible;
    expect(screen.queryByRole('button')).to.be.null;
    rerender(header('field', '$new'));
    expect(screen.getByText('$new')).to.be.visible;
    expect(screen.getByRole('button', { name: 'Pin column' })).to.exist;
  });
});
