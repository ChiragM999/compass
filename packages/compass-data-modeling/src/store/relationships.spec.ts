import { expect } from 'chai';
import Sinon from 'sinon';
import type { MongoDBJSONSchema } from '@mongodb-js/mongodb-schema';
import { Binary, Long, ObjectId } from 'bson';
import type { DataService } from '@mongodb-js/compass-connections/provider';
import {
  collectRelationshipCandidates,
  collectSampleValues,
  RelationshipSampleValues,
  findPropertyPathsMatchingSchema,
  getValuesFromPath,
  inferForeignToLocalRelationshipsForCollection,
  traverseMongoDBJSONSchema,
} from './relationships';

describe('relationships', function () {
  describe('traverseMongoDBJSONSchema', function () {
    it('should traverse the full schema, calling visitor function for every encountered type variant including root', function () {
      const documentSchema = {
        anyOf: [
          { bsonType: 'int' },
          {
            bsonType: 'object',
            properties: {
              foo: {
                bsonType: 'array',
                items: [
                  { bsonType: 'string' },
                  {
                    bsonType: 'object',
                    properties: { bar: { bsonType: 'int' } },
                  },
                ],
              },
              buz: { bsonType: ['int', 'bool'] },
            },
          },
        ],
      };
      const visitedTypes = new Map<string, string[]>();
      for (const { schema, path } of traverseMongoDBJSONSchema(
        documentSchema
      )) {
        const pathStr = path.join('.');
        const pathTypes =
          visitedTypes.get(pathStr) ??
          visitedTypes.set(pathStr, []).get(pathStr);
        pathTypes?.push(schema.bsonType as string);
      }
      expect(Array.from(visitedTypes.entries())).to.deep.eq([
        ['', ['int', 'object']],
        ['foo', ['array', 'string', 'object']],
        ['foo.bar', ['int']],
        ['buz', ['int', 'bool']],
      ]);
    });
  });

  describe('findPropertyPathsMatchingSchema', function () {
    it('should return paths for documents matching provided schema', function () {
      const schema = {
        bsonType: 'object',
        properties: {
          foo: { bsonType: 'date' },
          bar: { bsonType: ['string', 'int'] },
          buz: { anyOf: [{ bsonType: 'decimal' }, { bsonType: 'bool' }] },
          bla: {
            bsonType: 'object',
            properties: { abc: { bsonType: 'string' } },
          },
        },
      };
      expect(
        findPropertyPathsMatchingSchema(schema, { bsonType: 'date' })
      ).to.deep.eq([['foo']]);
      expect(
        findPropertyPathsMatchingSchema(schema, { bsonType: 'string' })
      ).to.deep.eq([['bar'], ['bla', 'abc']]);
      expect(
        findPropertyPathsMatchingSchema(schema, { bsonType: 'bool' })
      ).to.deep.eq([['buz']]);
      expect(
        findPropertyPathsMatchingSchema(schema, {
          bsonType: 'object',
          properties: { abc: { bsonType: 'string' } },
        })
      ).to.deep.eq([['bla']]);
    });
  });

  describe('getValuesFromPath', function () {
    it('should return values from the document', function () {
      const doc = {
        foo: { bar: { buz: [{ bla: 1 }, { bla: 2 }, { bla: 3 }] } },
        abc: 1,
        def: [1, 2, 3],
      };
      expect(getValuesFromPath(doc, ['abc'])).to.deep.eq([1]);
      expect(getValuesFromPath(doc, ['def'])).to.deep.eq([1, 2, 3]);
      expect(getValuesFromPath(doc, ['foo', 'bar', 'buz', 'bla'])).to.deep.eq([
        1, 2, 3,
      ]);
      expect(getValuesFromPath(doc, ['does', 'not', 'exist'])).to.deep.eq([]);
    });
  });

  describe('inferForeignToLocalRelationshipsForCollection', function () {
    it('should return identified relationships for a collection', async function () {
      const collections: {
        ns: string;
        schema: MongoDBJSONSchema;
        sampleValues: ReturnType<typeof collectSampleValues>;
      }[] = [
        {
          ns: 'db.coll1',
          schema: {
            bsonType: 'object',
            properties: { _id: { bsonType: 'string' } },
          },
          sampleValues: [],
        },
        {
          ns: 'db.coll2',
          schema: {
            bsonType: 'object',
            properties: {
              _id: { bsonType: 'string' },
              coll1_id: { bsonType: 'string' },
            },
          },
          sampleValues: collectSampleValues([{ coll1_id: 'abc' }], {
            bsonType: 'object',
            properties: { coll1_id: { bsonType: 'string' } },
          }),
        },
      ];
      const mockDataService = Sinon.spy({
        indexes() {
          return Promise.resolve([
            { name: '_id_', fields: [{ field: '_id' }] },
          ]);
        },
        find() {
          return Promise.resolve([{ _id: 'abc' }]);
        },
        count(ns: string) {
          if (ns === 'db.coll1') {
            return Promise.resolve(1);
          }
          return Promise.resolve(0);
        },
      });
      const relationships = await inferForeignToLocalRelationshipsForCollection(
        collections[0].ns,
        collections[0].schema,
        await collectRelationshipCandidates(collections),
        mockDataService
      );
      expect(relationships).to.deep.eq([
        [
          {
            cardinality: 1,
            fields: ['coll1_id'],
            ns: 'db.coll2',
          },
          {
            cardinality: 1,
            fields: ['_id'],
            ns: 'db.coll1',
          },
        ],
      ]);
    });

    context('with several fields', function () {
      const id: MongoDBJSONSchema = { bsonType: 'objectId' };
      const text: MongoDBJSONSchema = { bsonType: 'string' };
      const schema = (
        properties: Record<string, MongoDBJSONSchema>
      ): MongoDBJSONSchema => ({ bsonType: 'object', properties });
      function lookupIds(
        filter: Parameters<DataService['find']>[1]
      ): unknown[] | undefined {
        const id: unknown = filter?._id;
        if (
          id &&
          typeof id === 'object' &&
          '$in' in id &&
          Array.isArray(id.$in)
        )
          return id.$in;
      }
      const serviceWith = (existing: unknown[], failFind = false) => {
        const known = new Set(existing.map(String));
        return Sinon.spy({
          indexes() {
            return Promise.resolve([{ fields: [{ field: '_id' }] }]);
          },
          find(
            _ns: string,
            filter: Parameters<DataService['find']>[1],
            { limit }: { limit?: number } = {}
          ) {
            if (failFind) return Promise.reject(new Error('timed out'));
            const ids = lookupIds(filter);
            if (!ids) {
              return Promise.resolve(
                existing.slice(0, limit).map((_id) => ({ _id }))
              );
            }
            return Promise.resolve(
              ids.filter((x) => known.has(String(x))).map((_id) => ({ _id }))
            );
          },
          count(_ns: string, filter: Parameters<DataService['count']>[1]) {
            return Promise.resolve(
              (lookupIds(filter) ?? []).filter((x) => known.has(String(x)))
                .length
            );
          },
        });
      };
      const infer = async (
        idType: MongoDBJSONSchema,
        orders: { schema: MongoDBJSONSchema; docs: Record<string, unknown>[] },
        service: ReturnType<typeof serviceWith>
      ) => {
        const users = { ns: 'db.users', schema: schema({ _id: idType }) };
        const relationships =
          await inferForeignToLocalRelationshipsForCollection(
            users.ns,
            users.schema,
            await collectRelationshipCandidates([
              { ...users, sampleValues: [] },
              {
                ns: 'db.orders',
                schema: orders.schema,
                sampleValues: collectSampleValues(orders.docs, orders.schema),
              },
            ]),
            service
          );
        return relationships.map(([local]) => local.fields);
      };

      it('looks up the ObjectIds of all fields together', async function () {
        const known = new ObjectId();
        const keys = Array.from({ length: 300 }, () =>
          new ObjectId().toHexString()
        );
        const orders = {
          schema: schema({
            byUser: schema(
              Object.fromEntries(keys.map((key) => [key, schema({ user: id })]))
            ),
          }),
          docs: keys.map((key, i) => ({
            byUser: { [key]: { user: i === 7 ? known : new ObjectId() } },
          })),
        };
        const service = serviceWith([known]);
        expect(await infer(id, orders, service)).to.deep.eq([
          ['byUser', keys[7], 'user'],
        ]);
        expect(service.find).to.have.been.calledOnce;
        expect(service.count).to.not.have.been.called;
      });

      context('with more ids than fit in one query', function () {
        const known = Array.from({ length: 2_100 }, () => new ObjectId());
        const fields = Array.from({ length: 100 }, (_, i) => `field${i}`);
        const orders = {
          schema: schema({
            user: id,
            ...Object.fromEntries(fields.map((field) => [field, id])),
          }),
          docs: Array.from({ length: 100 }, (_, i) => ({
            user: i % 2 ? known[i] : new ObjectId(),
            ...Object.fromEntries(
              fields.map((field) => [field, new ObjectId()])
            ),
          })),
        };

        it('reads the ids of a small collection once', async function () {
          const service = serviceWith(known.slice(0, 2_000));
          expect(await infer(id, orders, service)).to.deep.eq([['user']]);
          expect(service.find).to.have.been.calledOnce;
        });

        it('looks up the ids in two rounds in a large collection', async function () {
          const service = serviceWith(known);
          expect(await infer(id, orders, service)).to.deep.eq([['user']]);
          // 101 fields with 20 of their ids each, then the other 80 ids of the
          // 100 fields without a hit
          expect(service.find).to.have.callCount(1 + 2 + 5);
          expect(service.count).to.not.have.been.called;
        });

        it('starts no second round after a stop', async function () {
          const service = serviceWith(known);
          const controller = new AbortController();
          const users = { ns: 'db.users', schema: schema({ _id: id }) };
          const candidates = await collectRelationshipCandidates([
            { ...users, sampleValues: [] },
            {
              ns: 'db.orders',
              schema: orders.schema,
              sampleValues: collectSampleValues(orders.docs, orders.schema),
            },
          ]);
          const find = Sinon.spy(
            (...args: Parameters<(typeof service)['find']>) => {
              if (find.callCount === 3) controller.abort();
              return service.find(...args);
            }
          );
          const error = await inferForeignToLocalRelationshipsForCollection(
            users.ns,
            users.schema,
            candidates,
            { ...service, find },
            controller.signal
          ).then(
            () => undefined,
            (err: unknown) => err
          );
          expect(error).to.eq(controller.signal.reason);
          expect(find).to.have.callCount(3);
        });
      });

      context(
        'when a part of the ids exists in a large collection',
        function () {
          const fields = Array.from({ length: 40 }, (_, i) => `field${i}`);
          const fill = Array.from({ length: 2_001 }, () => new ObjectId());
          const orders = {
            schema: schema(
              Object.fromEntries(fields.map((field) => [field, id]))
            ),
            docs: Array.from({ length: 100 }, () =>
              Object.fromEntries(fields.map((field) => [field, new ObjectId()]))
            ),
          };
          // The first round looks up every fifth id
          const lateIds = orders.docs.filter((_doc, i) => i % 5 !== 0);

          for (const present of [1, 3, 5, 10, 20]) {
            it(`finds every link with ${present} of 100 ids`, async function () {
              const service = serviceWith([
                ...fill,
                ...lateIds
                  .slice(0, present)
                  .flatMap((doc) => Object.values(doc)),
              ]);
              expect(await infer(id, orders, service)).to.deep.eq(
                fields.map((field) => [field])
              );
              expect(service.find).to.have.callCount(1 + 1 + 2);
              expect(service.count).to.not.have.been.called;
            });
          }

          it('checks no field twice when every lookup fails', async function () {
            const service = serviceWith([], true);
            expect(await infer(id, orders, service)).to.deep.eq([]);
            expect(service.count).to.have.callCount(fields.length);
          });
        }
      );

      it('takes at most 100 values and no long texts', function () {
        const docs = Array.from({ length: 300 }, (_, i) => ({
          code: `code ${i % 250}`,
          html: 'x'.repeat(i * 10),
          tags: [{ id: i }],
        }));
        const values = collectSampleValues(
          docs,
          schema({
            code: text,
            html: text,
            tags: {
              bsonType: 'array',
              items: schema({ id: { bsonType: 'double' } }),
            },
          })
        );
        expect(
          values.map(({ path, values }) => [path.join('.'), values.length])
        ).to.deep.eq([
          ['code', 100],
          ['html', 100],
          ['tags.id', 100],
        ]);
        const [long] = collectSampleValues(
          docs.slice(200),
          schema({ html: text })
        );
        expect(long).to.eq(undefined);
      });

      it('filters mixed fields before counting unique IDs in both sampling modes', function () {
        const objects = Array.from({ length: 100 }, () => new ObjectId());
        const first = [
          { mixed: 'x'.repeat(1001) },
          { mixed: { _id: new ObjectId() } },
          { mixed: new Binary(new Uint8Array(64)) },
          ...Array.from({ length: 120 }, () => ({ mixed: objects[0] })),
          ...Array.from({ length: 120 }, (_, index) => ({
            mixed: `text-${index}`,
          })),
        ];
        const second = objects.slice(1).map((mixed) => ({ mixed }));
        const combined = schema({
          mixed: { bsonType: ['objectId', 'string'] },
        });
        const batches = new RelationshipSampleValues();
        batches.add(first, combined);
        batches.add(second, schema({ mixed: id }));
        const fixed = collectSampleValues([...first, ...second], combined);
        expect(batches.forSchema(combined)).to.deep.equal(fixed);
        expect(fixed).to.have.lengthOf(2);
        expect(fixed[0].values).to.deep.equal(objects);
        expect(fixed[1].values).to.deep.equal(
          Array.from({ length: 100 }, (_, index) => `text-${index}`)
        );
      });

      it('checks all IDs for a small target even when its probe set fits in one query', async function () {
        const match = new ObjectId();
        const fields = Array.from(
          { length: 20 },
          (_, index) => `field${index}`
        );
        const orders = {
          schema: schema(
            Object.fromEntries(fields.map((field) => [field, id]))
          ),
          docs: Array.from({ length: 100 }, (_, index) =>
            Object.fromEntries(
              fields.map((field) => [
                field,
                field === 'field0' && index === 1 ? match : new ObjectId(),
              ])
            )
          ),
        };
        const service = serviceWith([match]);
        expect(await infer(id, orders, service)).to.deep.equal([['field0']]);
        expect(service.find).to.have.been.calledOnce;
        expect(service.find.firstCall.args[1]).to.deep.equal({});
      });

      it('does not keep files', function () {
        const docs = [{ file: new Binary(new Uint8Array(1_000)) }];
        expect(
          collectSampleValues(docs, schema({ file: { bsonType: 'binData' } }))
        ).to.deep.eq([]);
      });

      it('tells large numbers apart', async function () {
        const type: MongoDBJSONSchema = { bsonType: 'long' };
        const orders = {
          schema: schema({ user: type }),
          docs: [
            { user: Long.fromString('9007199254740992') },
            { user: Long.fromString('9007199254740993') },
          ],
        };
        const service = serviceWith([Long.fromString('9007199254740992')]);
        expect(await infer(type, orders, service)).to.deep.eq([]);
      });

      it('checks every field on its own when a lookup fails', async function () {
        const known = new ObjectId();
        const orders = {
          schema: schema({ user: id, other: id }),
          docs: [{ user: known, other: new ObjectId() }],
        };
        const service = serviceWith([known], true);
        expect(await infer(id, orders, service)).to.deep.eq([['user']]);
        expect(service.count).to.have.been.calledTwice;
      });

      it('counts other types only when their first value exists', async function () {
        const orders = {
          schema: schema({ all: text, some: text, none: text }),
          docs: [
            { all: 'a', some: 'a', none: 'x' },
            { all: 'b', some: 'y', none: 'z' },
            { all: 'a' },
          ],
        };
        const service = serviceWith(['a', 'b']);
        expect(await infer(text, orders, service)).to.deep.eq([['all']]);
        expect(service.count).to.have.been.calledTwice;
      });
    });
  });
});
