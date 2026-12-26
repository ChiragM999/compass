import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  DBRef,
  Decimal128,
  Double,
  EJSON,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  serialize,
  Timestamp,
  UUID,
} from 'bson';
import { parseShellBSON } from '../stores/crud-store';
import {
  convertEJSONToShellSyntax,
  getAccidentalEJSONKey,
} from './ejson-conversion';

chai.use(chaiAsPromised);

const convert = async (text: string) =>
  convertEJSONToShellSyntax(await parseShellBSON(text)).replace(/\s+/g, ' ');

describe('ejson-conversion', function () {
  describe('#getAccidentalEJSONKey', function () {
    it('returns nothing for a document without Extended JSON', function () {
      expect(
        getAccidentalEJSONKey({ _id: new ObjectId(), nested: { a: [1, 2] } })
      ).to.equal(null);
    });

    it('returns nothing for text that could not be parsed', function () {
      expect(getAccidentalEJSONKey(null)).to.equal(null);
    });

    it('ignores dollar-prefixed keys that are not Extended JSON', function () {
      expect(getAccidentalEJSONKey({ $set: { a: 1 } })).to.equal(null);
    });

    it('finds a key nested in subdocuments and arrays', function () {
      expect(
        getAccidentalEJSONKey({ a: [{ b: { n: { $numberLong: '1' } } }] })
      ).to.deep.equal({ key: '$numberLong', shellEquivalent: 'Long()' });
    });

    it('finds a key in an array of documents', function () {
      expect(
        getAccidentalEJSONKey([{ a: 1 }, { _id: { $oid: '1' } }])
      ).to.deep.equal({ key: '$oid', shellEquivalent: 'ObjectId()' });
    });
  });

  describe('#convertEJSONToShellSyntax', function () {
    it('keeps the BSON types of a document written in Extended JSON', async function () {
      const allTypes = {
        double: new Double(1.2),
        primitiveDouble: 1.2,
        doubleThatIsAlsoAnInteger: new Double(1),
        string: 'Hello, world!',
        object: { key: 'value' },
        array: [1, 2, 3],
        binData: new Binary(Uint8Array.from([1, 2, 3])),
        objectId: new ObjectId('642d766c7300158b1f22e975'),
        boolean: true,
        date: new Date('2023-04-05T13:25:08.445Z'),
        null: null,
        regex: new BSONRegExp('pattern', 'i'),
        javascript: new Code('function() {}'),
        symbol: new BSONSymbol('symbol'),
        javascriptWithScope: new Code('function() {}', { foo: 1, bar: 'a' }),
        int: new Int32(12345),
        primitiveInt: 12345,
        timestamp: new Timestamp(new Long('7218556297505931265')),
        long: new Long('123456789123456789'),
        decimal: new Decimal128(
          Uint8Array.from([
            1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
          ])
        ),
        minKey: new MinKey(),
        maxKey: new MaxKey(),
        binaries: {
          generic: new Binary(Uint8Array.from([1, 2, 3]), 0),
          functionData: Binary.createFromBase64('//8=', 1),
          binaryOld: Binary.createFromBase64('//8=', 2),
          uuidOld: Binary.createFromBase64('c//SZESzTGmQ6OfR38A11A==', 3),
          uuid: new UUID('AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA'),
          md5: Binary.createFromBase64('c//SZESzTGmQ6OfR38A11A==', 5),
          encrypted: Binary.createFromBase64('c//SZESzTGmQ6OfR38A11A==', 6),
          custom: Binary.createFromBase64('//8=', 128),
        },
        dbRef: new DBRef('collect', new ObjectId('642d76b4b7ebfab15d3c4a78')),
        dbRefWithFields: new DBRef(
          'col',
          new ObjectId('642d76b4b7ebfab15d3c4a78'),
          'datab',
          { a: 1, b: 2 }
        ),
        dbRefWithFieldsNoDB: new DBRef(
          'colNoDB',
          new ObjectId('642d76b4b7ebfab15d3c4a78'),
          undefined,
          { a: new ObjectId('642d76b4b7ebfab15d3c4a55'), b: 'test' }
        ),
      };

      const converted = convertEJSONToShellSyntax(
        await parseShellBSON(EJSON.stringify(allTypes, { relaxed: false }))
      );
      expect(serialize({ doc: await parseShellBSON(converted) })).to.deep.equal(
        serialize({ doc: allTypes })
      );
    });

    it('keeps the types of the parts that are already shell syntax', async function () {
      const fields = `_id: ObjectId('642d766b7300158b1f22e972'),
        created: ISODate('2023-04-05T13:25:08.445Z'),
        data: BinData(0, 'AQID'),
        big: Long('123456789123456789'),
        ts: Timestamp(1, 2),
        re: /abc/i`;
      const mixed = await parseShellBSON(`{
        ${fields}, count: { "$numberLong": "9007199254740993" }
      }`);
      const expected = await parseShellBSON(`{
        ${fields}, count: Long('9007199254740993')
      }`);
      const roundTrip = await parseShellBSON(convertEJSONToShellSyntax(mixed));
      expect(serialize({ doc: roundTrip })).to.deep.equal(
        serialize({ doc: expected })
      );
    });

    it('converts every document of an array', async function () {
      expect(
        await convert(
          '[{ a: { "$numberInt": "1" } }, { b: { "$numberInt": "2" } }]'
        )
      ).to.equal(`[ { a: NumberInt('1') }, { b: NumberInt('2') } ]`);
    });

    it('leaves dollar-prefixed keys that are not Extended JSON alone', async function () {
      expect(await convert('{ a: { "$unknown": 1 } }')).to.equal(
        `{ a: { $unknown: NumberInt('1') } }`
      );
    });

    it('throws for Extended JSON that cannot be deserialized', async function () {
      await expect(
        convert('{ _id: { "$oid": "not-an-object-id" } }')
      ).to.be.rejectedWith(/24 character hex string/);
    });
  });
});
