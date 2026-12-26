import React, { useRef } from 'react';
import { Decimal128, Double, Int32, Long, ObjectId } from 'bson';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  act,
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
import {
  checkLinkIndex,
  linkValueKey,
  previewLink,
  previewFields,
} from './collection-link-actions';
import type {
  LinkDataService,
  OpenCollectionWorkspace,
} from './collection-link-actions';
import { LinkPopulation } from './collection-link-population';
import DocumentTableView from './table-view/document-table-view';
import { useDocumentItemContextMenu } from './use-document-item-context-menu';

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
const defaultCatalog = catalogFor([link]);

function Harness({
  doc,
  catalog = defaultCatalog,
  docs = [doc],
  resultId = '0',
  visible = true,
  tabVisible = true,
  layout,
  dataService,
  open,
  editing = false,
  namespace = 'shop.orders',
  table = false,
  choose = () => Promise.resolve(),
  enabled = true,
  withDocumentMenu = false,
}: {
  doc: HadronDocument;
  docs?: HadronDocument[];
  resultId?: string;
  visible?: boolean;
  tabVisible?: boolean;
  layout?: DocumentList.DocumentFields;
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
  withDocumentMenu?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const documentMenuRef = useDocumentItemContextMenu({ doc, isEditable: true });
  const children = table ? (
    <DocumentTableView {...tableProps(docs).props} ns={namespace} />
  ) : (
    <div
      data-testid="document-list-item"
      ref={withDocumentMenu ? documentMenuRef : undefined}
    >
      <DocumentList.DocumentFieldsContext.Provider value={layout ?? null}>
        <DocumentList.Document value={doc} editable editing={editing} />
      </DocumentList.DocumentFieldsContext.Provider>
    </div>
  );
  return (
    <div ref={root} data-testid="link-test-root">
      {enabled ? (
        <CollectionLinkController
          root={root}
          namespace={namespace}
          docs={docs}
          resultId={resultId}
          visible={tabVisible}
          catalog={catalog}
          collections={['orders', 'customers', 'guestCustomers']}
          dataService={dataService}
          connectionId="shop-connection"
          open={open}
          choose={choose}
        >
          {visible && children}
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
    const aggregate = sinon
      .stub<
        Parameters<LinkDataService['aggregate']>,
        ReturnType<LinkDataService['aggregate']>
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
      aggregate,
      indexes,
      listCollections: () => Promise.resolve([]),
    };
    const open = sinon.spy(
      (..._args: Parameters<OpenCollectionWorkspace>) => undefined
    );
    return { find, aggregate, indexes, dataService, open };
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
                  : { $in: [value, value.toHexString()] },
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

  function populateButton() {
    return screen.getByRole('button', {
      name: 'Populate customerId',
    });
  }

  it('keeps the outer document actions out of a populated document menu', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    find.resolves([{ _id: customerId, name: 'Order Customer' }]);
    render(
      <Harness
        doc={doc}
        dataService={dataService}
        open={open}
        withDocumentMenu
      />
    );
    fireEvent.click(populateButton());

    fireEvent.contextMenu(await screen.findByText(/Order Customer/));

    const menu = within(screen.getByRole('menu'));
    expect(menu.getByText('Open in customers')).to.be.visible;
    expect(menu.queryByText('Edit document')).to.equal(null);
    expect(menu.queryByText('Copy document as EJSON')).to.equal(null);
    expect(menu.queryByText('Copy document as Shell Syntax')).to.equal(null);
    expect(menu.queryByText('Clone document...')).to.equal(null);
    expect(menu.queryByText('Delete document')).to.equal(null);
  });

  it('keeps a populated document outside the parent used for copy, insert, save and export', async function () {
    const { dataService, find, open } = setup();
    const source = { _id: 1, customerId };
    const doc = new HadronDocument(source);
    const before = doc.generateObject();
    const original = doc.generateOriginalObject();
    const docs = [doc];
    const props = { doc, docs, dataService, open };
    find.resolves([{ _id: customerId, name: 'Order Customer', customerId }]);
    const result = render(<Harness {...props} />);
    expect(find.callCount).to.equal(0);
    fireEvent.click(populateButton());
    await screen.findByText(/Order Customer/);
    expect(populateButton().getAttribute('aria-expanded')).to.equal('true');
    expect(
      screen.getAllByRole('button', {
        name: 'Populate customerId',
      })
    ).to.have.length(1);
    expect(doc.toShellSyntax()).to.equal(
      new HadronDocument(source).toShellSyntax()
    );
    expect(doc.generateObject()).to.deep.equal(before);
    expect(doc.generateOriginalObject()).to.deep.equal(original);
    expect(
      doc.generateUpdateUnlessChangedInBackgroundQuery().updateDoc
    ).to.deep.equal({});
    result.rerender(<Harness {...props} editing />);
    expect(screen.queryByText(/Order Customer/)).to.equal(null);
    result.rerender(<Harness {...props} />);
    await screen.findByText(/Order Customer/);
    fireEvent.click(populateButton());
    expect(screen.queryByText(/Order Customer/)).to.equal(null);
    expect(find.callCount).to.equal(1);
  });

  const guestId = new ObjectId('64b7f5b73a125f8204cd388e');
  const guestLink: CollectionLink = {
    ...link,
    from: 'customers',
    field: 'guestId',
    to: 'guestCustomers',
  };

  it('aligns the card to its field, keeps the header separate, and restores focus on close', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const records = Object.fromEntries(
      Array.from({ length: 46 }, (_, index) => [`field${index}`, index])
    );
    find.resolves([{ _id: customerId, ...records }]);
    render(<Harness doc={doc} dataService={dataService} open={open} />);
    const arrow = populateButton();
    const fieldRow = arrow.closest<HTMLElement>('[data-document-element]');
    fireEvent.click(arrow);
    const card = await screen.findByRole('region', {
      name: 'customers, linked from customerId',
    });
    expect(card.parentElement?.previousElementSibling).to.equal(fieldRow);
    expect(
      fieldRow
        ?.querySelector('[data-testid="hadron-document-element-key"]')
        ?.closest('span[style]')
        ?.getAttribute('style')
    ).to.contain('margin-left');
    await within(card).findByText('field23');
    expect(within(card).queryByText('field24')).to.equal(null);
    fireEvent.click(
      within(card).getByRole('button', { name: 'Show 20 more fields' })
    );
    expect(within(card).getByText('field43')).to.exist;
    fireEvent.click(
      within(card).getByRole('button', { name: 'Close populated document' })
    );
    expect(document.activeElement).to.equal(arrow);
    expect(
      screen.queryByRole('region', {
        name: 'customers, linked from customerId',
      })
    ).to.equal(null);
  });

  it('keeps nested cards on virtual unmount and presents nested copy and open actions', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const props = {
      doc,
      catalog: catalogFor([link, guestLink]),
      dataService,
      open,
    };
    find.onFirstCall().resolves([{ _id: customerId, guestId }]);
    find.onSecondCall().resolves([{ _id: guestId, name: 'Guest customer' }]);
    const view = render(<Harness {...props} />);
    fireEvent.click(populateButton());
    const nestedArrow = await screen.findByRole('button', {
      name: 'Populate guestId',
    });
    expect(find.callCount).to.equal(1);
    fireEvent.contextMenu(
      within(
        screen.getByRole('region', {
          name: 'customers, linked from customerId',
        })
      ).getByText('guestId')
    );
    expect(screen.getByText('Copy value')).to.exist;
    expect(screen.getByText('Copy field & value')).to.exist;
    expect(screen.getByText('Open in guestCustomers')).to.exist;
    expect(screen.queryByText('Add to query')).to.equal(null);
    expect(screen.queryByText('Populate guestId on this page')).to.equal(null);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.click(nestedArrow.querySelector('svg') ?? nestedArrow);
    await screen.findByText(/Guest customer/);
    view.rerender(<Harness {...props} visible={false} />);
    view.rerender(<Harness {...props} />);
    expect(screen.getByText(/Guest customer/)).to.exist;
    fireEvent.contextMenu(screen.getByText(/Guest customer/));
    expect(screen.getByText('Open in guestCustomers')).to.exist;
    expect(find.callCount).to.equal(2);
  });

  it('cancels pending descendants when their ancestor closes', async function () {
    const { dataService, find, open } = setup();
    find.onFirstCall().resolves([{ _id: customerId, guestId }]);
    find.onSecondCall().returns(new Promise(() => undefined));
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        catalog={catalogFor([link, guestLink])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    fireEvent.click(
      await screen.findByRole('button', { name: 'Populate guestId' })
    );
    const signal = find.secondCall.args[3]?.abortSignal;
    expect(signal?.aborted).to.equal(false);
    const parent = screen.getByRole('region', {
      name: 'customers, linked from customerId',
    });
    fireEvent.click(
      within(parent).getAllByRole('button', {
        name: 'Close populated document',
      })[0]
    );
    expect(signal?.aborted).to.equal(true);
  });

  it('detects the original parent and the current linked document before a request', async function () {
    const { dataService, find, open } = setup();
    const orderId = new ObjectId();
    const backLink = {
      ...link,
      from: 'customers',
      field: 'orderId',
      to: 'orders',
    };
    const selfLink = {
      ...link,
      from: 'customers',
      field: 'selfId',
      to: 'customers',
    };
    find.resolves([{ _id: customerId, orderId, selfId: customerId }]);
    render(
      <Harness
        doc={new HadronDocument({ _id: orderId, customerId })}
        catalog={catalogFor([link, backLink, selfLink])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    fireEvent.click(
      await screen.findByRole('button', { name: 'Populate orderId' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Populate selfId' }));
    expect(screen.getAllByText('already open above')).to.have.length(2);
    expect(find.callCount).to.equal(1);
  });

  it('offers only Open for linked fields in the fifth card', async function () {
    const { dataService, find, open } = setup();
    const customerLink = { ...link, from: 'customers' };
    const ids = Array.from({ length: 6 }, () => new ObjectId());
    for (let index = 0; index < 5; index++) {
      find
        .onCall(index)
        .resolves([{ _id: ids[index], customerId: ids[index + 1] }]);
    }
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId: ids[0] })}
        catalog={catalogFor([link, customerLink])}
        dataService={dataService}
        open={open}
      />
    );
    for (let depth = 0; depth < 5; depth++) {
      await waitFor(() =>
        expect(
          screen.getAllByRole('button', { name: 'Populate customerId' })
        ).to.have.length(depth + 1)
      );
      fireEvent.click(
        screen.getAllByRole('button', { name: 'Populate customerId' })[depth]
      );
    }
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open customerId' })
    );
    expect(find.callCount).to.equal(5);
    expect(open.callCount).to.equal(1);
  });

  it('shows one labelled card for each target while requests are pending', function () {
    const { dataService, find, open } = setup();
    find.returns(new Promise(() => undefined));
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId })}
        catalog={catalogFor([link, { ...link, to: 'guestCustomers' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    const regions = screen.getAllByRole('region', {
      name: /linked from customerId/,
    });
    expect(
      regions.map((region) => region.getAttribute('aria-label'))
    ).to.deep.equal([
      'customers, linked from customerId',
      'guestCustomers, linked from customerId',
    ]);
    for (const region of regions)
      expect(within(region).getByRole('status').textContent).to.equal(
        'Loading…'
      );
    expect(find.callCount).to.equal(2);
  });

  it('batches distinct ids, text ids and array members once for the page', async function () {
    const { dataService, find, open } = setup();
    const second = new ObjectId('64b7f5b73a125f8204cd388e');
    const missing = 'missing';
    const doc = new HadronDocument({ _id: 1, customerId });
    const arrayDoc = new HadronDocument({
      _id: 2,
      customerId: [customerId.toHexString(), second, missing, customerId],
    });
    arrayDoc.get('customerId')?.expand();
    find.resolves([
      { _id: customerId, name: 'Object Customer' },
      { _id: second.toHexString(), name: 'Text Customer' },
    ]);
    const props = { doc, docs: [doc, arrayDoc], dataService, open };
    const result = render(<Harness {...props} />);
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    await screen.findByText(/Object Customer/);
    expect(find.callCount).to.equal(1);
    expect(find.firstCall.args.slice(0, 3)).to.deep.equal([
      'shop.customers',
      {
        _id: {
          $in: [
            customerId,
            customerId.toHexString(),
            second,
            second.toHexString(),
            missing,
          ],
        },
      },
      { limit: 1000, maxTimeMS: 5000, promoteValues: false },
    ]);
    result.rerender(<Harness {...props} doc={arrayDoc} />);
    expect(screen.getAllByText(/Object Customer/)).to.have.length(2);
    expect(screen.getByText(/Text Customer/)).to.exist;
    expect(screen.getByText('No document in customers')).to.exist;
    expect(find.callCount).to.equal(1);
  });

  it('retries an error and keeps an open result when its row unmounts', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const props = { doc, docs: [doc], dataService, open };
    find.onFirstCall().rejects(new Error('Unavailable'));
    find
      .onSecondCall()
      .resolves([{ _id: customerId, name: 'Returning Customer' }]);
    const result = render(<Harness {...props} />);
    fireEvent.click(populateButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText(/Returning Customer/);
    result.rerender(<Harness {...props} visible={false} />);
    expect(screen.queryByText(/Returning Customer/)).to.equal(null);
    result.rerender(<Harness {...props} />);
    expect(screen.getByText(/Returning Customer/)).to.exist;
    expect(find.callCount).to.equal(2);
  });

  it('cancels a page request and ignores its late result after Find', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const props = { doc, docs: [doc], dataService, open };
    let finish:
      | ((docs: Awaited<ReturnType<LinkDataService['find']>>) => void)
      | undefined;
    find.returns(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const result = render(<Harness {...props} />);
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    const signal = find.firstCall.args[3]?.abortSignal;
    expect(signal?.aborted).to.equal(false);
    result.rerender(<Harness {...props} docs={[doc]} resultId="1" />);
    expect(signal?.aborted).to.equal(true);
    await act(async () => {
      finish?.([{ _id: customerId, name: 'Previous Customer' }]);
      await Promise.resolve();
    });
    expect(screen.queryByText(/Previous Customer/)).to.equal(null);
    expect(populateButton().getAttribute('aria-expanded')).to.equal('false');
  });

  it('finishes reading the cursor as soon as all open rows are matched', async function () {
    const { dataService, open } = setup();
    const doc = new HadronDocument({
      _id: 1,
      customerId: customerId.toHexString(),
    });
    const cursor = sinon.spy(async function* () {
      yield Promise.resolve({
        _id: customerId.toHexString(),
        name: 'Customer stored as text',
      });
      throw new Error('Reading continued after every value was matched');
    });
    render(
      <Harness
        doc={doc}
        dataService={{ ...dataService, findCursor: cursor }}
        open={open}
      />
    );
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    await screen.findByText(/Customer stored as text/);
    expect(cursor).to.have.been.calledOnce;
  });

  it('publishes matched rows and stops the cursor when the last unmatched row closes', async function () {
    const { dataService } = setup();
    const waiting = Promise.withResolvers<AbortSignal>();
    const closed = Promise.withResolvers<void>();
    const findCursor: NonNullable<LinkDataService['findCursor']> =
      async function* (_namespace, _filter, options) {
        const signal = options?.signal;
        if (!signal) throw new Error('Expected a cursor cancellation signal');
        try {
          yield { _id: customerId, name: 'Matched' };
          waiting.resolve(signal);
          await new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else
              signal.addEventListener('abort', () => resolve(), { once: true });
          });
        } finally {
          closed.resolve();
        }
      };
    const population = new LinkPopulation('shop.orders', {
      ...dataService,
      findCursor,
    });
    population.activate();
    try {
      population.start(
        [
          { address: 'matched', value: customerId },
          { address: 'unmatched', value: new ObjectId() },
        ],
        [link],
        { page: true }
      );
      const signal = await waiting.promise;
      expect(population.getSnapshot().get('matched')?.[0].status.kind).to.equal(
        'ready'
      );
      expect(signal.aborted).to.equal(false);
      population.close('unmatched');
      expect(signal.aborted).to.equal(true);
      await closed.promise;
      expect(population.getSnapshot().get('matched')?.[0].status.kind).to.equal(
        'ready'
      );
    } finally {
      population.abort();
    }
  });

  it('bounds a non-unique target query and reports rows cut off at the limit', async function () {
    const { dataService, indexes, open } = setup();
    indexes.resolves([
      { ...usableIndex, fields: [{ field: 'externalId', value: 1 }] },
    ]);
    const doc = new HadronDocument({
      _id: 1,
      customerId: 'repeats',
    });
    const missing = new HadronDocument({ _id: 2, customerId: 'missing' });
    let read = 0;
    const cursor = sinon.spy(async function* (
      ..._args: Parameters<NonNullable<LinkDataService['findCursor']>>
    ) {
      for (let i = 0; i <= 1000; i++) {
        read++;
        yield Promise.resolve({
          externalId: 'repeats',
          name: 'Repeated customer',
        });
      }
    });
    const cursorService = { ...dataService, findCursor: cursor };
    const result = render(
      <Harness
        doc={doc}
        docs={[doc, missing]}
        catalog={catalogFor([{ ...link, toField: 'externalId' }])}
        dataService={cursorService}
        open={open}
      />
    );
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    await screen.findByText(/Repeated customer/);
    result.rerender(
      <Harness
        doc={missing}
        docs={[doc, missing]}
        catalog={catalogFor([{ ...link, toField: 'externalId' }])}
        dataService={cursorService}
        open={open}
      />
    );
    await screen.findByText(/Population reached its limit/);
    expect(cursor.firstCall.args[2]?.limit).to.equal(1000);
    expect(read).to.equal(1000);
  });

  it('matches the exact BSON numeric value on the page', async function () {
    const { dataService, find, indexes, open } = setup();
    indexes.resolves([
      { ...usableIndex, fields: [{ field: 'externalId', value: 1 }] },
    ]);
    const key = Long.fromString('9007199254740993');
    const doc = new HadronDocument({ _id: 1, customerId: key });
    find.resolves([
      { externalId: new Double(9007199254740992), name: 'Rounded customer' },
      {
        externalId: Decimal128.fromString('9007199254740993.0'),
        name: 'Exact customer',
      },
    ]);
    render(
      <Harness
        doc={doc}
        catalog={catalogFor([{ ...link, toField: 'externalId' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    await screen.findByText(/Exact customer/);
    expect(screen.queryByText(/Rounded customer/)).to.equal(null);
    for (const equivalent of [
      new Int32(1),
      Long.ONE,
      new Double(1),
      Decimal128.fromString('1.000'),
    ]) {
      expect(linkValueKey(equivalent)).to.equal(linkValueKey(1));
    }
    expect(linkValueKey(new Double(0.1))).not.to.equal(
      linkValueKey(Decimal128.fromString('0.1'))
    );
    expect(linkValueKey(new Double(0.125))).to.equal(
      linkValueKey(Decimal128.fromString('0.125'))
    );
  });

  it('aborts the index check when the last open row closes', async function () {
    const { dataService, indexes, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const indexReply =
      Promise.withResolvers<Awaited<ReturnType<LinkDataService['indexes']>>>();
    indexes.returns(indexReply.promise);
    render(
      <Harness
        doc={doc}
        catalog={catalogFor([{ ...link, toField: 'externalId' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    const signal = indexes.firstCall.args[2]?.abortSignal;
    fireEvent.click(populateButton());
    expect(signal?.aborted).to.equal(true);
    await act(async () => {
      indexReply.resolve([
        { ...usableIndex, fields: [{ field: 'externalId', value: 1 }] },
      ]);
      await indexReply.promise;
    });
    expect(find).not.to.have.been.called;
  });

  it('keeps an open row when more documents stream into the same result', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    find.resolves([{ _id: customerId, name: 'Still open customer' }]);
    const props = { doc, docs: [doc], dataService, open };
    const result = render(<Harness {...props} />);
    fireEvent.click(populateButton());
    await screen.findByText(/Still open customer/);
    result.rerender(
      <Harness {...props} docs={[doc, new HadronDocument({ _id: 2 })]} />
    );
    expect(screen.getByText(/Still open customer/)).to.exist;
    expect(find).to.have.been.calledOnce;
  });

  it('asks before populating a target field without a usable index', async function () {
    const { dataService, indexes, aggregate, open } = setup();
    indexes.resolves([
      {
        ...usableIndex,
        fields: [{ field: 'externalId', value: 1 }],
        extra: { collation: { locale: 'en' } },
      },
    ]);
    const doc = new HadronDocument({ _id: 1, customerId });
    render(
      <Harness
        doc={doc}
        catalog={catalogFor([{ ...link, toField: 'externalId' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    const confirm = await screen.findByRole('button', {
      name: 'Populate anyway',
    });
    expect(indexes.callCount).to.equal(1);
    expect(aggregate.callCount).to.equal(0);
    fireEvent.click(confirm);
    await screen.findByText('No document in customers');
    expect(aggregate.firstCall.args[1][0]).to.deep.equal({
      $match: { externalId: { $in: [customerId, customerId.toHexString()] } },
    });
  });

  it('prefers each typed id on the page even when the other type arrives first', async function () {
    const { dataService, find, open } = setup();
    const text = customerId.toHexString();
    const textDoc = new HadronDocument({ _id: 1, customerId: text });
    const objectDoc = new HadronDocument({ _id: 2, customerId });
    const docs = [textDoc, objectDoc];
    find.resolves([
      { _id: customerId, name: 'Object match' },
      { _id: text, name: 'Text match' },
    ]);
    const view = render(
      <Harness
        doc={textDoc}
        docs={docs}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.contextMenu(listValue());
    fireEvent.click(
      await screen.findByText('Populate customerId on this page')
    );
    await screen.findByText(/Text match/);
    expect(screen.queryByText(/Object match/)).to.equal(null);
    view.rerender(
      <Harness
        doc={objectDoc}
        docs={docs}
        dataService={dataService}
        open={open}
      />
    );
    expect(screen.getByText(/Object match/)).to.exist;
    expect(find.callCount).to.equal(1);
  });

  it('opens a non-unique link card by the shown document id', async function () {
    const { dataService, find, indexes, open } = setup();
    indexes.resolves([
      { ...usableIndex, fields: [{ field: 'code', value: 1 }] },
    ]);
    const id = new Int32(42);
    find.resolves([{ _id: id, code: 'shared', name: 'One customer' }]);
    render(
      <Harness
        doc={new HadronDocument({ _id: 1, customerId: 'shared' })}
        catalog={catalogFor([{ ...link, toField: 'code' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    await screen.findByText(/One customer/);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(open.firstCall.args[2]?.initialQuery).to.deep.equal({
      filter: { _id: { $eq: id, $type: 'int' } },
    });
  });

  it('cancels reads in the background and waits for a retry when visible again', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({ _id: 1, customerId });
    const pending =
      Promise.withResolvers<Awaited<ReturnType<LinkDataService['find']>>>();
    find.onFirstCall().returns(pending.promise);
    find.onSecondCall().resolves([{ _id: customerId, name: 'After retry' }]);
    const props = { doc, dataService, open };
    const view = render(<Harness {...props} />);
    fireEvent.click(populateButton());
    const signal = find.firstCall.args[3]?.abortSignal;
    view.rerender(<Harness {...props} tabVisible={false} />);
    expect(signal?.aborted).to.equal(true);
    view.rerender(<Harness {...props} />);
    expect(find.callCount).to.equal(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/After retry/);
  });

  it('decides non-id cycles using the returned document id', async function () {
    const { dataService, find, indexes, open } = setup();
    const rootId = new ObjectId();
    const otherId = new ObjectId();
    const doc = new HadronDocument({
      _id: rootId,
      code: 'same',
      customerId: 'same',
    });
    indexes.resolves([
      { ...usableIndex, fields: [{ field: 'code', value: 1 }] },
    ]);
    find
      .onFirstCall()
      .resolves([{ _id: otherId, code: 'same', name: 'Different order' }]);
    find.onSecondCall().resolves([{ _id: rootId, code: 'same' }]);
    render(
      <Harness
        doc={doc}
        catalog={catalogFor([{ ...link, to: 'orders', toField: 'code' }])}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.click(populateButton());
    await screen.findByText(/Different order/);
    fireEvent.click(populateButton());
    fireEvent.click(populateButton());
    await screen.findByText('already open above');
    expect(find.callCount).to.equal(2);
  });

  it('offers link actions on a chosen field past the first 25', function () {
    const { dataService, open } = setup();
    const fields = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [`field${index}`, index])
    );
    const doc = new HadronDocument({ _id: 1, ...fields, customerId });
    render(
      <Harness
        doc={doc}
        layout={{
          fields: ['customerId'],
          only: true,
          canPin: true,
          toggle: () => undefined,
          setRevealed() {},
        }}
        dataService={dataService}
        open={open}
      />
    );
    fireEvent.contextMenu(listValue());
    expect(screen.getByText('Open in customers')).to.exist;
    expect(screen.getByText('Populate customerId on this page')).to.exist;
  });

  it('publishes one update for the matched documents in one cursor batch', async function () {
    const { dataService } = setup();
    const firstBatch = Promise.withResolvers<void>();
    const waitForClose = Promise.withResolvers<void>();
    const findCursorBatches: NonNullable<LinkDataService['findCursorBatches']> =
      async function* () {
        yield [{ _id: 'first' }, { _id: 'second' }];
        firstBatch.resolve();
        await waitForClose.promise;
      };
    const population = new LinkPopulation('shop.orders', {
      ...dataService,
      findCursorBatches,
    });
    const published: number[] = [];
    const unsubscribe = population.subscribe(() => {
      published.push(
        [...population.getSnapshot().values()].filter(
          ([entry]) => entry.status.kind === 'ready'
        ).length
      );
    });
    population.activate();
    try {
      population.start(
        ['first', 'second', 'missing'].map((value) => ({
          value,
          address: value,
        })),
        [link],
        { page: true }
      );
      await firstBatch.promise;
      expect(published.filter((count) => count > 0)).to.deep.equal([2]);
    } finally {
      unsubscribe();
      population.abort();
      waitForClose.resolve();
    }
  });

  it('prefers the text form and opens the shown typed id from the preview', async function () {
    const { dataService, find, open } = setup();
    const doc = new HadronDocument({
      _id: 1,
      customerId: customerId.toHexString(),
    });
    find.resolves([
      {
        _id: customerId.toHexString(),
        city: 'Shop Town',
        name: 'Order Customer',
      },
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
      { limit: 1, maxTimeMS: 5000, promoteValues: false, sort: { _id: 1 } },
    ]);
    fireEvent.click(within(card).getByRole('button', { name: 'Open beside' }));
    expect(open.firstCall.args[2]).to.deep.equal({
      initialQuery: {
        filter: { _id: { $eq: customerId.toHexString(), $type: 'string' } },
      },
      applyInitialQuery: true,
      newTab: true,
      splitView: true,
    });
  });

  it('uses one indexed aggregation with exact and fallback branches for a non-unique key', async function () {
    const { dataService, find, aggregate } = setup();
    const target = { ...link, toField: 'externalId' };
    const text = customerId.toHexString().toUpperCase();
    const document = { _id: 1, externalId: text };
    aggregate.resolves([document]);
    const signal = new AbortController().signal;
    expect(
      (await previewLink(dataService, 'shop', target, text, signal)).document
    ).to.equal(document);
    const [namespace, pipeline, options, execution] = aggregate.firstCall.args;
    expect(namespace).to.equal('shop.customers');
    expect(pipeline.slice(0, 2)).to.deep.equal([
      { $match: { externalId: { $in: [text, customerId] } } },
      {
        $facet: {
          exact: [{ $match: { externalId: text } }, { $limit: 1 }],
          fallback: [{ $match: { externalId: customerId } }, { $limit: 1 }],
        },
      },
    ]);
    expect(options).to.deep.equal({ maxTimeMS: 5000, promoteValues: false });
    expect(execution?.abortSignal).to.equal(signal);
    expect(find.called).to.equal(false);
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
      initialQuery: {
        filter: { payerId: { $in: [customerId, customerId.toHexString()] } },
      },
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
      initialQuery: {
        filter: { customerId: { $in: [customerId, customerId.toHexString()] } },
      },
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
        filter: { customerId: { $in: [customerId, customerId.toHexString()] } },
      });
    });
  }

  for (const [name, extra, value, expected] of [
    ['a usable', {}, customerId, 'indexed'],
    ['a partial', { partialFilterExpression: { a: 1 } }, customerId, 'missing'],
    ['a hidden', { hidden: true }, customerId, 'missing'],
    ['a collated', { collation: { locale: 'en' } }, 'text', 'missing'],
    [
      'a collated with a text alternative',
      { collation: { locale: 'en' } },
      customerId,
      'missing',
    ],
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
