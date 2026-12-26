import React from 'react';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import { Int32 } from 'bson';
import { LoadedSearch, useLoadedSearch } from './loaded-search';
import { revealLoadedField } from './reveal-loaded-field';

function Harness({
  docs,
  resultId = 1,
  view = 'List',
  active = true,
}: {
  docs: HadronDocument[];
  resultId?: number;
  view?: 'List' | 'Table' | 'JSON';
  active?: boolean;
}) {
  const scope = { docs, resultId, view };
  const search = useLoadedSearch({ ...scope, active });
  return (
    <div>
      <button>Toolbar</button>
      <div>
        <input aria-label="Value editor" />
      </div>
      {search.open && <LoadedSearch {...scope} {...search} loadingMore={0} />}
      <output data-testid="jump">{search.target?.path.join('.')}</output>
    </div>
  );
}

const openSearch = (target: HTMLElement) =>
  fireEvent.keyDown(target, { key: 'f', code: 'KeyF', ctrlKey: true });

describe('Loaded document search', function () {
  afterEach(cleanup);

  it('reveals hidden fields and only unfolds the parents needed for the match', function () {
    const doc = new HadronDocument({
      _id: 1,
      hidden: { values: Array.from({ length: 80 }, (_, index) => ({ index })) },
      sibling: { value: 'folded' },
    });
    const reveals: HadronDocument[] = [];
    const layout = {
      fields: ['_id'],
      only: true,
      canPin: true,
      setRevealed(document: HadronDocument) {
        reveals.push(document);
      },
      toggle() {},
    };
    const found = revealLoadedField(
      doc,
      ['hidden', 'values', 60, 'index'],
      layout
    );
    expect(found?.currentValue).to.deep.equal(new Int32(60));
    expect(reveals).to.deep.equal([doc]);
    expect(
      doc.getChild(['hidden', 'values'])?.maxVisibleElementsCount
    ).to.equal(75);
    expect(doc.get('sibling')?.expanded).to.equal(false);
  });

  it('reaches an early match without materializing a large array', function () {
    const doc = new HadronDocument({
      items: Array.from({ length: 2000 }, () => 'hit'),
    });
    const layout = {
      fields: [],
      only: false,
      canPin: true,
      setRevealed() {},
      toggle() {},
    };
    expect(revealLoadedField(doc, ['items', 0], layout)).to.equal(
      doc.get('items')
    );
    expect(doc.get('items')?.expanded).to.equal(false);
    expect(doc.get('items')?.elements?.untouchedSource).not.to.equal(undefined);
  });

  it('names an early hit inside a large array without materializing its children', async function () {
    const doc = new HadronDocument({
      items: ['needle', ...Array.from({ length: 2500 }, () => 'other')],
    });
    render(<Harness docs={[doc]} />);
    openSearch(document.body);
    const input = screen.getByRole('textbox', { name: /^Search th/ });
    fireEvent.change(input, { target: { value: 'needle' } });
    await screen.findByText(
      /items\[0\]: needle.*Container too large to open here/
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('jump').textContent).to.equal('items.0');
    expect(doc.get('items')?.elements?.untouchedSource).not.to.equal(undefined);
  });

  it('previews as you type and jumps only on navigation, wrapping in both directions', async function () {
    render(
      <Harness
        docs={[
          new HadronDocument({ first: 'Pune', nested: { second: 'PUNE' } }),
        ]}
      />
    );
    const toolbar = screen.getByRole('button', { name: 'Toolbar' });
    toolbar.focus();
    openSearch(toolbar);
    const input = screen.getByRole('textbox', {
      name: 'Search this document',
    });
    expect(document.activeElement).to.equal(input);
    fireEvent.change(input, { target: { value: 'pune' } });
    await screen.findByText('1 of 2');
    const target = screen.getByTestId('jump');
    expect(target.textContent).to.equal('');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(target.textContent).to.equal('nested.second');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(target.textContent).to.equal('first');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.activeElement).to.equal(toolbar);
    expect(screen.queryByRole('search')).to.equal(null);
  });

  it('keeps the selected field as documents arrive and clears the jump across views and pages', async function () {
    const doc = new HadronDocument({ first: 'match', second: 'match' });
    const docs = [doc];
    const { rerender } = render(<Harness docs={docs} />);
    openSearch(document.body);
    const input = screen.getByRole('textbox', { name: /^Search th/ });
    fireEvent.change(input, { target: { value: 'match' } });
    await screen.findByText('1 of 2');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    const more = [doc, new HadronDocument({ third: 'match' })];
    rerender(<Harness docs={more} />);
    await screen.findByText('2 of 3');
    rerender(<Harness docs={more} view="Table" />);
    expect(screen.getByTestId('jump').textContent).to.equal('');
    rerender(<Harness docs={more} view="Table" resultId={2} />);
    await screen.findByText('1 of 3');
    fireEvent.change(input, { target: { value: 'absent' } });
    await screen.findByText('No match');
  });

  it('opens only in the active pane from focus outside either pane', function () {
    const docs = [new HadronDocument({ first: 'match' })];
    render(
      <>
        <button onKeyDown={(event) => event.stopPropagation()}>
          Outside both panes
        </button>
        <Harness docs={docs} active={false} />
        <Harness docs={[]} view="Table" />
      </>
    );
    openSearch(screen.getByRole('button', { name: 'Outside both panes' }));
    expect(screen.getAllByRole('search')).to.have.length(1);
    expect(screen.getByRole('textbox', { name: 'Search these 0 documents' })).to
      .exist;
  });

  it('accepts the native Find command in Documents', function () {
    render(<Harness docs={[]} />);
    const event = new Event('app:find', { cancelable: true });
    expect(fireEvent(window, event)).to.equal(false);
    expect(screen.getByRole('search')).to.exist;
  });

  it('leaves the shortcut alone inside the shell and while a dialog is open', function () {
    const docs = [new HadronDocument({ first: 'match' })];
    const { rerender } = render(
      <>
        <div data-testid="shell-section">
          <input aria-label="Shell editor" />
        </div>
        <Harness docs={docs} />
      </>
    );
    expect(
      openSearch(screen.getByRole('textbox', { name: 'Shell editor' }))
    ).to.equal(true);
    expect(screen.queryByRole('search')).to.equal(null);
    rerender(
      <>
        <div role="dialog" aria-label="Settings" />
        <Harness docs={docs} />
      </>
    );
    expect(openSearch(document.body)).to.equal(true);
    expect(
      fireEvent(window, new Event('app:find', { cancelable: true }))
    ).to.equal(true);
    expect(screen.queryByRole('search')).to.equal(null);
  });

  it('skips a hit edited after the search and jumps to the next surviving field', async function () {
    const doc = new HadronDocument({
      first: 'match',
      second: 'match',
      third: 'match',
    });
    render(<Harness docs={[doc]} />);
    openSearch(document.body);
    const input = screen.getByRole('textbox', { name: /^Search th/ });
    fireEvent.change(input, { target: { value: 'match' } });
    await screen.findByText('1 of 3');
    fireEvent.keyDown(input, { key: 'Enter' });
    doc.getChild(['second'])?.edit('changed');
    fireEvent.keyDown(input, { key: 'Enter' });
    await screen.findByText('2 of 2');
    expect(screen.getByTestId('jump').textContent).to.equal('third');
  });

  it('shows when the first 1,000 hits are capped', async function () {
    const array = Array.from({ length: 1001 }, () => 'match');
    render(<Harness docs={[new HadronDocument({ array })]} />);
    openSearch(document.body);
    fireEvent.change(screen.getByRole('textbox', { name: /^Search th/ }), {
      target: { value: 'match' },
    });
    await waitFor(() => expect(screen.getByText('1 of 1,000+')).to.exist);
  });
});
