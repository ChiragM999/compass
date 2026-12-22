import React, { useRef } from 'react';
import { ObjectId } from 'bson';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  CollectionLinkCatalog,
  DocumentList,
} from '@mongodb-js/compass-components';
import type { CollectionLink } from '@mongodb-js/compass-components';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  cell,
  tableProps,
  useTableViewport,
} from '../../test/document-table-helper';
import { CollectionLinkController } from './collection-links';
import { checkLinkIndex, previewFields } from './collection-link-actions';
import type {
  LinkDataService,
  OpenCollectionWorkspace,
} from './collection-link-actions';
import DocumentTableView from './table-view/document-table-view';

const customerId = new ObjectId('64b7f5b73a125f8204cd388d');
const link: CollectionLink = {
  from: 'orders',
  field: 'customerId',
  to: 'customers',
  toField: '_id',
  guess: false,
};
const usableIndex: Awaited<ReturnType<LinkDataService['indexes']>>[number] = {
  ns: 'shop.orders',
  name: 'customerId_1',
  key: { customerId: 1 },
  version: 2,
  fields: [{ field: 'customerId', value: 1 }],
  type: 'regular',
  cardinality: 'single',
  properties: [],
  extra: {},
  size: 1,
  relativeSize: 1,
  buildProgress: {},
};
const catalogFor = (files: CollectionLink[]) =>
  new CollectionLinkCatalog({ files, remembered: [], diagrams: [] });

