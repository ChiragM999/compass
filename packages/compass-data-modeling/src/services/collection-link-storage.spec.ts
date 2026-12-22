import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import {
  CollectionLinkCatalog,
  CollectionLinkService,
  normalizeLinkPath,
} from '@mongodb-js/compass-components';
import {
  createCollectionLinkFileStorage,
  getDiagramCollectionLinks,
} from './collection-link-storage';
import type {
  MongoDBDataModelDescription,
  Relationship,
} from './data-model-storage';

describe('collection link storage', function () {
  let base: string;
  let folder: string;
  beforeEach(async function () {
    base = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-links-'));
    folder = path.join(base, 'CollectionLinks');
  });
  afterEach(async function () {
    await fs.rm(base, { recursive: true, force: true });
  });

  it('loads an empty catalog when the folder is missing', async function () {
    const storage = createCollectionLinkFileStorage(base);
    expect(await storage.readFiles()).to.deep.equal([]);
    expect(await storage.readChoices()).to.deep.equal([]);
  });

  it('does not replace remembered choices that it could not read', async function () {
    const storage = createCollectionLinkFileStorage(base);
    const choice = { from: 'orders', field: 'customerId', to: 'customers' };
    expect(await storage.writeChoices([choice])).to.equal(true);
    expect(await storage.readChoices()).to.deep.equal([choice]);
    const file = path.join(folder, 'remembered-choices.json');
    await fs.writeFile(file, '{ "version": 1, }');
    expect(await storage.writeChoices([])).to.equal(false);
    expect(await fs.readFile(file, 'utf8')).to.equal('{ "version": 1, }');
  });

  it('skips malformed and unreadable files and validates each usable file', async function () {
    await fs.mkdir(folder);
    await Promise.all([
      fs.writeFile(path.join(folder, 'broken.json'), '{'),
      fs.mkdir(path.join(folder, 'unreadable.json')),
      fs.writeFile(
        path.join(folder, 'invalid.json'),
        JSON.stringify({ version: 2, links: [] })
      ),
      fs.writeFile(path.join(folder, 'notes.txt'), 'ignored'),
      fs.writeFile(
        path.join(folder, 'shop.json'),
        JSON.stringify({
          version: 1,
          databases: ['shop'],
          note: 'ignored',
          links: [
            {
              from: 'orders',
              field: 'customerId',
              to: ['customers', 'formerCustomers'],
              unused: true,
            },
          ],
        })
      ),
    ]);
    const files = await createCollectionLinkFileStorage(base).readFiles();
    expect(files).to.deep.equal(
      ['customers', 'formerCustomers'].map((to) => ({
        from: 'orders',
        field: 'customerId',
        to,
        toField: '_id',
        guess: false,
        databases: ['shop'],
      }))
    );
    const catalog = new CollectionLinkCatalog({
      files,
      remembered: [],
      diagrams: [],
    });
    expect(catalog.outgoing('shop', 'orders')).to.have.length(2);
    expect(catalog.outgoing('otherShop', 'orders')).to.have.length(0);
  });

  it('indexes 1,200 paths, normalizes array positions and matches one wildcard key', async function () {
    await fs.mkdir(folder);
    const links = Array.from({ length: 1199 }, (_, index) => ({
      from: 'orders',
      field: `items.0.productId${index}`,
      to: ['products'],
    }));
    links.push({
      from: 'orders',
      field: 'addresses.*.customerId',
      to: ['customers'],
    });
    await fs.writeFile(
      path.join(folder, 'shop.json'),
      JSON.stringify({ version: 1, links })
    );
    const files = await createCollectionLinkFileStorage(base).readFiles();
    const catalog = new CollectionLinkCatalog({
      files,
      remembered: [],
      diagrams: [],
    });
    const fields = catalog.fields('shop', 'orders');
    expect(files).to.have.length(1200);
    expect(normalizeLinkPath('items.8.productId1198')).to.equal(
      'items.productId1198'
    );
    expect(fields?.find('items.productId1198')[0].to).to.equal('products');
    expect(fields?.find('addresses.delivery.customerId')[0].to).to.equal(
      'customers'
    );
    expect(fields?.find('addresses.customerId')).to.deep.equal([]);
    expect(fields?.find('addresses.delivery.work.customerId')).to.deep.equal(
      []
    );
  });

  it('remembers, changes and forgets a choice through the same folder', async function () {
    const disk = createCollectionLinkFileStorage(base);
    const diagram = {
      from: 'orders',
      field: 'customerId',
      to: 'customers',
      toField: '_id',
      guess: false,
    };
    const service = new CollectionLinkService(
      async () => ({
        remembered: await disk.readChoices(),
        files: [],
        diagrams: [diagram],
      }),
      disk.writeChoices
    );
    const target = () =>
      service.getSnapshot()?.outgoing('shop', 'orders')[0]?.to;
    await service.choose('orders', 'customerId', 'guestCustomers');
    expect(target()).to.equal('guestCustomers');
    expect(
      service.getSnapshot()?.outgoing('otherShop', 'orders')[0]?.to
    ).to.equal('guestCustomers');
    await service.choose('orders', 'customerId', 'formerCustomers');
    expect(target()).to.equal('formerCustomers');
    expect(await disk.readChoices()).to.deep.equal([
      { from: 'orders', field: 'customerId', to: 'formerCustomers' },
    ]);
    await service.choose('orders', 'customerId');
    expect(target()).to.equal('customers');
    expect(await disk.readChoices()).to.deep.equal([]);
    expect(await disk.readFiles()).to.deep.equal([]);
  });

  it('uses a remembered choice in place of a matching wildcard guess', async function () {
    const disk = createCollectionLinkFileStorage(base);
    const guess = {
      from: 'orders',
      field: 'addresses.*.customerId',
      to: 'customers',
      toField: '_id',
      guess: true,
    };
    const service = new CollectionLinkService(
      async () => ({
        remembered: await disk.readChoices(),
        files: [guess],
        diagrams: [],
      }),
      disk.writeChoices
    );
    const field = 'addresses.delivery.customerId';
    await service.choose('orders', field, 'guestCustomers');
    const targets = () =>
      service
        .getSnapshot()
        ?.fields('shop', 'orders')
        ?.find(field)
        .map(({ to }) => to);
    expect(targets()).to.deep.equal(['guestCustomers']);
    await service.choose('orders', field);
    expect(targets()).to.deep.equal(['customers']);
  });

  it('uses an inferred relationship after applying diagram edits', async function () {
    const original: Relationship = {
      id: randomUUID(),
      isInferred: true,
      relationship: [
        { ns: 'shop.customers', fields: ['_id'], cardinality: 1 },
        { ns: 'shop.orders', fields: ['oldCustomerId'], cardinality: 100 },
      ],
    };
    const updated: Relationship = {
      ...original,
      relationship: [
        original.relationship[0],
        { ns: 'shop.orders', fields: ['customerId'], cardinality: 100 },
      ],
    };
    const timestamp = new Date().toISOString();
    const diagram: MongoDBDataModelDescription = {
      id: randomUUID(),
      name: 'Shop',
      connectionId: null,
      database: 'shop',
      createdAt: timestamp,
      updatedAt: timestamp,
      edits: [
        {
          type: 'SetModel',
          id: randomUUID(),
          timestamp,
          model: { collections: [], relationships: [original] },
        },
        {
          type: 'UpdateRelationship',
          id: randomUUID(),
          timestamp,
          relationship: updated,
        },
      ],
    };
    expect(await getDiagramCollectionLinks([diagram])).to.deep.equal([
      {
        from: 'orders',
        field: 'customerId',
        to: 'customers',
        toField: '_id',
        guess: false,
        databases: ['shop'],
      },
    ]);
  });
});
