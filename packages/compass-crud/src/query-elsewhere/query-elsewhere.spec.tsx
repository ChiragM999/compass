import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import { Double, Int32, Long, ObjectId } from 'bson';
import {
  act,
  createDefaultConnectionInfo,
  fireEvent,
  renderWithActiveConnection,
  screen,
  userEvent,
  waitFor,
  within,
} from '@mongodb-js/testing-library-compass';
import { TestMongoDBInstanceManager } from '@mongodb-js/compass-app-stores/provider';
import { forgetLastTargets } from './store';
import { formatQuery } from './modal';
import { QueryElsewherePlugin, type OpenQueryElsewhereEvent } from '.';

function createConnection(name: string) {
  return {
    ...createDefaultConnectionInfo(),
    id: name,
    connectionOptions: { connectionString: `mongodb://${name}.example` },
    favorite: { name },
  };
}

const prod = createConnection('shop-prod');
const stage = createConnection('shop-stage');
const local = createConnection('shop-test');

class Instances extends TestMongoDBInstanceManager {
  private readonly byId = new Map<
    string,
    ReturnType<TestMongoDBInstanceManager['getMongoDBInstanceForConnection']>
  >();
  getMongoDBInstanceForConnection(id = '') {
    const instance =
      this.byId.get(id) ??
      new TestMongoDBInstanceManager({
        _id: id,
      }).getMongoDBInstanceForConnection();
    this.byId.set(id, instance);
    return instance;
  }
}

const unusedWorkspaces = {
  getActiveWorkspace: () => null,
  openMyQueriesWorkspace: sinon.stub(),
  openDataModelingWorkspace: sinon.stub(),
  openShellWorkspace: sinon.stub(),
  openDatabasesWorkspace: sinon.stub(),
  openPerformanceWorkspace: sinon.stub(),
  openCollectionsWorkspace: sinon.stub(),
  openCollectionWorkspaceSubtab: sinon.stub(),
  openEditViewWorkspace: sinon.stub(),
};

type Namespaces = Record<string, Record<string, string[]>>;

const everywhere: Namespaces = {
  'shop-prod': { shop: ['orders', 'invoices'] },
  'shop-stage': { shop: ['orders', 'customers'], audit: ['events'] },
  'shop-test': { shop: ['orders', 'customers'] },
};

