import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { expect } from 'chai';
import {
  BSON,
  BSONRegExp,
  Decimal128,
  Double,
  EJSON,
  Int32,
  Long,
  ObjectId,
  UUID,
} from 'bson';
import {
  MAX_QUERY_HISTORY_TOTAL_BYTES,
  MAX_RECENT_QUERY_BYTES,
  QueryHistoryFiles,
} from '@mongodb-js/compass-user-data';
import Sinon from 'sinon';
import { recentQueries, favoriteQueries } from '../test/fixtures/index';
import { FavoriteQuerySchema, RecentQuerySchema } from './query-storage-schema';
import { QueryTooLargeError } from './query-too-large-error';
import { createQueryHistory, encodeQueryHistory } from './query-history';
import {
  createElectronRecentQueryStorage,
  createElectronFavoriteQueryStorage,
} from './storage-factories';

const queries = [
  {
    filter: {},
    _id: new UUID().toString(),
    _lastExecuted: new Date(),
    _ns: 'airbnb.listings',
  },
  {
    filter: { name: 1 },
    project: { _id: 1 },
    _id: new UUID().toString(),
    _lastExecuted: new Date(),
    _ns: 'airbnb.listings',
  },
];

const maxAllowedRecentQueries = 30;

describe('CompassRecentQueryStorage', function () {
  let queryHistoryStorage: ReturnType<typeof createElectronRecentQueryStorage>;

  let tmpDir: string;
  beforeEach(async function () {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'query-storage-tests'));
    queryHistoryStorage = createElectronRecentQueryStorage({
      basepath: tmpDir,
    });
  });

  afterEach(async function () {
    await fs.rm(tmpDir, { recursive: true });
  });

  const writeQuery = async (
    query: { _id: string },
    subDir: 'RecentQueries' | 'FavoriteQueries' = 'RecentQueries'
  ) => {
    const basepath = path.join(tmpDir, subDir);
    await fs.mkdir(basepath, { recursive: true });
    await fs.writeFile(
      path.join(basepath, `${query._id}.json`),
      EJSON.stringify(query)
    );
  };

  const createNumberOfQueries = async (num: number) => {
    const queries = Array.from({ length: num }, (v, i) => ({
      _id: new UUID().toString(),
      _ns: 'airbnb.users',
      _lastExecuted: new Date(1690876213077 - (i + 1) * 1000), // Difference of 1 sec
    }));
    await Promise.all(queries.map((query) => writeQuery(query)));
    return queries;
  };

  it('loads files from storage', async function () {
    await Promise.all(queries.map((query) => writeQuery(query)));

    const data = await queryHistoryStorage.loadAll();
    expect(data).to.have.lengthOf(2);

    expect(data.find((x) => x._id === queries[0]._id)).to.deep.equal(
      queries[0]
    );
    expect(data.find((x) => x._id === queries[1]._id)).to.deep.equal(
      queries[1]
    );
  });

  it('loads files from storage only for a specific namespace', async function () {
    const differentNSQuery = {
      _id: new UUID().toString(),
      _ns: 'x.y',
      _lastExecuted: new Date(1690876213077 - queries.length * 1000),
    };
    const mixedQueries = [...queries, differentNSQuery];
    await Promise.all(mixedQueries.map((query) => writeQuery(query)));

    const data = await queryHistoryStorage.loadAll(differentNSQuery._ns);
    expect(data).to.have.lengthOf(1);
    expect(data[0]).to.deep.equal(differentNSQuery);
  });

  it('updates data in storage if files exists', async function () {
    await Promise.all(queries.map((query) => writeQuery(query)));

    const query = queries[0];
    await queryHistoryStorage.updateAttributes(query._id, {
      _host: 'localhost',
    });

    const data = await queryHistoryStorage.loadAll();
    expect(data).to.have.lengthOf(2);

    const expectedData = data.find((x) => x._id === query._id);
    expect(expectedData).to.deep.equal({ ...query, _host: 'localhost' });
  });

  it('creates item in storage if files does not exist', async function () {
    await Promise.all(queries.map((query) => writeQuery(query)));

    const query = {
      sort: { name: 1 },
      _id: new UUID().toString(),
      _lastExecuted: new Date(),
      _ns: 'airbnb.listings',
    };
    await queryHistoryStorage.updateAttributes(query._id, query);

    const data = await queryHistoryStorage.loadAll();
    expect(data).to.have.lengthOf(3);

    const expectedData = data.find((x) => x._id === query._id);
    expect(expectedData).to.deep.equal(query);

    // remove
    await queryHistoryStorage.delete(query._id);
  });

  it('deletes file from storage', async function () {
    await Promise.all(queries.map((query) => writeQuery(query)));

    await queryHistoryStorage.delete(queries[0]._id);
    expect(await queryHistoryStorage.loadAll()).to.have.lengthOf(1);

    await queryHistoryStorage.delete(queries[1]._id);
    expect(await queryHistoryStorage.loadAll()).to.have.lengthOf(0);
  });

  context(
    `limits saved recent queries to ${maxAllowedRecentQueries}`,
    function () {
      it('truncates recents queries to max allowed queries', async function () {
        const queries = await createNumberOfQueries(maxAllowedRecentQueries);

        const deleteSpy = Sinon.spy(queryHistoryStorage, 'delete');

        // Save another query
        await queryHistoryStorage.saveQuery({
          _ns: 'airbnb.users',
          filter: {},
        });

        const numQueries = (await queryHistoryStorage.loadAll()).length;
        expect(numQueries).to.equal(maxAllowedRecentQueries);

        expect(deleteSpy).to.have.been.calledOnceWithExactly(
          queries[queries.length - 1]._id
        );
      });

      it('does not remove recent query if recents are less then max allowed queries', async function () {
        await createNumberOfQueries(maxAllowedRecentQueries - 1);

        const deleteSpy = Sinon.spy(queryHistoryStorage, 'delete');

        // Save another query
        await queryHistoryStorage.saveQuery({
          _ns: 'airbnb.users',
          filter: {},
        });

        const numQueries = (await queryHistoryStorage.loadAll()).length;
        expect(numQueries).to.equal(maxAllowedRecentQueries);

        expect(deleteSpy.called).to.be.false;
      });
    }
  );

  for (const { query, version } of recentQueries) {
    it(`supports recent query from Compass v${version}`, async function () {
      await writeQuery(query, 'RecentQueries');
      const recentQueryStorage = createElectronRecentQueryStorage({
        basepath: tmpDir,
      });
      const [loadedQuery] = await recentQueryStorage.loadAll();
      expect(loadedQuery._id).to.equal(query._id);
      expect(Object.keys(loadedQuery).sort()).to.deep.equal(
        Object.keys(query).sort()
      );

      expect(loadedQuery._lastExecuted).to.be.instanceOf(Date);
    });
  }

  for (const { query, version } of favoriteQueries) {
    it(`supports favorite query from Compass v${version}`, async function () {
      await writeQuery(query, 'FavoriteQueries');
      const favoriteQueryStorage = createElectronFavoriteQueryStorage({
        basepath: tmpDir,
      });
      const [loadedQuery] = await favoriteQueryStorage.loadAll();
      expect(loadedQuery._id).to.equal(query._id);
      expect(Object.keys(loadedQuery).sort()).to.deep.equal(
        Object.keys(query).sort()
      );

      expect(loadedQuery._lastExecuted).to.be.instanceOf(Date);
      expect(loadedQuery._dateSaved).to.be.instanceOf(Date);

      // We did not have _dateModified in older version of Compass
      // and we introduced it in `saved-query-aggregations` project
      // which was release as part of 1.31.0
      if (version !== '1.27.0') {
        expect(loadedQuery._dateModified).to.be.instanceOf(Date);
      }
    });
  }
});