function Harness({
  doc,
  catalog = catalogFor([link]),
  dataService,
  open,
  editing = false,
  namespace = 'shop.orders',
  table = false,
  choose = () => Promise.resolve(),
  enabled = true,
}: {
  doc: HadronDocument;
  catalog?: CollectionLinkCatalog;
  dataService: LinkDataService;
  open: OpenCollectionWorkspace;
  editing?: boolean;
  namespace?: string;
  table?: boolean;
  choose?: (
    collection: string,
    field: string,
    target?: string
  ) => Promise<void>;
  enabled?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const docs = [doc];
  const children = table ? (
    <DocumentTableView {...tableProps(docs).props} ns={namespace} />
  ) : (
    <div data-testid="document-list-item">
      <DocumentList.Document value={doc} editable editing={editing} />
    </div>
  );
  return (
    <div ref={root} data-testid="link-test-root">
      {enabled ? (
        <CollectionLinkController
          root={root}
          namespace={namespace}
          docs={docs}
          catalog={catalog}
          collections={['orders', 'customers', 'guestCustomers']}
          dataService={dataService}
          connectionId="shop-connection"
          open={open}
          choose={choose}
        >
          {children}
        </CollectionLinkController>
      ) : (
        children
      )}
    </div>
  );
}

function listValue(field = 'customerId') {
  const element = screen
    .getAllByTestId('hadron-document-element')
    .find((element) => element.dataset.field === field);
  if (!element) throw new Error('Missing field ' + field);
  return within(element).getByTestId('hadron-document-element-value');
}

function press(node: HTMLElement, detail = 1) {
  fireEvent.mouseDown(node, { detail });
  fireEvent.mouseUp(node, { detail });
}

async function openCard(node: HTMLElement) {
  press(node);
  return await screen.findByRole('group', { name: 'Collection links' });
}

describe('Collection links in Documents', function () {
  useTableViewport(1080, 306);

  const setup = () => {
    const find = sinon
      .stub<
        Parameters<LinkDataService['find']>,
        ReturnType<LinkDataService['find']>
      >()
      .resolves([]);
    const indexes = sinon
      .stub<
        Parameters<LinkDataService['indexes']>,
        ReturnType<LinkDataService['indexes']>
      >()
      .resolves([]);
    const dataService = {
      find,
      indexes,
      listCollections: () => Promise.resolve([]),
    };
    const open = sinon.spy(
      (..._args: Parameters<OpenCollectionWorkspace>) => undefined
    );
    return { find, indexes, dataService, open };
  };

  for (const [view, value] of [
    ['list', customerId],
    ['list', customerId.toHexString()],
    ['table', customerId],
    ['table', customerId.toHexString()],
  ] satisfies [string, ObjectId | string][]) {
    it(`opens the BSON filter on modified click in ${view} for ${typeof value}`, function () {
      const { dataService, open } = setup();
      const table = view === 'table';
      render(
        <Harness
          doc={new HadronDocument({ _id: 1, customerId: value })}
          dataService={dataService}
          open={open}
          table={table}
        />
      );
      const node = table ? cell(0, 'customerId') : listValue();
      expect(node.hasAttribute('data-collection-link')).to.equal(true);
      expect(fireEvent.click(node)).to.equal(true);
      expect(open.callCount).to.equal(0);
      fireEvent.click(node, {
        ctrlKey: true,
        metaKey: true,
        button: 0,
        detail: 1,
      });
      expect(open.firstCall.args).to.deep.equal([
        'shop-connection',
        'shop.customers',
        {
          initialQuery: {
            filter: {
              _id:
                typeof value === 'string'
                  ? { $in: [value, new ObjectId(value)] }
                  : value,
            },
          },
          applyInitialQuery: true,
          newTab: true,
          splitView: false,
        },
      ]);
      fireEvent.doubleClick(node, { ctrlKey: true, metaKey: true, button: 0 });
      expect(open.callCount).to.equal(1);
      if (table) expect(screen.queryByRole('textbox')).to.equal(null);
    });
  }

  it('previews by itself, finds a text id as ObjectId and opens with the matching type', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({
      _id: 1,
      customerId: customerId.toHexString(),
    });
    find.resolves([
      { _id: customerId, city: 'Shop Town', name: 'Order Customer' },
    ]);
    render(<Harness doc={doc} dataService={dataService} open={open} />);
    const card = await openCard(listValue());
    await within(card).findByText(/Order Customer/);
    expect(
      [...card.querySelectorAll('dt')].map((field) => field.textContent)
    ).to.deep.equal(['name', 'city', '_id']);
    expect(find.callCount).to.equal(1);
    expect(find.firstCall.args.slice(0, 3)).to.deep.equal([
      'shop.customers',
      { _id: { $in: [customerId.toHexString(), customerId] } },
      { limit: 1, maxTimeMS: 5000 },
    ]);
    fireEvent.click(within(card).getByRole('button', { name: 'Open beside' }));
    expect(open.firstCall.args[2]).to.deep.equal({
      initialQuery: { filter: { _id: customerId } },
      applyInitialQuery: true,
      newTab: true,
      splitView: true,
    });
  });

  it('opens on a click and closes on the next one, or on a double click', async function () {
    const { dataService, open } = setup();
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        dataService={dataService}
        open={open}
      />
    );
    const node = listValue();
    const card = () =>
      screen.queryByRole('group', { name: 'Collection links' });
    fireEvent.mouseOver(node);
    expect(card()).to.equal(null);
    await openCard(node);
    fireEvent.mouseLeave(node);
    expect(card()).to.exist;
    press(node);
    expect(card()).to.equal(null);
    await openCard(node);
    press(node, 2);
    expect(card()).to.equal(null);
  });

  it('closes for a tab shortcut pressed inside the card, not for copy', async function () {
    const { dataService, open } = setup();
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        dataService={dataService}
        open={open}
      />
    );
    const card = await openCard(listValue());
    const button = within(card).getByLabelText('Copy value');
    fireEvent.keyDown(button, { key: 'c', ctrlKey: true });
    expect(card.isConnected).to.be.true;
    fireEvent.keyDown(button, { key: 'Tab', ctrlKey: true });
    expect(card.isConnected).to.be.false;
  });

  it('opens the collection used last on modified click', async function () {
    localStorage.clear();
    const { dataService, indexes, open } = setup();
    const ctrlClick = () =>
      fireEvent.click(listValue('_id'), {
        ctrlKey: true,
        metaKey: true,
        detail: 1,
      });
    render(
      <Harness
        namespace="shop.customers"
        doc={new HadronDocument({ _id: customerId })}
        catalog={catalogFor([link, { ...link, field: 'payerId' }])}
        dataService={dataService}
        open={open}
      />
    );
    ctrlClick();
    // Nothing was used before, so the user has to choose
    fireEvent.click(
      await screen.findByRole('button', { name: 'orders.payerId' })
    );
    fireEvent.click(await screen.findByText('Open anyway'));
    expect(open.callCount).to.equal(1);

    ctrlClick();
    await screen.findByText(/No index on payerId/);
    expect(open.callCount).to.equal(1);
    fireEvent.keyDown(document.body, { key: 'Escape' });

    indexes.resolves([
      { ...usableIndex, fields: [{ field: 'payerId', value: 1 }] },
    ]);
    ctrlClick();
    await waitFor(() => expect(open.callCount).to.equal(2));
    expect(open.secondCall.args[2]).to.deep.include({
      initialQuery: { filter: { payerId: customerId } },
      splitView: false,
    });
    expect(screen.queryByRole('group', { name: 'Collection links' })).to.equal(
      null
    );
  });

  it('lists every target and offers another collection when a guess is empty', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const catalog = catalogFor([
      { ...link, guess: true },
      { ...link, to: 'guestCustomers' },
      { ...link, to: 'formerCustomers' },
    ]);
    render(
      <Harness
        doc={doc}
        catalog={catalog}
        dataService={dataService}
        open={open}
      />
    );
    const card = await openCard(listValue());
    expect(within(card).getByText('probably customers')).to.exist;
    expect(within(card).getByText('guestCustomers')).to.exist;
    expect(within(card).queryByText(/formerCustomers/)).to.equal(null);
    await within(card).findByText('Not found in customers');
    expect(find.callCount).to.equal(2);
    fireEvent.click(
      within(card).getByRole('button', { name: 'Pick another collection' })
    );
    expect(screen.getByRole('textbox', { name: 'Filter collections' })).to
      .exist;
  });

  it('closes on Escape and aborts an active preview', async function () {
    const { dataService, find, open } = setup();
    find.callsFake(() => new Promise(() => undefined));
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        dataService={dataService}
        open={open}
      />
    );
    const card = await openCard(listValue());
    const signal = find.firstCall.args[3]?.abortSignal;
    expect(signal?.aborted).to.equal(false);
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Collection links' })).to.equal(
      null
    );
    expect(signal?.aborted).to.equal(true);
  });

  it('lists what uses a document on its _id, without a query', async function () {
    localStorage.clear();
    const { dataService, find, indexes, open } = setup();
    const others = Array.from({ length: 9 }, (_, index) => ({
      ...link,
      from: `orders`,
      field: `other${index}.customerId`,
    }));
    const page = (
      <Harness
        namespace="shop.customers"
        doc={new HadronDocument({ _id: customerId })}
        catalog={catalogFor([...others, { ...link, guess: true }])}
        dataService={dataService}
        open={open}
      />
    );
    const { unmount } = render(page);
    const rows = (card: HTMLElement) =>
      within(card)
        .getAllByRole('button', { name: /^orders\./ })
        .map((row) => row.getAttribute('aria-label'));
    let card = await openCard(listValue('_id'));
    expect(rows(card)).to.have.length(10);
    expect(rows(card)[9]).to.equal('orders.customerId');
    expect(within(card).getAllByText('orders')).to.have.length(1);
    const filter = within(card).getByRole('textbox');
    fireEvent.change(filter, { target: { value: 'orders.cust' } });
    expect(rows(card)).to.deep.equal(['orders.customerId']);
    expect(find.callCount + indexes.callCount).to.equal(0);
    fireEvent.click(
      within(card).getByRole('button', {
        name: 'Open orders.customerId beside',
      })
    );
    fireEvent.click(await within(card).findByText('Open anyway'));
    expect(open.firstCall.args[2]).to.deep.include({
      initialQuery: { filter: { customerId } },
      splitView: true,
    });
    unmount();
    render(page);
    card = await openCard(listValue('_id'));
    expect(within(card).getByText('Recent')).to.exist;
    expect(rows(card)).to.have.length(11);
    expect(rows(card)[0]).to.equal('orders.customerId');
  });

  it('does not decorate or display a card when a value is being edited', function () {
    const { dataService, open } = setup();
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        editing
        dataService={dataService}
        open={open}
      />
    );
    expect(listValue().hasAttribute('data-collection-link')).to.equal(false);
    press(listValue());
    expect(screen.queryByRole('group', { name: 'Collection links' })).to.equal(
      null
    );
  });

  it('preserves document markup without links and offers the picker for an unknown ObjectId', async function () {
    const { dataService, open } = setup();
    const choose = sinon
      .stub<
        Parameters<NonNullable<React.ComponentProps<typeof Harness>['choose']>>,
        Promise<void>
      >()
      .resolves();
    const doc = new HadronDocument({ _id: 1, customerId });
    const renderHarness = (enabled: boolean) => (
      <Harness
        doc={doc}
        enabled={enabled}
        catalog={catalogFor([])}
        dataService={dataService}
        open={open}
        choose={choose}
      />
    );
    const result = render(renderHarness(false));
    const markup = screen.getByTestId('link-test-root').innerHTML;
    result.rerender(renderHarness(true));
    expect(screen.getByTestId('link-test-root').innerHTML).to.equal(markup);
    fireEvent.contextMenu(listValue());
    fireEvent.click(await screen.findByText('Open in…'));
    fireEvent.change(
      screen.getByRole('textbox', { name: 'Filter collections' }),
      { target: { value: 'guest' } }
    );
    expect(screen.queryByRole('button', { name: 'customers' })).to.equal(null);
    fireEvent.click(screen.getByRole('button', { name: 'guestCustomers' }));
    await waitFor(() =>
      expect(choose.firstCall.args).to.deep.equal([
        'orders',
        'customerId',
        'guestCustomers',
      ])
    );
    expect(open.firstCall.args[1]).to.equal('shop.guestCustomers');
  });

  for (const failure of [false, true]) {
    it(`checks indexes only on request and asks before opening when indexes are ${failure ? 'unknown' : 'missing'}`, async function () {
      const { dataService, find, indexes, open } = setup();
      if (failure) indexes.rejects(new Error('unavailable'));
      render(
        <Harness
          namespace="shop.customers"
          table={failure}
          doc={new HadronDocument({ _id: customerId })}
          dataService={dataService}
          open={open}
        />
      );
      fireEvent.contextMenu(failure ? cell(0, '_id') : listValue('_id'));
      fireEvent.click(await screen.findByText('Used by…'));
      expect(find.callCount + indexes.callCount + open.callCount).to.equal(0);
      fireEvent.click(
        screen.getByRole('button', { name: 'orders.customerId' })
      );
      await screen.findByText(
        failure
          ? 'Could not check indexes on customerId. This may read the whole collection.'
          : 'No index on customerId. This reads the whole collection.'
      );
      expect(indexes.firstCall.args[0]).to.equal('shop.orders');
      expect(open.callCount).to.equal(0);
      fireEvent.click(screen.getByRole('button', { name: 'Open anyway' }));
      expect(open.firstCall.args[2]?.initialQuery).to.deep.equal({
        filter: { customerId },
      });
    });
  }

  for (const [name, extra, value, expected] of [
    ['a usable', {}, customerId, 'indexed'],
    ['a partial', { partialFilterExpression: { a: 1 } }, customerId, 'missing'],
    ['a hidden', { hidden: true }, customerId, 'missing'],
    ['a collated', { collation: { locale: 'en' } }, 'text', 'missing'],
    ['a collated', { collation: { locale: 'en' } }, customerId, 'indexed'],
  ] as const) {
    it(`reports ${expected} for ${name} index and ${typeof value} id`, async function () {
      const { dataService, indexes } = setup();
      indexes.resolves([{ ...usableIndex, extra }]);
      expect(
        await checkLinkIndex(
          dataService,
          'shop.orders',
          'customerId',
          value,
          new AbortController().signal
        )
      ).to.equal(expected);
      expect(indexes.firstCall.args[1]?.full).to.equal(true);
    });
  }

  it('opens with Ctrl+click while other text is selected', function () {
    const { dataService, open } = setup();
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        dataService={dataService}
        open={open}
      />
    );
    window.getSelection()?.selectAllChildren(listValue('_id'));
    expect(window.getSelection()?.isCollapsed).to.equal(false);
    fireEvent.mouseDown(listValue(), { ctrlKey: true });
    fireEvent.click(listValue(), { ctrlKey: true });
    expect(open.callCount).to.equal(1);
  });

  it('uses the next source when a target is not in this database', function () {
    const catalog = new CollectionLinkCatalog({
      remembered: [{ from: 'orders', field: 'customerId', to: 'clients' }],
      files: [link],
      diagrams: [],
    });
    const fields = catalog.fields('shop', 'orders');
    const targets = (valid: string[]) =>
      fields
        ?.find('customerId', ({ to }) => valid.includes(to))
        .map(({ to }) => to);
    expect(targets(['clients', 'customers'])).to.deep.equal(['clients']);
    expect(targets(['customers'])).to.deep.equal(['customers']);
    expect(targets([])).to.deep.equal([]);
  });

  it('previews names first, always the id, and no nested values', function () {
    const names = (document: Record<string, unknown>) =>
      previewFields(document).map(({ currentKey }) => currentKey);
    expect(names({ _id: 1, nested: { a: 1 } })).to.deep.equal(['_id']);
    expect(
      names({ _id: 1, a: 1, b: 2, c: 3, d: 4, code: 5, name: 'Customer' })
    ).to.deep.equal(['name', 'code', 'a', 'b', 'c', '_id']);
  });
});