describe('Open query in another connection', function () {
  const listDatabases = sinon.stub();
  const listCollections = sinon.stub();
  const openCollectionWorkspace = sinon.spy();

  beforeEach(function () {
    forgetLastTargets();
    openCollectionWorkspace.resetHistory();
    for (const stub of [listDatabases, listCollections]) stub.reset();
    listDatabases.callsFake((connection: string) =>
      Promise.resolve(
        Object.keys(everywhere[connection] ?? {}).map((name) => ({
          _id: name,
          name,
        }))
      )
    );
    listCollections.callsFake((connection: string, database: string) =>
      Promise.resolve(
        everywhere[connection][database].map((name) => ({
          _id: `${database}.${name}`,
          name,
          type: 'collection',
        }))
      )
    );
  });

  async function setup(connected = [stage, local], source = prod) {
    const Plugin = QueryElsewherePlugin.withMockServices({
      instancesManager: new Instances(),
      workspaces: { ...unusedWorkspaces, openCollectionWorkspace },
    });
    const result = await renderWithActiveConnection(
      <Plugin namespace="shop.orders" />,
      source,
      {
        connections: [
          ...new Map(
            [prod, stage, local, ...connected].map((info) => [info.id, info])
          ).values(),
        ].filter(({ id }) => id !== source.id),
        connectFn: ({ connectionString }) => {
          const connection = new URL(connectionString).hostname.split('.')[0];
          return {
            listDatabases: () => listDatabases(connection),
            listCollections: (database: string) =>
              listCollections(connection, database),
          };
        },
      }
    );
    for (const info of connected) {
      await act(() => result.connectionsStore.actions.connect(info));
    }
    return {
      ...result,
      open: (event: OpenQueryElsewhereEvent = { query: {} }) => {
        act(() => {
          result.localAppRegistry.emit('open-query-elsewhere', event);
        });
      },
    };
  }

  const getRadio = (id: string) =>
    within(screen.getByTestId('target-connections')).getByRole('radio', {
      name: new RegExp(id),
    });
  const getSubmit = () => screen.getByTestId('submit-button');
  const getInput = (name: string) =>
    screen.getByLabelText<HTMLInputElement>(name, { selector: 'input' });
  const waitUntilReady = () =>
    waitFor(
      () => {
        expect(getSubmit()).to.have.attribute('aria-disabled', 'false');
        // What will be opened has to be visible too
        expect(getInput('Database').value).to.not.equal('');
        expect(getInput('Collection').value).to.not.equal('');
      },
      { timeout: 5_000 }
    );

  it('renders nothing and asks no server before it is used', async function () {
    await setup();
    expect(screen.queryByTestId('query-elsewhere-modal')).to.not.exist;
    expect(listDatabases).to.not.have.been.called;
  });

  it('opens the same collection beside, with the exact query and nothing before', async function () {
    const { open } = await setup();
    const id = new ObjectId();
    const filter = {
      customerId: id,
      big: Long.fromString('9007199254740993'),
      price: new Double(1),
      count: new Int32(1),
      at: new Date(0),
    };
    open({ query: { filter, sort: { at: -1 }, limit: 20, skip: 0 } });
    await waitUntilReady();

    expect(getRadio('shop-stage')).to.have.property('checked', true);
    expect(document.activeElement).to.equal(getRadio('shop-stage'));
    expect(getInput('Database')).to.have.property('value', 'shop');
    expect(getInput('Collection')).to.have.property('value', 'orders');
    expect(screen.queryByText(/Not taken along/)).to.not.exist;
    expect(openCollectionWorkspace).to.not.have.been.called;
    // Only the chosen server was asked
    expect(listDatabases.args).to.deep.equal([['shop-stage']]);
    expect(listCollections.args).to.deep.equal([['shop-stage', 'shop']]);

    userEvent.click(getSubmit());
    expect(openCollectionWorkspace).to.have.been.calledOnce;
    const [connectionId, namespace, options] =
      openCollectionWorkspace.firstCall.args;
    expect(connectionId).to.equal('shop-stage');
    expect(namespace).to.equal('shop.orders');
    expect(options).to.have.all.keys(
      'initialQuery',
      'applyInitialQuery',
      'newTab',
      'splitView'
    );
    expect(options).to.include({
      applyInitialQuery: true,
      newTab: true,
      splitView: true,
    });
    expect(options.initialQuery).to.deep.equal({
      filter,
      sort: { at: -1 },
      limit: 20,
    });
    for (const [name, value] of Object.entries(filter)) {
      expect(options.initialQuery.filter[name]).to.equal(value);
    }
  });

  it('never takes update and hint along', async function () {
    const { open } = await setup();
    const query = {
      filter: { a: 1 },
      update: { $set: { a: 2 } },
      hint: { a: 1 },
    };
    open({ query, droppedHint: true });
    await waitUntilReady();
    expect(screen.getByText(/Not taken along: hint/)).to.exist;
    userEvent.click(getSubmit());
    expect(
      openCollectionWorkspace.firstCall.args[2].initialQuery
    ).to.deep.equal({ filter: { a: 1 } });
  });

  it('asks for a collection when the name does not exist there', async function () {
    listCollections
      .withArgs('shop-stage', 'shop')
      .resolves([{ _id: 'shop.customers', name: 'customers' }]);
    const { open } = await setup();
    open();
    await screen.findByText(/^No collection orders\./);
    await waitFor(() =>
      expect(getInput('Database')).to.have.property('value', 'shop')
    );
    expect(getInput('Collection')).to.have.property('value', '');
    expect(getSubmit()).to.have.attribute('aria-disabled', 'true');

    userEvent.click(getInput('Collection'));
    userEvent.click(await screen.findByRole('option', { name: 'customers' }));
    await waitUntilReady();
    userEvent.click(getSubmit());
    expect(openCollectionWorkspace.firstCall.args.slice(0, 2)).to.deep.equal([
      'shop-stage',
      'shop.customers',
    ]);
  });

  it('does not submit with Enter from a name field or with a held Enter', async function () {
    const { open } = await setup();
    open();
    await waitUntilReady();
    expect(
      fireEvent.keyDown(getInput('Collection'), { key: 'Enter' })
    ).to.equal(false);
    const radio = getRadio('shop-stage');
    expect(fireEvent.keyDown(radio, { key: 'Enter', repeat: true })).to.equal(
      false
    );
    expect(fireEvent.keyDown(radio, { key: 'Enter' })).to.equal(true);
  });

  const isPrevented = (element: Element, key: string) =>
    !fireEvent.keyDown(element, { key });

  it('jumps to a connection by its first letters', async function () {
    const { open } = await setup([stage, local]);
    open();
    await waitUntilReady();
    const press = (keys: string) => {
      for (const key of keys) {
        fireEvent.keyDown(document.activeElement ?? document.body, { key });
      }
    };
    press('shop-t');
    expect(getRadio('shop-test')).to.have.property('checked', true);
    expect(document.activeElement).to.equal(getRadio('shop-test'));
    await waitUntilReady();
    expect(openCollectionWorkspace).to.not.have.been.called;
  });

  it('goes to the next name with the same letter', async function () {
    const { open } = await setup([stage, local]);
    open();
    await waitUntilReady();
    fireEvent.keyDown(getRadio('shop-stage'), { key: 's' });
    expect(getRadio('shop-test')).to.have.property('checked', true);
    fireEvent.keyDown(getRadio('shop-test'), { key: 's' });
    expect(getRadio('shop-prod')).to.have.property('checked', true);
    await waitUntilReady();
  });

  it('searches long lists, keeps the chosen row and does not run with Enter', async function () {
    const more = Array.from({ length: 6 }, (_, index) =>
      createConnection(`extra-${index}`)
    );
    const { open } = await setup([stage, local, ...more]);
    open({ query: {}, namespace: 'shop.orders' });
    await waitUntilReady();
    const search = screen.getByRole('textbox', { name: 'Search connections' });
    userEvent.type(search, 'STAGE');
    expect(screen.getAllByRole('radio')).to.have.length(2);
    expect(getRadio('shop-prod')).to.have.property('checked', true);

    expect(isPrevented(search, 'Enter')).to.equal(true);
    expect(getRadio('shop-stage')).to.have.property('checked', true);
    expect(document.activeElement).to.equal(getRadio('shop-stage'));
    expect(openCollectionWorkspace).to.not.have.been.called;
    await waitUntilReady();

    userEvent.type(search, 'xx');
    expect(screen.getByText('No connection found')).to.exist;
    expect(screen.getAllByRole('radio')).to.have.length(1);
    // Escape clears the text first, only then it closes the dialog
    expect(isPrevented(search, 'Escape')).to.equal(true);
    expect(search).to.have.property('value', '');
    expect(isPrevented(search, 'Escape')).to.equal(false);

    userEvent.type(search, 'stage');
    userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    open({ query: {}, namespace: 'shop.orders' });
    expect(
      screen.getByRole('textbox', { name: 'Search connections' })
    ).to.have.property('value', '');
    await waitUntilReady();
  });

  it('has no search field for a short list', async function () {
    const { open } = await setup();
    open();
    await waitUntilReady();
    expect(screen.queryByTestId('query-elsewhere-search')).to.not.exist;
  });

  it('closes only the menu of a name field with Escape', async function () {
    const { open } = await setup();
    open();
    await waitUntilReady();
    const input = getInput('Collection');
    userEvent.click(input);
    await screen.findByRole('option', { name: 'customers' });
    expect(isPrevented(input, 'Escape')).to.equal(true);
    await waitFor(() => expect(screen.queryByRole('option')).to.not.exist);
    expect(isPrevented(input, 'Escape')).to.equal(false);
  });

  it('lists connected connections only and says when there is no other', async function () {
    const { open } = await setup([]);
    open();
    await waitUntilReady();
    expect(screen.getAllByRole('radio')).to.have.length(1);
    expect(screen.getByText('you are here')).to.exist;
    expect(screen.getByText(/Nothing else is connected/)).to.exist;
  });

  it('starts on the target used last, also when that was the connection of the tab', async function () {
    const { open, connectionsStore } = await setup();
    async function openAndRunOn(id: string) {
      userEvent.click(getRadio(id));
      await waitUntilReady();
      userEvent.click(getSubmit());
      expect(openCollectionWorkspace.lastCall.args[0]).to.equal(id);
      open();
      await waitUntilReady();
      expect(getRadio(id)).to.have.property('checked', true);
    }
    open();
    await waitUntilReady();
    expect(getRadio('shop-stage')).to.have.property('checked', true);
    await openAndRunOn('shop-prod');
    await openAndRunOn('shop-test');

    userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {
      await connectionsStore.actions.disconnect('shop-test');
    });
    open();
    await waitUntilReady();
    expect(getRadio('shop-stage')).to.have.property('checked', true);
  });

  it('remembers the target for each source connection', async function () {
    const fromProd = await setup();
    fromProd.open();
    await waitUntilReady();
    userEvent.click(getRadio('shop-test'));
    await waitUntilReady();
    userEvent.click(getSubmit());
    fromProd.unmount();

    // Nothing was chosen here yet: back to where this connection was opened from
    const fromTest = await setup([stage, prod], local);
    fromTest.open();
    await waitUntilReady();
    expect(getRadio('shop-prod')).to.have.property('checked', true);
    userEvent.click(getRadio('shop-stage'));
    await waitUntilReady();
    userEvent.click(getSubmit());
    fromTest.open();
    await waitUntilReady();
    expect(getRadio('shop-stage')).to.have.property('checked', true);
    fromTest.unmount();

    const again = await setup();
    again.open();
    await waitUntilReady();
    expect(getRadio('shop-test')).to.have.property('checked', true);
  });

  it('remembers a database with another name on the target', async function () {
    const { open } = await setup();
    open();
    await waitUntilReady();
    userEvent.click(getInput('Database'));
    userEvent.click(await screen.findByRole('option', { name: 'audit' }));
    await screen.findByText(/^No collection orders\./);
    userEvent.click(getInput('Collection'));
    userEvent.click(await screen.findByRole('option', { name: 'events' }));
    await waitUntilReady();
    userEvent.click(getSubmit());
    expect(openCollectionWorkspace.lastCall.args[1]).to.equal('audit.events');

    open();
    await waitFor(() =>
      expect(getInput('Database')).to.have.property('value', 'audit')
    );
    // Other connections still start on the name of this tab
    userEvent.click(getRadio('shop-test'));
    await waitUntilReady();
    expect(getInput('Database')).to.have.property('value', 'shop');
  });

  it('starts on this connection for a query of another collection', async function () {
    const { open } = await setup();
    open({ query: {}, namespace: 'shop.invoices' });
    await waitUntilReady();
    expect(getRadio('shop-prod')).to.have.property('checked', true);
    expect(getInput('Collection')).to.have.property('value', 'invoices');
  });

  it('drops late names of a connection that is not selected any more', async function () {
    let answer: (names: unknown[]) => void = () => undefined;
    const { open } = await setup();
    listCollections.withArgs('shop-stage', 'shop').returns(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    open();
    await waitFor(() => expect(listCollections).to.have.been.calledOnce);
    userEvent.click(getRadio('shop-test'));
    await waitUntilReady();
    await act(async () => {
      answer([]);
      await Promise.resolve();
    });
    expect(getInput('Collection')).to.have.property('value', 'orders');
    expect(getSubmit()).to.have.attribute('aria-disabled', 'false');
  });

  for (const [change, leave] of [
    [
      'closing',
      () => userEvent.click(screen.getByRole('button', { name: 'Cancel' })),
    ],
    ['another connection', () => userEvent.click(getRadio('shop-test'))],
    [
      'losing the connection',
      (disconnect: () => void) => act(() => disconnect()),
    ],
  ] as const) {
    it(`asks for no collections when the databases arrive after ${change}`, async function () {
      let answer: (names: unknown[]) => void = () => undefined;
      listDatabases.withArgs('shop-stage').returns(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
      const { open, connectionsStore } = await setup();
      open();
      await waitFor(() =>
        expect(listDatabases).to.have.been.calledWith('shop-stage')
      );
      leave(() => void connectionsStore.actions.disconnect('shop-stage'));
      await act(async () => {
        answer([{ _id: 'shop', name: 'shop' }]);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(listCollections).to.not.have.been.calledWith('shop-stage');
      expect(screen.queryByText(/Could not load/)).to.not.exist;
    });
  }

  it('gives up after the time limit and starts nothing with the late answer', async function () {
    let answer: (names: unknown[]) => void = () => undefined;
    listDatabases.withArgs('shop-stage').returns(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    const { open } = await setup();
    const clock = sinon.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    });
    try {
      open();
      await act(async () => {
        await clock.tickAsync(15_000);
      });
    } finally {
      clock.restore();
    }
    expect((await screen.findByRole('alert')).textContent).to.contain(
      'The server did not answer in time.'
    );
    await act(async () => {
      answer([{ _id: 'shop', name: 'shop' }]);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(listCollections).to.not.have.been.called;
    expect(getSubmit()).to.have.attribute('aria-disabled', 'true');
  });

  it('shows an error and tries again', async function () {
    listDatabases.onFirstCall().rejects(new Error('not authorized'));
    const { open } = await setup([stage]);
    open();
    expect((await screen.findByRole('alert')).textContent).to.contain(
      'Could not load the databases. not authorized'
    );
    expect(getSubmit()).to.have.attribute('aria-disabled', 'true');
    userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitUntilReady();
  });

  it('never runs on a connection that was lost while the dialog is open', async function () {
    const { open, connectionsStore } = await setup();
    open();
    await waitUntilReady();
    await act(async () => {
      await connectionsStore.actions.disconnect('shop-stage');
    });
    await screen.findByText('not connected');
    expect(screen.getByRole('alert').textContent).to.equal(
      'shop-stage is not connected.'
    );
    expect(getRadio('shop-stage')).to.have.attribute('aria-disabled', 'true');
    // It does not jump to another connection
    expect(getRadio('shop-stage')).to.have.property('checked', true);
    expect(getSubmit()).to.have.attribute('aria-disabled', 'true');
    expect(openCollectionWorkspace).to.not.have.been.called;
  });

  it('closes without opening anything', async function () {
    const { open } = await setup();
    open();
    await waitUntilReady();
    userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).to.not.exist);
    expect(openCollectionWorkspace).to.not.have.been.called;
  });

  it('shows the whole filter and every option apart from it', async function () {
    const { open } = await setup();
    const ids = Array.from({ length: 1_000 }, () => new ObjectId());
    open({
      query: {
        filter: { _id: { $in: ids }, status: 'last condition' },
        project: { a: 1 },
        sort: { at: -1 },
        limit: 20,
        maxTimeMS: 5_000,
      },
    });
    const filter = screen.getByTestId('query-elsewhere-filter').textContent;
    for (const id of ids) expect(filter).to.include(id.toHexString());
    expect(filter).to.include('status: "last condition"');
    const options = screen.getByTestId('query-elsewhere-options');
    expect(
      within(options)
        .getAllByRole('definition')
        .map(({ textContent }) => textContent)
    ).to.deep.equal(['{ a: 1 }', '{ at: -1 }', '20', '5000']);
    expect(
      within(options)
        .getAllByRole('term')
        .map(({ textContent }) => textContent)
    ).to.deep.equal(['project', 'sort', 'limit', 'maxTimeMS']);
    await waitUntilReady();
  });

  it('formats an empty query and exact types', function () {
    expect(formatQuery({ filter: {} })).to.deep.equal({
      filter: '{}',
      options: [],
    });
    expect(
      formatQuery({ filter: { _id: new ObjectId('65a1b2c3d4e5f60718293a4b') } })
        .filter
    ).to.equal('{ _id: ObjectId("65a1b2c3d4e5f60718293a4b") }');
  });
});