describe('CompassFavoriteQueryStorage', function () {
  let queryFavoriteStorage: ReturnType<
    typeof createElectronFavoriteQueryStorage
  >;

  let tmpDir: string;
  beforeEach(async function () {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'query-storage-tests'));
    queryFavoriteStorage = createElectronFavoriteQueryStorage({
      basepath: tmpDir,
    });
  });

  afterEach(async function () {
    await fs.rm(tmpDir, { recursive: true });
  });

  it('rejects when the query could not be written', async function () {
    const id = new UUID().toString();
    // A folder in place of the file makes the write fail
    await fs.mkdir(path.join(tmpDir, 'FavoriteQueries', `${id}.json`), {
      recursive: true,
    });
    const error = await queryFavoriteStorage
      .saveQuery(
        { _ns: 'shop.orders', _name: 'open orders', filter: { open: true } },
        id
      )
      .then(
        () => null,
        (err: Error) => err
      );
    expect(error?.message).to.equal('Could not save the query');
  });

  it('should retrieve saved queries', async function () {
    await queryFavoriteStorage.saveQuery({
      _ns: 'test.test',
      _name: 'my-query',
      filter: { a: 1 },
      update: { $set: { a: 2 } },
    });

    const loaded = await queryFavoriteStorage.loadAll();
    expect(loaded.length).to.be.greaterThan(0);

    const [query] = loaded;
    expect(query._name).to.equal('my-query');
    expect(query._ns).to.equal('test.test');
    expect(query.filter).to.deep.equal({ a: 1 });
    expect(query.update).to.deep.equal({ $set: { a: 2 } });
  });

  it('loads an unchanged legacy file with the old relaxed number behavior', async function () {
    const id = new UUID().toString();
    const dir = path.join(tmpDir, 'FavoriteQueries');
    await fs.mkdir(dir);
    const file = path.join(dir, `${id}.json`);
    const now = new Date();
    const content = EJSON.stringify({
      _id: id,
      _name: 'Legacy',
      _ns: 'shop.orders',
      _lastExecuted: now,
      _dateSaved: now,
      filter: { total: new Double(5) },
    });
    await fs.writeFile(file, content);
    const [loaded] = await queryFavoriteStorage.loadAll();
    expect(loaded.filter).to.deep.equal({ total: 5 });
    expect(await fs.readFile(file, 'utf8')).to.equal(content);
  });

  describe('exact values in favorite files', function () {
    let id: string;
    const file = () => path.join(tmpDir, 'FavoriteQueries', `${id}.json`);
    const save = async (filter: Record<string, unknown>) => {
      await queryFavoriteStorage.saveQuery(
        { _name: 'Exact', _ns: 'shop.orders', filter, limit: 8 },
        id
      );
      const [{ filter: loaded }] = await queryFavoriteStorage.loadAll();
      return loaded;
    };

    beforeEach(function () {
      id = new UUID().toString();
    });

    for (const [name, value, shown] of [
      ['a plain integer', 5, 5],
      ['Int32', new Int32(5), 5],
      ['Long', Long.fromNumber(5), Long.fromNumber(5)],
      [
        'a large Long',
        Long.fromString('9223372036854775807'),
        Long.fromString('9223372036854775807'),
      ],
      ['Double', new Double(5), new Double(5)],
      ['a fractional Double', new Double(5.5), 5.5],
      ['a large plain integer', 1_700_000_000_000, 1_700_000_000_000],
      ['negative zero', -0, -0],
      [
        'Decimal128',
        Decimal128.fromString('5.00'),
        Decimal128.fromString('5.00'),
      ],
      ['a date', new Date(0), new Date(0)],
      ['a RegExp with the s flag', /a.b/s, new BSONRegExp('a.b', 's')],
    ] as const) {
      it(`keeps ${name}, also after a rename`, async function () {
        const filter = { total: { $gt: value }, list: [value] };
        const expected = { total: { $gt: shown }, list: [shown] };
        expect(await save(filter)).to.deep.equal(expected);
        expect(
          await queryFavoriteStorage.updateAttributes(id, { _name: 'Renamed' })
        ).to.equal(true);
        const [renamed] = await queryFavoriteStorage.loadAll();
        expect(renamed._name).to.equal('Renamed');
        expect(renamed.filter).to.deep.equal(expected);
        if (!(value instanceof RegExp)) {
          expect(BSON.serialize({ filter: renamed.filter })).to.deep.equal(
            BSON.serialize({ filter })
          );
        }
      });
    }

    it('writes the file other Compass versions read, plus one key they drop', async function () {
      const filter = {
        total: new Int32(5),
        price: new Double(5),
        big: Long.fromString('9223372036854775807'),
        amount: Decimal128.fromString('5.00'),
        name: /^a/i,
      };
      await save(filter);
      const content = await fs.readFile(file(), 'utf8');
      const legacy = FavoriteQuerySchema.parse(EJSON.parse(content));
      expect(Object.keys(legacy)).not.to.include('_compassFavoriteBson');
      expect(legacy).to.include({ _id: id, _name: 'Exact', limit: 8 });
      expect(legacy.filter).to.deep.equal(
        EJSON.parse(EJSON.stringify(filter, undefined, 2))
      );
    });

    it('uses the readable fields when they were changed or the exact ones are broken', async function () {
      await save({ total: new Double(5) });
      const saved: unknown = JSON.parse(await fs.readFile(file(), 'utf8'));
      await fs.writeFile(
        file(),
        JSON.stringify(Object.assign({}, saved, { filter: { total: 6 } }))
      );
      const [changed] = await queryFavoriteStorage.loadAll();
      expect(changed.filter).to.deep.equal({ total: 6 });
      await fs.writeFile(
        file(),
        JSON.stringify(
          Object.assign({}, saved, { _compassFavoriteBson: 'broken' })
        )
      );
      const [broken] = await queryFavoriteStorage.loadAll();
      expect(broken.filter).to.deep.equal({ total: 5 });
    });
  });

  it('should retrieve saved queries only for a specific namespace', async function () {
    const nsTestQuery = {
      _ns: 'test.test',
      _name: 'my-query',
      filter: { a: 1 },
      update: { $set: { a: 2 } },
    };
    const nsTest1Query = {
      _ns: 'test1.test1',
      _name: 'my-query-1',
      filter: { a: 1 },
      update: { $set: { a: 2 } },
    };
    await queryFavoriteStorage.saveQuery(nsTestQuery);
    await queryFavoriteStorage.saveQuery(nsTest1Query);

    const loaded = await queryFavoriteStorage.loadAll(nsTest1Query._ns);
    expect(loaded.length).to.equal(1);

    const [query] = loaded;
    expect(query._name).to.equal(nsTest1Query._name);
    expect(query._ns).to.equal(nsTest1Query._ns);
    expect(query.filter).to.deep.equal(nsTest1Query.filter);
    expect(query.update).to.deep.equal(nsTest1Query.update);
  });
});

