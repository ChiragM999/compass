import React from 'react';
import Sinon from 'sinon';
import { expect } from 'chai';
import { BSONRegExp, Double, Int32, Long, ObjectId, Timestamp } from 'bson';
import type {
  PipelineStorage,
  FavoriteQueryStorage,
} from '@mongodb-js/my-queries-storage/provider';
import {
  type MongoDBInstance,
  type MongoDBInstancesManager,
  TestMongoDBInstanceManager,
} from '@mongodb-js/compass-app-stores/provider';
import { type WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import { getConnectionTitle } from '@mongodb-js/connection-info';
import type { RenderWithConnectionsResult } from '@mongodb-js/testing-library-compass';
import {
  renderWithConnections,
  screen,
  cleanup,
  within,
  waitFor,
  userEvent,
  fireEvent,
} from '@mongodb-js/testing-library-compass';
import { queries, pipelines } from '../test/fixtures';
import { planImport } from './stores/import-saved-items';
import type { BundleItem } from './stores/saved-items-bundle';
import { createBundle, parseBundle } from './stores/saved-items-bundle';
import { WorkspaceTab } from '.';

const ASYNC_TIMEOUT = 5000;

let id = 0;
function getConnection() {
  id += 1;
  return {
    connectionInfo: {
      id: `${id}FOO`,
      connectionOptions: {
        connectionString: `mongodb://localhost:2702${id}`,
      },
    },
    instance: {
      fetchDatabases() {},
      getNamespace() {},
    } as unknown as MongoDBInstance,
  };
}

describe('AggregationsAndQueriesAndUpdatemanyList', function () {
  const sandbox = Sinon.createSandbox();
  const query = {
    _id: '123',
    _name: 'Query',
    _ns: 'bar.foo',
    _dateSaved: new Date(),
    filter: { foo: 'bar' },
    sort: { bar: -1 },
  } as any;
  const updatemany = {
    _id: '5667',
    _name: 'Updatemany',
    _ns: 'bar.baz',
    _dateSaved: new Date(),
    filter: { foo: 'baz' },
    sort: { baz: -1 },
  } as any;
  const aggregation = {
    id: '123',
    name: 'Aggregation',
    namespace: 'foo.bar',
    lastModified: 0,
    pipelineText: `[
  {
    $match: {
      "field": 42
    }
  }
]`,
  } as any;
  let connectionOne: ReturnType<typeof getConnection>;
  let connectionTwo: ReturnType<typeof getConnection>;
  let queryStorage: FavoriteQueryStorage;
  let pipelineStorage: PipelineStorage;
  let instancesManager: MongoDBInstancesManager;
  let workspaces: Sinon.SinonSpiedInstance<WorkspacesService>;
  let connectionsStore: RenderWithConnectionsResult['connectionsStore'];

  const renderPlugin = () => {
    const PluginWithMocks = WorkspaceTab.provider.withMockServices({
      instancesManager,
      favoriteQueryStorageAccess: {
        getStorage() {
          return queryStorage;
        },
      },
      pipelineStorage: {
        getStorage() {
          return pipelineStorage;
        },
      },
      workspaces,
    });
    const result = renderWithConnections(
      <PluginWithMocks>
        <WorkspaceTab.content />
      </PluginWithMocks>,
      {
        connections: [
          connectionOne.connectionInfo,
          connectionTwo.connectionInfo,
        ],
      }
    );
    connectionsStore = result.connectionsStore;
  };

  const selectContextMenuItem = async (
    itemId: string,
    item: 'open-in' | 'rename' | 'copy' | 'delete'
  ) => {
    const queryCard = await waitFor(() => {
      const card = document.querySelector<HTMLElement>(`[data-id="${itemId}"]`);
      if (!card) {
        throw new Error('Query card not yet rendered');
      }
      fireEvent.mouseEnter(card);
      expect(screen.getByTestId('saved-item-actions-show-actions')).to.exist;
      return card;
    });

    await waitFor(
      () => {
        if (!screen.queryByTestId(`saved-item-actions-${item}-action`)) {
          userEvent.click(
            screen.getByTestId('saved-item-actions-show-actions')
          );
        }
        expect(screen.queryByTestId(`saved-item-actions-${item}-action`)).to
          .exist;
      },
      { timeout: ASYNC_TIMEOUT, interval: 500 }
    );

    userEvent.click(screen.getByTestId(`saved-item-actions-${item}-action`));
    return queryCard;
  };

  beforeEach(function () {
    connectionOne = getConnection();
    connectionTwo = getConnection();
    queryStorage = {
      loadAll() {
        return Promise.resolve([]);
      },
      updateAttributes() {},
      async saveQuery() {},
    } as unknown as FavoriteQueryStorage;
    pipelineStorage = {
      loadAll() {
        return Promise.resolve([]);
      },
      updateAttributes() {},
      create() {
        return Promise.resolve(true);
      },
    } as unknown as PipelineStorage;
    instancesManager = new TestMongoDBInstanceManager();
    workspaces = sandbox.spy({
      openCollectionWorkspace() {},
    } as unknown as WorkspacesService);

    sandbox
      .stub(instancesManager, 'getMongoDBInstanceForConnection')
      .callsFake((id) => {
        if (id === connectionOne.connectionInfo.id) {
          return connectionOne.instance;
        } else if (id === connectionTwo.connectionInfo.id) {
          return connectionTwo.instance;
        } else {
          throw new Error('Unexpected id');
        }
      });
  });

  afterEach(function () {
    sandbox.restore();
    cleanup();
    id = 0;
    connectionOne = getConnection();
    connectionTwo = getConnection();
  });

  it('should display no saved items when user has no saved queries/aggregations', async function () {
    renderPlugin();
    expect(await screen.findByText('No saved queries yet.')).to.exist;
  });

  it('should load queries and display them in the list', async function () {
    sandbox.stub(queryStorage, 'loadAll').resolves([query, updatemany]);
    renderPlugin();
    expect(await screen.findByText('Query')).to.exist;
    await waitFor(() => expect(screen.findByText(query._name)).to.exist);
  });

  it('should load aggregations and display them in the list', async function () {
    sandbox.stub(pipelineStorage, 'loadAll').resolves([aggregation]);
    renderPlugin();
    expect(await screen.findByText('Aggregation')).to.exist;
    await waitFor(() => expect(screen.findByText(aggregation.name)).to.exist);
  });

  for (const kind of ['query', 'update', 'aggregation']) {
    it(`names the saved ${kind} in the delete confirmation`, async function () {
      const source = queries[0].query;
      const pipeline = {
        ...pipelines[0].aggregation,
        lastModified: new Date(),
      };
      if (kind === 'aggregation') {
        sandbox.stub(pipelineStorage, 'loadAll').resolves([pipeline]);
      } else {
        sandbox
          .stub(queryStorage, 'loadAll')
          .resolves([
            kind === 'update'
              ? { ...source, update: { $set: { reviewed: true } } }
              : source,
          ]);
      }
      renderPlugin();
      await selectContextMenuItem(
        kind === 'aggregation' ? pipeline.id : source._id,
        'delete'
      );
      const dialog = within(await screen.findByRole('dialog'));
      expect(dialog.getByText(`Are you sure you want to delete your ${kind}?`))
        .to.exist;
      userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    });
  }

  describe('saved items files', function () {
    it('round trips BSON, field order and literal pipeline text without storage metadata', function () {
      const pipelineText = '[\n// {$merge: "backup"},\n{$match: {x: 1}}\n]';
      const source = queries[0];
      const filter = {
        z: Long.fromString('9223372036854775807'),
        a: new ObjectId(),
      };
      const { text } = createBundle([
        {
          ...source,
          query: { ...source.query, _host: 'private.example', filter },
        },
        {
          ...source,
          type: 'aggregation',
          aggregation: {
            id: 'private-id',
            host: 'private.example',
            namespace: 'db.collection',
            name: 'Pipeline',
            pipelineText,
            comments: true,
            autoPreview: true,
          },
        },
      ]);

      expect(text).to.include('"z": 9223372036854776000');
      expect(text).not.to.match(
        /private\.|private-id|_dateSaved|_lastExecuted|autoPreview/
      );
      const [queryCopy, pipelineCopy] = parseBundle(text);
      if (queryCopy.type !== 'query' || pipelineCopy.type !== 'aggregation') {
        throw new Error('Expected a query and a pipeline');
      }
      expect(queryCopy.query.filter).to.deep.equal(filter);
      expect(Object.keys(queryCopy.query.filter ?? {})).to.deep.equal([
        'z',
        'a',
      ]);
      expect(pipelineCopy.pipelineText).to.equal(pipelineText);
    });

    it('imports plain numbers as plain numbers and keeps the other types', function () {
      const filter = {
        total: 5,
        ratio: 5.5,
        since: 1_700_000_000_000,
        long: Long.fromNumber(5),
        double: new Double(5),
        negativeZero: -0,
        at: new Timestamp({ t: 1, i: 2 }),
      };
      const { text } = createBundle([
        { ...queries[0], query: { ...queries[0].query, filter } },
      ]);
      expect(text).to.include('"total": 5,');
      expect(text).to.include('"since": 1700000000000,');
      expect(text).not.to.include('$numberInt');
      const [item] = parseBundle(text);
      if (item.type !== 'query') {
        throw new Error('Expected a query');
      }
      expect(item.query.filter).to.deep.equal(filter);
    });

    it('distinguishes empty, broken, and unrelated files', function () {
      expect(() => parseBundle(' \n ')).to.throw('This file is empty.');
      expect(() => parseBundle('{')).to.throw('This file is not valid JSON.');
      expect(() => parseBundle('{"items": []}')).to.throw(
        'This is not a file of saved queries.'
      );
    });

    it('rejects an unsupported version, oversized file, and invalid records', function () {
      const { text: valid } = createBundle([queries[0]]);
      expect(() =>
        parseBundle(valid.replace('"version": 1', '"version": 2'))
      ).to.throw('This file was made by a newer version.');
      expect(() => parseBundle(' '.repeat(4 * 1024 * 1024 + 1))).to.throw(
        'larger than 4 MB'
      );
      const deep = '['.repeat(65) + '0' + ']'.repeat(65);
      for (const broken of [
        valid.replace(
          /"filter": \{/,
          '"filter": {"n": {"$numberInt": "wrong"},'
        ),
        valid.replace('"type": "query"', '"type": "updatemany"'),
        valid.replace('"skip": 2', '"skip": ' + deep),
      ]) {
        expect(broken).not.to.equal(valid);
        const [item] = parseBundle(broken);
        expect(item).to.include({
          type: 'invalid',
          name: queries[0].name,
          issue: 'Not a valid saved item',
        });
      }
    });

    it('keeps queries that extended JSON alone would change', function () {
      const filter = {
        name: { $regex: '^abc', $options: 'i', $ne: 'abcd' },
        plain: { $regex: 'x' },
        literal: /a.b/s,
        missing: undefined,
      };
      const source = queries[0];
      const { text, skipped } = createBundle([
        { ...source, query: { ...source.query, filter } },
      ]);
      expect(skipped).to.deep.equal([]);
      const [item] = parseBundle(text);
      if (item.type !== 'query') {
        throw new Error('Expected a query');
      }
      expect(item.query.filter).to.deep.equal({
        ...filter,
        literal: new BSONRegExp('a.b', 's'),
        missing: null,
      });
    });

    it('names an item that cannot be exported and exports the others', function () {
      const source = queries[0];
      const { text, count, skipped } = createBundle([
        source,
        {
          ...source,
          name: 'Broken',
          query: { ...source.query, filter: { a: /x/g } },
        },
        { ...source, name: 'n'.repeat(201) },
      ]);
      expect(count).to.equal(1);
      expect(parseBundle(text)).to.have.lengthOf(1);
      expect(skipped).to.deep.equal([
        { name: 'Broken', issue: 'Cannot be stored exactly in a file' },
        {
          name: 'n'.repeat(201),
          issue: 'Name is longer than 200 characters',
        },
      ]);
    });

    it('imports files of earlier builds and skips only their bad items', function () {
      const item = (name: string, query: unknown) => ({
        name,
        type: 'query',
        namespace: 'shop.orders',
        query,
      });
      const items = parseBundle(
        JSON.stringify({
          format: 'compass-saved-items',
          version: 1,
          items: [
            item('canonical', { filter: { a: { $numberInt: '5' } }, skip: 2 }),
            item('plain', { filter: { a: 5, b: 1_700_000_000_000 } }),
            item('relaxed', {
              filter: { at: { $date: '2026-01-02T03:04:05Z' } },
            }),
            item('operator', { filter: { a: { $regex: 'x', $ne: 'y' } } }),
            { type: 'query' },
          ],
        })
      );
      expect(
        items.map((entry) => (entry.type === 'query' ? entry.query : entry))
      ).to.deep.equal([
        { filter: { a: 5 }, skip: 2 },
        { filter: { a: 5, b: 1_700_000_000_000 } },
        { filter: { at: new Date('2026-01-02T03:04:05Z') } },
        {
          type: 'invalid',
          name: 'operator',
          namespace: 'shop.orders',
          issue: 'Not a valid saved item',
        },
        {
          type: 'invalid',
          name: 'Item 5',
          namespace: '',
          issue: 'Not a valid saved item',
        },
      ]);
      expect(
        planImport(items, [], 'skip').map(({ name }) => name)
      ).to.deep.equal(['canonical', 'plain', 'relaxed', null, null]);
    });

    it('checks stage-list syntax without evaluating or modifying the text', function () {
      const source = queries[0];
      const pipelineTexts = [
        '// draft\n[// {$merge: "disabled"},\n{$match: {id: ObjectId("invalid-if-evaluated")}},\n]',
        '[{$match: }]',
        '[42]',
        '[{},,{}]',
        '[{}]; shellFunction()',
        ' '.repeat(1024 * 1024 + 1),
      ];
      const items = parseBundle(
        createBundle(
          pipelineTexts.map((pipelineText, index) => ({
            ...source,
            name: `Pipeline ${index}`,
            type: 'aggregation',
            aggregation: {
              id: `pipeline-${index}`,
              name: `Pipeline ${index}`,
              namespace: 'db.collection',
              pipelineText,
            },
          }))
        ).text
      );
      const preview = planImport(items, [], 'skip');
      expect(preview[0].name).to.equal('Pipeline 0');
      expect(preview[0].item).to.include({ pipelineText: pipelineTexts[0] });
      for (const row of preview.slice(1)) {
        expect(row).to.include({
          name: null,
          issue: 'Invalid pipeline syntax or stage list',
        });
      }
    });

    it('plans 500 repeated names with bounded suffixes and skips overlong names', function () {
      const name = 'n'.repeat(200);
      const [item] = parseBundle(createBundle([{ ...queries[0], name }]).text);
      const rows = planImport(
        Array.from({ length: 500 }, () => item),
        [item],
        'rename'
      );
      expect(new Set(rows.map((row) => row.name)).size).to.equal(500);
      expect(rows[0].name).to.match(/ \(2\)$/);
      expect(rows[499].name).to.match(/ \(501\)$/);
      expect(
        rows.every((row) => row.name !== null && row.name.length <= 200)
      ).to.equal(true);
      const [overlong] = parseBundle(
        createBundle([{ ...queries[0], name }]).text.replace(name, name + 'n')
      );
      expect(planImport([overlong], [], 'skip')[0]).to.include({
        name: null,
        issue: 'Name is longer than 200 characters',
      });
    });

    it('scopes conflicts and reserved names to the namespace and kind', function () {
      const base = { name: 'recent', namespace: 'shop.orders' };
      const orders: BundleItem = {
        ...base,
        type: 'query',
        query: {},
      };
      const customers = { ...orders, namespace: 'shop.customers' };
      const update: BundleItem = {
        ...base,
        type: 'updatemany',
        query: { update: { $set: { reviewed: true } } },
      };
      const existing = [orders, { ...customers, name: 'recent (2)' }];

      expect(
        planImport([orders, customers, update], existing, 'skip').map(
          (row) => row.name
        )
      ).to.deep.equal([null, 'recent', 'recent']);
      expect(
        planImport([orders, customers, update], existing, 'rename').map(
          (row) => row.name
        )
      ).to.deep.equal(['recent (2)', 'recent', 'recent']);
    });

    it('exports a long value without a precision warning', async function () {
      sandbox.stub(queryStorage, 'loadAll').resolves([
        {
          ...queries[0].query,
          filter: { value: Long.fromString('9007199254740993') },
        },
      ]);
      renderPlugin();
      userEvent.click(await screen.findByRole('button', { name: 'Export' }));
      const dialog = within(await screen.findByRole('dialog'));
      expect(
        dialog.queryByText('Contains a number that Compass cannot save exactly')
      ).to.be.null;
      expect(
        dialog
          .getByRole('checkbox', { name: queries[0].name })
          .hasAttribute('disabled')
      ).to.equal(false);
    });

    it('previews conflicts and write operations, then reports partial saves as copies', async function () {
      const writeQuery = sandbox.stub(queryStorage, 'saveQuery').resolves();
      const writePipeline = sandbox
        .stub(pipelineStorage, 'create')
        .resolves(false);
      const source = queries[0];
      const update = { $set: { reviewed: true, total: new Double(1) } };
      sandbox
        .stub(queryStorage, 'loadAll')
        .resolves([{ ...source.query, update }]);
      const { text } = createBundle([
        {
          ...source,
          type: 'updatemany',
          query: { ...source.query, update },
        },
        {
          ...source,
          type: 'updatemany',
          query: { ...source.query, _ns: 'shop.customers', update },
        },
        {
          ...source,
          name: 'Output pipeline',
          type: 'aggregation',
          aggregation: {
            id: 'source-id',
            namespace: 'db.collection',
            name: 'Output pipeline',
            pipelineText: '[{ $out: "backup" }]',
            autoPreview: true,
          },
        },
        {
          ...source,
          name: 'Large number',
          query: {
            ...source.query,
            filter: { value: Long.fromString('9007199254740993') },
          },
        },
        {
          ...source,
          name: 'Broken pipeline',
          type: 'aggregation',
          aggregation: {
            id: 'broken',
            namespace: 'db.collection',
            name: 'Broken pipeline',
            pipelineText: '[1]',
          },
        },
      ]);
      const file = new File([text], 'saved-items.json', {
        type: 'application/json',
      });
      sandbox.stub(file, 'slice').returns(
        Object.assign(new Blob(), {
          text: () => Promise.resolve(text),
        })
      );

      renderPlugin();
      const trigger = await screen.findByRole('button', { name: 'Import' });
      const input = trigger.parentElement?.querySelector('input[type="file"]');
      if (!input) {
        throw new Error('Expected a file selector');
      }
      fireEvent.change(input, { target: { files: [file] } });
      const preview = within(await screen.findByRole('dialog'));
      const rows = within(preview.getByRole('list', { name: 'Saved items' }));
      expect(rows.getByText('Skip, name exists')).to.exist;
      expect(rows.getByText('shop.customers · Update (writes data when run)'))
        .to.exist;
      expect(preview.getByText(/Pipeline \(may write with/)).to.exist;
      expect(preview.queryByText('Number types may change')).to.be.null;
      expect(
        preview.queryByText(
          'Contains a number that Compass cannot save exactly'
        )
      ).to.be.null;
      expect(preview.getByText('Invalid pipeline syntax or stage list')).to
        .exist;
      expect(writeQuery).not.to.have.been.called;
      expect(writePipeline).not.to.have.been.called;

      fireEvent.click(preview.getByRole('checkbox', { name: /Rename copies/ }));
      expect(preview.getByText('New name: spaces in berlin (2)')).to.exist;
      userEvent.click(preview.getByRole('button', { name: 'Import copies' }));

      expect(await screen.findByText('3 saved, 1 skipped, 1 failed.')).to.exist;
      expect(writeQuery).to.have.been.calledThrice;
      expect(writeQuery.thirdCall.args[0].filter).to.deep.equal({
        value: Long.fromString('9007199254740993'),
      });
      expect(writeQuery.firstCall.args).to.have.lengthOf(1);
      expect(writeQuery.firstCall.args[0]._name).to.equal(
        'spaces in berlin (2)'
      );
      expect(writeQuery.secondCall.args[0]).to.include({
        _name: 'spaces in berlin',
        _ns: 'shop.customers',
      });
      expect(writePipeline).to.have.been.calledOnce;
      expect(writePipeline.firstCall.args[0]).to.include({
        autoPreview: false,
      });
      expect(writePipeline.firstCall.args[0].id).not.to.equal('source-id');
      expect(workspaces.openCollectionWorkspace).not.to.have.been.called;
    });
  });

  describe('copy to clipboard', function () {
    it('should copy query to the clipboard', async function () {
      sandbox.stub(queryStorage, 'loadAll').resolves([query, updatemany]);
      renderPlugin();
      expect(await screen.findByText(query._name)).to.exist;

      await selectContextMenuItem(query._id, 'copy');

      expect(await navigator.clipboard.readText()).to.eq(`{
  "collation": null,
  "filter": {
    "foo": "bar"
  },
  "limit": null,
  "project": null,
  "skip": null,
  "sort": {
    "bar": -1
  }
}`);
    });

    it('copies typed numbers plainly unless that would round them', async function () {
      sandbox.stub(queryStorage, 'loadAll').resolves([
        {
          ...queries[0].query,
          filter: {
            total: new Int32(5),
            double: new Double(5),
            long: Long.fromNumber(5),
            big: Long.fromString('9223372036854775807'),
          },
        },
      ]);
      renderPlugin();
      await selectContextMenuItem(queries[0].query._id, 'copy');
      const copied: unknown = JSON.parse(await navigator.clipboard.readText());
      expect(copied)
        .to.have.property('filter')
        .that.deep.equals({
          total: 5,
          double: 5,
          long: 5,
          big: { $numberLong: '9223372036854775807' },
        });
    });

    it('should copy aggregation to the clipboard', async function () {
      sandbox.stub(pipelineStorage, 'loadAll').resolves([aggregation]);
      renderPlugin();
      expect(await screen.findByText(aggregation.name)).to.exist;

      await selectContextMenuItem(aggregation.id, 'copy');

      expect(await navigator.clipboard.readText()).to.eq(`[
  {
    $match: {
      "field": 42
    }
  }
]`);
    });
  });

  context('with fixtures', function () {
    let queryStorageLoadAllStub: Sinon.SinonStub;
    beforeEach(async function () {
      queryStorageLoadAllStub = sandbox
        .stub(queryStorage, 'loadAll')
        .resolves(queries.map((item) => item.query));
      sandbox.stub(pipelineStorage, 'loadAll').resolves(
        pipelines.map((item) => {
          return { ...item.aggregation, lastModified: new Date() };
        })
      );

      renderPlugin();

      // Wait for the items to "load"
      await screen.findByText(queries[0].name);
    });

    it('should filter items by database/collection', function () {
      const { database, collection } = queries[0];

      // select database
      userEvent.click(screen.getByRole('button', { name: 'All databases' }));
      userEvent.click(screen.getByRole('option', { name: database }));

      // select collection
      userEvent.click(screen.getByRole('button', { name: 'All collections' }));
      userEvent.click(screen.getByRole('option', { name: collection }));

      const expectedItems = [...queries, ...pipelines].filter(
        (item) => item.database === database && item.collection === collection
      );

      expectedItems.forEach((item) => {
        expect(screen.getByText(item.name)).to.exist;
      });
    });

    it('should rename an item', async function () {
      const item = queries[0];

      const updatedName = 'the updated name';

      // Post the update we fetch all queries to load the updated query
      sandbox
        .stub(queryStorage, 'updateAttributes')
        .callsFake((id, attributes) => {
          expect(id).to.equal(item.id);
          expect(attributes._name).to.equal(updatedName);
          let updatedQuery: any;
          queryStorageLoadAllStub.resolves(
            queries.map(({ query }) => {
              if (query._id === item.query._id) {
                return (updatedQuery = {
                  ...item.query,
                  _name: updatedName,
                });
              }
              return query;
            })
          );
          return Promise.resolve(updatedQuery);
        });

      await selectContextMenuItem(item.id, 'rename');

      const modal = await screen.findByTestId('edit-item-modal');

      const title = new RegExp('rename query', 'i');
      expect(await within(modal).findByText(title), 'show title').to.exist;

      const nameInput = within(modal).getByRole('textbox', {
        name: /name/i,
      });

      expect(nameInput, 'show name input').to.exist;
      expect(nameInput, 'input with item name').to.have.property(
        'value',
        item.name
      );

      expect(
        within(modal)
          .getByRole<HTMLButtonElement>('button', {
            name: /update/i,
          })
          .getAttribute('aria-disabled'),
        'submit button is disabled when user has not changed field value'
      ).to.equal('true');

      userEvent.clear(nameInput);
      expect(
        within(modal)
          .getByRole<HTMLButtonElement>('button', {
            name: /update/i,
          })
          .getAttribute('aria-disabled'),
        'submit button is disabled when field value is empty'
      ).to.equal('true');

      userEvent.type(nameInput, updatedName);
      userEvent.click(
        within(modal).getByRole<HTMLButtonElement>('button', {
          name: /update/i,
        })
      );

      await waitFor(() => {
        expect(screen.queryByText(item.name)).to.not.exist;
        expect(screen.getByText(updatedName)).to.exist;
      });
    });

    it('should not update an item if rename was not confirmed', async function () {
      const item = queries[0];
      await selectContextMenuItem(item.id, 'rename');

      const modal = await screen.findByTestId('edit-item-modal');

      userEvent.click(await within(modal).findByText('Cancel'), undefined, {
        skipPointerEventsCheck: true,
      });

      expect(screen.queryByText(item.name)).to.exist;
    });
  });

  context('with possible multiple connections', function () {
    const renderPluginWithWait = async () => {
      renderPlugin();
      await screen.findByText(query._name);
    };

    const selectCardForItem = (itemId: string) => {
      const queryCard = document.querySelector<HTMLElement>(
        `[data-id="${itemId}"]`
      );
      if (!queryCard) {
        throw new Error('Query card not yet rendered');
      }
      userEvent.click(queryCard);
      return queryCard;
    };

    const selectDropdownOption = async (
      selectDataTestId: string,
      value: string
    ) => {
      const selectBtn = screen.getByTestId(selectDataTestId);
      userEvent.click(selectBtn);
      await waitFor(() => {
        expect(screen.getByLabelText(new RegExp(value, 'i'))).to.exist;
      });

      userEvent.click(screen.getByLabelText(new RegExp(value, 'i')));

      await waitFor(() => {
        expect(() => screen.getByLabelText(new RegExp(value, 'i'))).to.throw();
      });
    };

    const mockedInstanceWithDatabaseAndCollection = (prefix: string) => {
      const dummyDbModel = {
        fetchCollections() {},
        collections: [{ name: `${prefix}-dummy-coll` }],
      };

      const databases = [{ name: `${prefix}-dummy-db` }];
      Object.defineProperty(databases, 'get', {
        value: () => {
          return dummyDbModel;
        },
        enumerable: false,
      });

      return {
        fetchDatabases() {},
        getNamespace() {},
        databases,
      } as unknown as MongoDBInstance;
    };

    beforeEach(function () {
      sandbox.stub(queryStorage, 'loadAll').resolves([query, updatemany]);
    });

    context('when not connected to any connection', function () {
      context('and clicked on a saved item', function () {
        it('should show not connected modal', async function () {
          await renderPluginWithWait();
          selectCardForItem(query._id);
          await waitFor(() => {
            expect(screen.getByTestId('no-active-connection-modal')).to.exist;
          });
        });
      });

      context(
        'and trying to open the query using context menu "Open in"',
        function () {
          it('should show not connected modal', async function () {
            await renderPluginWithWait();
            await selectContextMenuItem(query._id, 'open-in');
            await waitFor(() => {
              expect(screen.getByTestId('no-active-connection-modal')).to.exist;
            });
          });
        }
      );
    });

    context('when connected to just one connection', function () {
      context('and clicked on a saved item', function () {
        it('should open the query right away if the namespace exist in the current connection', async function () {
          sandbox
            .stub(connectionOne.instance, 'getNamespace')
            .resolves({} as any);

          await renderPluginWithWait();
          await connectionsStore.actions.connect(connectionOne.connectionInfo);

          selectCardForItem(query._id);
          await waitFor(() => {
            expect(
              workspaces.openCollectionWorkspace
            ).to.be.calledOnceWithExactly(
              `${connectionOne.connectionInfo.id}`,
              `${query._ns}`,
              {
                initialAggregation: undefined,
                initialQuery: query,
                newTab: true,
              }
            );
          });
        });

        context(
          'and namespace does not exist in the current connection',
          function () {
            it('should open the namespace not found modal and allow opening query from right within the modal', async function () {
              const queryStorageUpdateSpy = sandbox.spy(
                queryStorage,
                'updateAttributes'
              );
              connectionOne.instance =
                mockedInstanceWithDatabaseAndCollection('connection-one');
              await renderPluginWithWait();
              await connectionsStore.actions.connect(
                connectionOne.connectionInfo
              );
              selectCardForItem(query._id);
              await waitFor(() => {
                expect(screen.getByTestId('open-item-modal')).to.exist;
              });

              expect(screen.getByText('Select a Namespace')).to.exist;
              expect(screen.getByTestId('description')).to.exist;
              // connection is already selected because there is only one
              expect(screen.queryByTestId('connection-select-field')).to.not
                .exist;
              expect(screen.getByTestId('database-select-field')).to.exist;
              expect(screen.getByTestId('collection-select-field')).to.exist;

              // Selecting items to run the query
              await selectDropdownOption(
                'database-select',
                'connection-one-dummy-db'
              );
              await selectDropdownOption(
                'collection-select',
                'connection-one-dummy-coll'
              );
              screen
                .getByRole('checkbox', {
                  name: 'Update this query with the newly selected namespace',
                })
                .click();

              userEvent.click(
                screen.getByRole('button', { name: 'Run Query' })
              );
              await waitFor(() => {
                expect(
                  workspaces.openCollectionWorkspace
                ).to.be.calledOnceWithExactly(
                  `${connectionOne.connectionInfo.id}`,
                  'connection-one-dummy-db.connection-one-dummy-coll',
                  {
                    initialAggregation: undefined,
                    initialQuery: query,
                    newTab: true,
                  }
                );
              });
              expect(queryStorageUpdateSpy).to.be.calledOnceWithExactly(
                query._id,
                { _ns: 'connection-one-dummy-db.connection-one-dummy-coll' }
              );
            });
          }
        );
      });

      context(
        'and trying to open the query using context menu "Open in"',
        function () {
          it('should open the select namespace modal and allow running query right from the modal', async function () {
            const queryStorageUpdateSpy = sandbox.spy(
              queryStorage,
              'updateAttributes'
            );
            connectionOne.instance =
              mockedInstanceWithDatabaseAndCollection('connection-one');
            await renderPluginWithWait();
            await connectionsStore.actions.connect(
              connectionOne.connectionInfo
            );
            await selectContextMenuItem(query._id, 'open-in');

            await waitFor(() => {
              expect(screen.getByTestId('open-item-modal')).to.exist;
            });

            // Modal content expectations
            expect(screen.getByText('Select a Namespace')).to.exist;
            // We don't show description in this modal
            expect(() => screen.getByTestId('description')).to.throw();
            // connection is already selected because there is only one
            expect(screen.queryByTestId('connection-select-field')).to.not
              .exist;
            expect(screen.getByTestId('database-select-field')).to.exist;
            expect(screen.getByTestId('collection-select-field')).to.exist;

            // Now selecting items to run the query
            await selectDropdownOption(
              'database-select',
              'connection-one-dummy-db'
            );
            await selectDropdownOption(
              'collection-select',
              'connection-one-dummy-coll'
            );
            screen
              .getByRole('checkbox', {
                name: 'Update this query with the newly selected namespace',
              })
              .click();

            userEvent.click(screen.getByRole('button', { name: 'Run Query' }));
            await waitFor(() => {
              expect(
                workspaces.openCollectionWorkspace
              ).to.be.calledOnceWithExactly(
                `${connectionOne.connectionInfo.id}`,
                'connection-one-dummy-db.connection-one-dummy-coll',
                {
                  initialAggregation: undefined,
                  initialQuery: query,
                  newTab: true,
                }
              );
            });
            expect(queryStorageUpdateSpy).to.be.calledOnceWithExactly(
              query._id,
              { _ns: 'connection-one-dummy-db.connection-one-dummy-coll' }
            );
          });
        }
      );
    });

    context('when connected to multiple connections', function () {
      context('and clicked on a saved item', function () {
        it('should open the query right away if the namespace exists in only one of the active connections', async function () {
          sandbox
            .stub(connectionTwo.instance, 'getNamespace')
            .resolves({} as any);
          await renderPluginWithWait();
          await connectionsStore.actions.connect(connectionOne.connectionInfo);
          await connectionsStore.actions.connect(connectionTwo.connectionInfo);
          selectCardForItem(query._id);

          await waitFor(() => {
            expect(
              workspaces.openCollectionWorkspace
            ).to.be.calledOnceWithExactly(
              `${connectionTwo.connectionInfo.id}`,
              query._ns,
              {
                initialAggregation: undefined,
                initialQuery: query,
                newTab: true,
              }
            );
          });
        });

        context(
          'and namespace exists in multiple active connections',
          function () {
            it('should open connection select modal and allow running query right from the modal', async function () {
              sandbox
                .stub(connectionOne.instance, 'getNamespace')
                .resolves({} as any);
              sandbox
                .stub(connectionTwo.instance, 'getNamespace')
                .resolves({} as any);
              await renderPluginWithWait();
              await connectionsStore.actions.connect(
                connectionOne.connectionInfo
              );
              await connectionsStore.actions.connect(
                connectionTwo.connectionInfo
              );
              selectCardForItem(query._id);

              await waitFor(() => {
                expect(screen.getByTestId('select-connection-modal')).to.exist;
              });

              // Modal content expectations
              expect(screen.getByText('Select a Connection')).to.exist;
              expect(
                screen.getByTestId(
                  `connection-item-${connectionOne.connectionInfo.id}`
                )
              ).to.exist;
              expect(
                screen.getByTestId(
                  `connection-item-${connectionTwo.connectionInfo.id}`
                )
              ).to.exist;

              // Now selecting a connection to open the query in
              userEvent.click(
                screen.getByTestId(
                  `connection-item-${connectionTwo.connectionInfo.id}`
                )
              );

              userEvent.click(
                screen.getByRole('button', { name: 'Run Query' })
              );
              await waitFor(() => {
                expect(
                  workspaces.openCollectionWorkspace
                ).to.be.calledOnceWithExactly(
                  `${connectionTwo.connectionInfo.id}`,
                  query._ns,
                  {
                    initialAggregation: undefined,
                    initialQuery: query,
                    newTab: true,
                  }
                );
              });
            });
          }
        );

        context(
          'and namespace does not exist in any of the active connections',
          function () {
            it('should open select connection and namespace modal and allow running query right from the modal', async function () {
              const queryStorageUpdateSpy = sandbox.spy(
                queryStorage,
                'updateAttributes'
              );
              connectionTwo.instance =
                mockedInstanceWithDatabaseAndCollection('connection-two');
              await renderPluginWithWait();
              await connectionsStore.actions.connect(
                connectionOne.connectionInfo
              );
              await connectionsStore.actions.connect(
                connectionTwo.connectionInfo
              );
              selectCardForItem(query._id);

              await waitFor(() => {
                expect(screen.getByTestId('open-item-modal')).to.exist;
              });

              // Modal content expectations
              expect(screen.getByText('Select a Connection and Namespace')).to
                .exist;
              const descriptionElement = screen.getByTestId('description');
              expect(descriptionElement).to.exist;
              expect(descriptionElement.textContent).to.include(
                'The namespace bar.foo for the saved query Query doesn’t exist in any of the active connections.'
              );
              expect(screen.getByTestId('connection-select-field')).to.exist;
              expect(screen.getByTestId('database-select-field')).to.exist;
              expect(screen.getByTestId('collection-select-field')).to.exist;

              // Now selecting the items to run the query
              await selectDropdownOption(
                'connection-select',
                getConnectionTitle(connectionTwo.connectionInfo)
              );
              await selectDropdownOption(
                'database-select',
                'connection-two-dummy-db'
              );
              await selectDropdownOption(
                'collection-select',
                'connection-two-dummy-coll'
              );
              screen
                .getByRole('checkbox', {
                  name: 'Update this query with the newly selected namespace',
                })
                .click();

              userEvent.click(
                screen.getByRole('button', { name: 'Run Query' })
              );
              await waitFor(() => {
                expect(
                  workspaces.openCollectionWorkspace
                ).to.be.calledOnceWithExactly(
                  `${connectionTwo.connectionInfo.id}`,
                  'connection-two-dummy-db.connection-two-dummy-coll',
                  {
                    initialAggregation: undefined,
                    initialQuery: query,
                    newTab: true,
                  }
                );
              });
              expect(queryStorageUpdateSpy).to.be.calledOnceWithExactly(
                query._id,
                { _ns: 'connection-two-dummy-db.connection-two-dummy-coll' }
              );
            });
          }
        );
      });
    });
  });
});
