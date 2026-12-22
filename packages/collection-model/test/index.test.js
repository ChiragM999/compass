'use strict';
var assert = require('node:assert');
var Collection = require('../');
var CollectionCollection = require('../').Collection;

describe('mongodb-collection-model', function () {
  it('should work', function () {
    assert(Collection);
  });
  it('should work for .Collection', function () {
    assert(CollectionCollection);
  });

  describe('CollectionCollection#fetch', function () {
    function createFakeDatabase({ showHiddenNamespaces, enableStats = false }) {
      var instance = {
        modelType: 'Instance',
        shouldFetchNamespacesFromPrivileges() {
          return false;
        },
        shouldFetchDbAndCollStats() {
          return enableStats;
        },
        shouldShowHiddenNamespaces() {
          return showHiddenNamespaces;
        },
        auth: { privileges: null, roles: null },
        dataLake: { isDataLake: false },
        build: { version: '8.0.0' },
        isSearchIndexesSupported: false,
        emit: function () {},
      };
      return {
        modelType: 'Database',
        parent: instance,
        getId: function () {
          return 'test';
        },
        set() {},
        emit: function () {},
      };
    }

    function createDataService() {
      return {
        listCollections: async function () {
          return [
            { _id: 'test.foo' },
            { _id: 'test.bar' },
            { _id: 'test.system.views' },
            { _id: 'test.system.profile' },
          ];
        },
      };
    }

    it('hides system collections by default, but keeps system.profile', async function () {
      var collections = new CollectionCollection([], {
        parent: createFakeDatabase({ showHiddenNamespaces: false }),
      });

      await collections.fetch({ dataService: createDataService() });

      assert.deepStrictEqual(
        collections.map(function (coll) {
          return coll._id;
        }),
        ['test.bar', 'test.foo', 'test.system.profile']
      );
    });

    it('keeps system collections when showHiddenNamespaces is enabled', async function () {
      var collections = new CollectionCollection([], {
        parent: createFakeDatabase({ showHiddenNamespaces: true }),
      });

      await collections.fetch({ dataService: createDataService() });

      assert.deepStrictEqual(
        collections.map(function (coll) {
          return coll._id;
        }),
        ['test.bar', 'test.foo', 'test.system.profile', 'test.system.views']
      );
    });

    const listed = {
      _id: 'test.foo',
      type: 'collection',
      inferred_from_privileges: false,
      readonly: false,
      clustered: false,
      fle2: false,
    };

    async function getListedModel(attributes = {}) {
      const stats = Promise.withResolvers();
      const dataService = {
        listCollections: async () => [{ ...listed, ...attributes }],
        collectionInfo: async () => ({ ...listed, readonly: true }),
        collectionStats: () => stats.promise,
      };
      const collections = new CollectionCollection([], {
        parent: createFakeDatabase({
          showHiddenNamespaces: false,
          enableStats: true,
        }),
      });
      await collections.fetch({ dataService });
      return { collection: collections.get(listed._id), dataService, stats };
    }

    it('returns the full listing metadata before stats and refreshes its flags', async function () {
      const { collection, dataService, stats } = await getListedModel();
      const cached = [];
      const refreshed = collection.fetchMetadata({
        dataService,
        onCachedMetadata: (metadata) => cached.push(metadata),
      });

      assert.strictEqual(cached.length, 1);
      assert.strictEqual(cached[0].isReadonly, false);
      assert.strictEqual(collection.document_count, undefined);

      stats.resolve({ document_count: 99 });
      assert.strictEqual((await refreshed).isReadonly, true);
      assert.strictEqual(collection.document_count, 99);
    });

    for (const [description, attributes] of [
      ['inferred namespace', { inferred_from_privileges: true }],
      ['new collection model', { inferred_from_privileges: undefined }],
      ['view', { type: 'view', readonly: true, view_on: 'bar' }],
      ['time series collection', { type: 'timeseries' }],
      ['collection with unknown encryption metadata', { fle2: undefined }],
    ]) {
      it(`waits for stats for a ${description}`, async function () {
        const { collection, dataService, stats } =
          await getListedModel(attributes);
        let cached = false;
        const refreshed = collection.fetchMetadata({
          dataService,
          onCachedMetadata: () => {
            cached = true;
          },
        });
        assert.strictEqual(cached, false);
        stats.resolve({ document_count: 99 });
        assert.strictEqual((await refreshed).isReadonly, true);
        assert.strictEqual(cached, false);
      });
    }

    it('keeps the model error when the early refresh fails', async function () {
      const { collection, dataService, stats } = await getListedModel();
      const failure = Error('Stats unavailable');
      const refreshed = collection.fetchMetadata({
        dataService,
        onCachedMetadata: () => {},
      });

      stats.reject(failure);
      await assert.rejects(refreshed, failure);
      assert.strictEqual(collection.status, 'error');
      assert.strictEqual(collection.statusError, failure.message);
    });
  });
});