describe('Query history archive', function () {
  let tmpDir: string;
  let files: QueryHistoryFiles;
  let history: ReturnType<typeof createQueryHistory>;
  let listeners: Set<(size: number) => void>;
  let prefs: {
    enableMyQueries: boolean;
    enableQueryHistory: boolean;
    queryHistoryLimit: number;
    queryHistoryKeepValues: boolean;
  };

  const query = (offset: number) => ({
    _id: new UUID().toString(),
    _ns: 'shop.orders',
    _lastExecuted: new Date(1_690_876_213_000 + offset),
  });

  beforeEach(async function () {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'query-history-tests'));
    prefs = {
      enableMyQueries: true,
      enableQueryHistory: true,
      queryHistoryLimit: 3,
      queryHistoryKeepValues: true,
    };
    listeners = new Set();
    files = new QueryHistoryFiles(
      () => prefs,
      (size) => listeners.forEach((listener) => listener(size)),
      tmpDir
    );
    history = createQueryHistory(
      {
        add: files.add.bind(files),
        snapshot: files.snapshot.bind(files),
        size: files.size.bind(files),
        clear: files.clear.bind(files),
        remove: files.remove.bind(files),
        has: files.has.bind(files),
        onSizeChanged(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
      () => prefs
    );
  });

  afterEach(async function () {
    await fs.rm(tmpDir, { recursive: true });
  });

  it('evicts and trims oldest by execution time across concurrent adds', async function () {
    const [oldest, earlier, later, newest] = [0, 1, 2, 3].map(query);
    await Promise.all(
      [later, oldest, newest, earlier].map((record) => history.add(record))
    );
    expect(
      (await history.search('')).map((entry) => entry.query._id)
    ).to.deep.equal([newest._id, later._id, earlier._id]);
    prefs.queryHistoryLimit = 1;
    await files.trim();
    expect(
      (await history.search('')).map((entry) => entry.query._id)
    ).to.deep.equal([newest._id]);
  });

  it('preserves BSON number types and excludes host metadata', async function () {
    const filter = {
      x: { $regex: 'abc', $options: 'i', $ne: 'abc' },
      literal: { $eq: { $numberLong: '7' } },
      expression: new BSONRegExp('abc', 'im'),
      at: new Date('2026-01-02T03:04:05Z'),
      small: new Int32(1),
      big: Long.fromString('9223372036854775807'),
      double: new Double(1),
      negativeZero: new Double(-0),
      price: Decimal128.fromString('0.12000000000000000001'),
    };
    const record = { ...query(0), filter, _host: 'host.example' };
    await history.add(record);
    const [entry] = await history.search('9223372036854775807 SHOP.ORDERS');
    expect(entry.query.filter).to.deep.equal({
      ...filter,
      small: 1,
      negativeZero: -0,
    });
    expect(BSON.serialize({ filter: entry.query.filter })).to.deep.equal(
      BSON.serialize({ filter })
    );
    expect(await history.search('host.example')).to.have.lengthOf(0);
    const [filename] = await fs.readdir(path.join(tmpDir, 'QueryHistory'));
    expect(
      await fs.readFile(path.join(tmpDir, 'QueryHistory', filename), 'utf8')
    ).not.to.include('host.example');
  });

  it('keeps field names and operators when storing without values', async function () {
    prefs.queryHistoryKeepValues = false;
    await history.add({
      ...query(0),
      filter: {
        $or: [{ customer: { $in: ['private'] } }, { price: new Int32(42) }],
      },
      skip: 253,
    });
    const [entry] = await history.search('$in CUSTOMER shop.orders');
    expect(entry.redacted).to.equal(true);
    expect(entry.query.filter).to.deep.equal({
      $or: [{ customer: { $in: [] } }, { price: null }],
    });
    expect(entry.query.skip).to.equal(undefined);
    expect(await history.search('private')).to.have.lengthOf(0);
  });

  const useRecents = () =>
    createElectronRecentQueryStorage({
      basepath: tmpDir,
      history: {
        writeRecent: files.writeRecent.bind(files),
        removeRecent: files.removeRecent.bind(files),
        add: files.add.bind(files),
        clear: files.clear.bind(files),
        remove: files.remove.bind(files),
        snapshot: files.snapshot.bind(files),
        size: files.size.bind(files),
        onSizeChanged: () => () => undefined,
      },
    });

  // What the driver puts on the wire, with the flags of a RegExp kept
  const sent = (filter: unknown) =>
    BSON.serialize({ filter }, { ignoreUndefined: false });
  const oddValues: [
    string,
    Record<string, unknown>,
    Record<string, unknown>?,
  ][] = [
    ['undefined', { a: undefined }],
    ['nested undefined', { a: { $eq: undefined }, b: [undefined, 1] }],
    ['the s flag', { a: /a.b/s }, { a: new BSONRegExp('a.b', 's') }],
    ['flags i, m and s', { a: /^a$/ims }, { a: new BSONRegExp('^a$', 'ims') }],
    ['$regex next to $ne', { a: { $regex: 'a', $options: 'i', $ne: 'ab' } }],
    ['literal extended JSON', { a: { $eq: { $numberLong: '7' } } }],
    ['negative zero', { a: -0 }],
    ['not a number', { a: { $in: [NaN, Infinity] } }],
    ['an invalid date', { a: new Date(NaN) }],
    ['a big integer', { a: BigInt('9223372036854775807') }],
    ['a large Long', { a: Long.fromString('9223372036854775807') }],
    ['a reference', { a: { $ref: 'c', $id: 1, $db: 'd' } }],
    ['an own __proto__ key', JSON.parse('{"a":{"__proto__":{"$gt":1}}}')],
    ['an empty document', { a: {} }],
  ];
  for (const [name, filter, stored = filter] of oddValues) {
    it(`never widens a replayed query with ${name}`, async function () {
      await history.add({ ...query(0), filter });
      const [archived] = await history.search('');
      expect(archived.displayOnly).to.equal(false);
      expect(sent(archived.query.filter)).to.deep.equal(sent(stored));

      const recents = useRecents();
      await recents.saveQuery({
        _ns: 'shop.orders',
        _connectionId: 'TEST',
        filter,
        update: { $set: { x: 1 } },
      });
      const [recent] = await recents.loadAll();
      expect(sent(recent.filter)).to.deep.equal(sent(stored));
      await recents.updateAttributes(recent._id, { _host: 'h' });
      const [updated] = await recents.loadAll();
      expect(updated._host).to.equal('h');
      expect(sent(updated.filter)).to.deep.equal(sent(stored));
    });
  }

  for (const [name, filter] of [
    ['a RegExp flag BSON does not know', { a: /x/g }],
    ['a reference in another order', { a: { $ref: 'c', $db: 'd', $id: 1 } }],
  ] as const) {
    it(`only displays a query with ${name}`, async function () {
      expect(await history.add({ ...query(0), filter })).to.equal(true);
      const [archived] = await history.search('');
      expect(archived.displayOnly).to.equal(true);
      expect(archived.query).not.to.have.property('filter');
      expect(archived.display).to.have.property('filter');
      const recents = useRecents();
      await recents.saveQuery({ _ns: 'shop.orders', filter });
      expect(await recents.loadAll()).to.have.lengthOf(0);
    });
  }

  it('writes Recents that stock Compass reads and skips those of test builds', async function () {
    const recents = useRecents();
    const filter = { total: new Double(5), missing: undefined };
    await recents.saveQuery({
      _ns: 'shop.orders',
      _host: 'h',
      _connectionId: undefined,
      filter,
    });
    const dir = path.join(tmpDir, 'RecentQueries');
    const [name] = await fs.readdir(dir);
    const stock = RecentQuerySchema.omit({ _connectionId: true }).parse(
      EJSON.parse(await fs.readFile(path.join(dir, name), 'utf8'))
    );
    expect(stock).to.include({ _ns: 'shop.orders', _host: 'h' });
    expect(stock.filter).to.deep.equal({ total: 5, missing: null });

    const old = query(0);
    await fs.writeFile(
      path.join(dir, `${old._id}.json`),
      encodeQueryHistory({ ...old, filter: { a: 1 } }, true)
    );
    const loaded = await recents.loadAll();
    expect(loaded).to.have.lengthOf(1);
    expect(loaded[0].filter).to.deep.equal({
      total: new Double(5),
      missing: null,
    });
  });

  it('keeps a pasted list of 500 IDs in the history and in Recents', async function () {
    const ids = Array.from({ length: 500 }, () => new ObjectId());
    const filter = {
      _id: { $in: ids.flatMap((id) => [id.toHexString(), id]) },
    };
    expect(await history.add({ ...query(0), filter })).to.equal(true);
    const [archived] = await history.search('shop.orders');
    expect(archived.query.filter).to.deep.equal(filter);
    expect(archived.display).to.equal(undefined);
    const recents = useRecents();
    await recents.saveQuery({ _ns: 'shop.orders', filter });
    const [recent] = await recents.loadAll();
    expect(recent.filter).to.deep.equal(filter);
    expect(await files.has(recent._id, 'recent')).to.equal(true);
  });

  it('says when a query is too large for Recents', async function () {
    const error: unknown = await useRecents()
      .saveQuery({
        _ns: 'shop.orders',
        filter: { text: 'x'.repeat(MAX_RECENT_QUERY_BYTES) },
      })
      .catch((error: unknown) => error);
    expect(error).to.be.instanceOf(QueryTooLargeError);
  });

  it('reports removed Recents apart from the size', async function () {
    const removed: (string | undefined)[] = [];
    files = new QueryHistoryFiles(
      () => prefs,
      () => {},
      tmpDir,
      (id) => removed.push(id)
    );
    const recents = useRecents();
    await recents.saveQuery({ _ns: 'shop.orders', filter: { a: 1 } });
    await history.add(query(0));
    expect(removed).to.deep.equal([]);
    const [{ _id }] = await recents.loadAll();
    await recents.delete(_id);
    await files.clear();
    expect(removed).to.deep.equal([_id, undefined]);
  });

  it('uses the gated desktop store for automatic Recents and preserves their connection and BSON', async function () {
    const recents = useRecents();
    const filter = { x: { $regex: 'abc', $options: 'i', $ne: 'abc' } };
    await recents.saveQuery({
      _ns: 'shop.orders',
      _connectionId: 'TEST',
      filter,
    });
    const [record] = await recents.loadAll();
    expect(record._connectionId).to.equal('TEST');
    expect(record.filter).to.deep.equal(filter);
    prefs.queryHistoryKeepValues = false;
    await recents.saveQuery({
      _ns: 'shop.orders',
      _connectionId: 'TEST',
      filter: { hidden: true },
    });
    expect(await recents.loadAll()).to.have.lengthOf(1);
    expect(await files.has(record._id, 'recent')).to.equal(false);
    await files.clear();
    expect(await recents.loadAll()).to.have.lengthOf(0);
  });

  it('hides saved history while off and rejects new archive and recent writes', async function () {
    const id = new UUID().toString();
    const recent = encodeQueryHistory(
      { ...query(0), _id: id, filter: { city: 'Pune' } },
      true
    );
    await history.add(query(0));
    prefs.enableQueryHistory = false;
    expect(await history.add(query(1))).to.equal(false);
    expect(await files.writeRecent(id, recent, false)).to.equal(false);
    expect(await history.search('')).to.have.lengthOf(0);
    prefs.enableQueryHistory = true;
    prefs.queryHistoryKeepValues = false;
    expect(await files.writeRecent(id, recent, false)).to.equal(false);
    prefs.queryHistoryKeepValues = true;
    expect(await history.search('')).to.have.lengthOf(1);
    expect(await files.size()).to.equal(1);
  });

  it('checks size before reading and prunes the oldest files above 32 MiB', async function () {
    this.timeout(20_000);
    prefs.queryHistoryLimit = 5_000;
    const dir = path.join(tmpDir, 'QueryHistory');
    await fs.mkdir(dir, { recursive: true });
    const size = 65_535;
    const total = Math.floor(MAX_QUERY_HISTORY_TOTAL_BYTES / size) + 3;
    const names = [];
    for (let index = 0; index < total; index++) {
      const entry = query(index);
      const name = `${entry._lastExecuted.getTime()}-${entry._id}.json`;
      names.push(name);
      const handle = await fs.open(path.join(dir, name), 'w');
      try {
        await handle.truncate(size);
      } finally {
        await handle.close();
      }
    }
    const last = query(total);
    const aboveLimit = path.join(
      dir,
      `${last._lastExecuted.getTime()}-${last._id}.json`
    );
    await fs.writeFile(
      aboveLimit,
      encodeQueryHistory({ ...last, filter: {} }, true).padEnd(65_537, ' ')
    );
    expect(
      (await files.snapshot())?.records.every(
        (record) => record.length <= 65_536
      )
    ).to.equal(true);
    await files.trim();
    const kept = await fs.readdir(dir);
    expect(kept).not.to.include(names[0]);
    expect(kept).not.to.include(path.basename(aboveLimit));
    expect(kept.length * size).to.be.at.most(MAX_QUERY_HISTORY_TOTAL_BYTES);
  });

  it('drops an oversized query and skips a damaged file', async function () {
    const error: unknown = await history
      .add({ ...query(0), filter: { text: 'é'.repeat(32768) } })
      .catch((error: unknown) => error);
    expect(error).to.be.instanceOf(QueryTooLargeError);
    await history.add(query(1));
    const bad = query(2);
    await fs.writeFile(
      path.join(
        tmpDir,
        'QueryHistory',
        `${bad._lastExecuted.getTime()}-${bad._id}.json`
      ),
      'damaged'
    );
    expect(await history.search('')).to.have.lengthOf(1);
  });

  it('searches literal words, dates, and opaque connection IDs in pages', async function () {
    prefs.queryHistoryLimit = 100;
    const connectionId = new UUID().toString();
    const records = Array.from({ length: 53 }, (_, offset) => ({
      ...query(offset),
      _connectionId: connectionId,
      filter: { marker: '[example]', date: new Date('2000-01-01') },
    }));
    await Promise.all(records.map((record) => history.add(record)));
    const options = { namespace: 'shop.orders', connectionId };
    expect(
      await history.search('[EXAMPLE] 2000-01-01', options)
    ).to.have.lengthOf(50);
    const page = await history.search('2000-01-01 [example]', {
      ...options,
      offset: 50,
    });
    expect(page.map(({ query }) => query._id)).to.deep.equal(
      records
        .slice(0, 3)
        .reverse()
        .map(({ _id }) => _id)
    );
    expect(await history.search('[other]', options)).to.have.lengthOf(0);
    expect(
      await history.search('', {
        ...options,
        connectionId: new UUID().toString(),
      })
    ).to.have.lengthOf(0);
  });

  it('returns the newest distinct entry and can delete one entry', async function () {
    const older = { ...query(1), filter: { state: 'open' } };
    const newer = { ...query(2), filter: { state: 'open' } };
    await history.add(older);
    await history.add(newer);
    expect(
      (await history.search('open', { distinct: true })).map(
        ({ query }) => query._id
      )
    ).to.deep.equal([newer._id]);
    await history.remove(newer);
    expect(
      (await history.search('open')).map(({ query }) => query._id)
    ).to.deep.equal([older._id]);
  });

  it('yields while indexing 5,000 records near the archive byte budget', async function () {
    this.timeout(15_000);
    const record = encodeQueryHistory(
      {
        ...query(0),
        filter: { synthetic: 'x'.repeat(1_750) },
      },
      true
    );
    const records = Array.from({ length: 5_000 }, () => record);
    expect(Buffer.byteLength(record) * records.length).to.be.below(
      MAX_QUERY_HISTORY_TOTAL_BYTES
    );
    const indexed = createQueryHistory(
      {
        snapshot: () => Promise.resolve({ revision: 1, records }),
        add: (id, raw, keepValues) => files.add(id, raw, keepValues),
        remove: (id) => files.remove(id),
        clear: () => files.clear(),
        size: () => files.size(),
        onSizeChanged: () => () => undefined,
      },
      () => prefs
    );
    let last = performance.now();
    const start = last;
    let maxGap = 0;
    let turns = 0;
    const sample = () => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      turns++;
    };
    const timer = setInterval(sample, 1);
    try {
      expect(await indexed.search('never-in-the-index')).to.have.lengthOf(0);
      const yielded = turns;
      sample();
      expect(yielded).to.be.greaterThan(0);
      process.stdout
        .write(`    History index: ${Buffer.byteLength(record) * records.length} B, ${(last - start).toFixed(1)} ms total, ${maxGap.toFixed(1)} ms largest event-loop gap
`);
    } finally {
      clearInterval(timer);
    }
  });

  it('clears archive and automatic recents while preserving favorites', async function () {
    const sizes: number[] = [];
    const stop = history.watchSize(
      (size) => sizes.push(size),
      () => {
        throw new Error('Size should be readable');
      }
    );
    await files.size();
    const saved = createElectronFavoriteQueryStorage({ basepath: tmpDir });
    const recents = createElectronRecentQueryStorage({ basepath: tmpDir });
    await saved.saveQuery({
      _ns: 'shop.orders',
      _name: 'My favorite',
      filter: {},
    });
    await recents.saveQuery({ _ns: 'shop.orders', filter: {} });
    await history.add(query(0));
    await history.clear();
    stop();
    await history.add(query(1));
    expect(sizes).to.deep.equal([0, 2, 0]);
    expect(await recents.loadAll()).to.have.lengthOf(0);
    expect(await saved.loadAll()).to.have.lengthOf(1);
  });
});
