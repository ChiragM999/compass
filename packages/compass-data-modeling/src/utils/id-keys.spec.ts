import { expect } from 'chai';
import { analyzeDocuments } from '@mongodb-js/mongodb-schema';
import { Int32, ObjectId } from 'bson';
import { foldIdKeys, restoreFoldedIdKeys } from './id-keys';

const getSchema = async (docs: Record<string, unknown>[]) =>
  restoreFoldedIdKeys(
    await (await analyzeDocuments(foldIdKeys(docs))).getMongoDBJsonSchema()
  );

describe('id keys', function () {
  it('shows ids used as field names as one field', async function () {
    const key = () => new ObjectId().toHexString();
    const schema = await getSchema([
      { byUser: { [key()]: { count: new Int32(1) }, [key()]: { name: 'a' } } },
      { byUser: { [key()]: { count: new Int32(2), name: 'b' }, total: 'x' } },
    ]);
    expect(schema.properties?.byUser).to.deep.eq({
      bsonType: 'object',
      required: ['<ObjectId>'],
      properties: {
        '<ObjectId>': {
          bsonType: 'object',
          properties: {
            count: { bsonType: 'int' },
            name: { bsonType: 'string' },
          },
        },
        total: { bsonType: 'string' },
      },
    });
  });

  it('keeps arrays below ids and different types', async function () {
    const schema = await getSchema([
      {
        a: { '0b3c1f6e-1d2a-4c58-9a77-0d6b1f3f9e11': ['x'] },
        b: { [new ObjectId().toHexString()]: 'x' },
      },
      { a: {}, b: { [new ObjectId().toHexString()]: new Int32(1) } },
    ]);
    expect(schema.properties?.a.properties?.['<UUID>']).to.deep.eq({
      bsonType: 'array',
      items: { bsonType: 'string' },
    });
    const types = JSON.stringify(schema.properties?.b.properties);
    expect(types).to.include('string').and.to.include('int');
    expect(types).to.not.include('array');
  });

  it('leaves other documents and BSON values as they are', function () {
    const doc = { _id: new ObjectId(), at: new Date(0), '1001': [null, 1] };
    const folded = foldIdKeys(doc);
    expect(folded).to.deep.eq(doc);
    expect(folded._id).to.eq(doc._id);
    expect(folded.at).to.eq(doc.at);
  });
});
