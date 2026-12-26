import { expect } from 'chai';
import {
  convertIdDateBounds,
  convertFilterObjectIds,
  rewriteObjectIdDates,
} from './object-id-dates';

describe('ObjectId dates', function () {
  it('uses UTC by default, respects offsets and skips strings, comments and hex ids', function () {
    const calls = `{ note: "ObjectId('2025-12-01')", regex: /ObjectId('2025-12-01')/,
      // ObjectId('2025-12-01')
      /* ObjectId('2025-12-01') */
      first: ObjectId('2025-12-01'),
      second: ObjectId("2025-12-01T05:30:00.750+05:30"),
      third: new ObjectId('2025-12-01T00:00:00'),
      existing: ObjectId('692cda800000000000000012') }`;
    const hex = '692cda800000000000000000';
    expect(rewriteObjectIdDates(calls)).to.deep.equal({
      source: calls
        .replace("first: ObjectId('2025-12-01')", `first: ObjectId('${hex}')`)
        .replace('2025-12-01T05:30:00.750+05:30', hex)
        .replace('2025-12-01T00:00:00', hex),
      converted: [hex, hex, hex],
    });
    expect(rewriteObjectIdDates("ObjectId('2025-02-29')").converted).to.be
      .empty;
  });

  it('uses inclusive lower and exclusive upper bounds at ObjectId second precision', function () {
    const epoch = new Date(0);
    const fractional = new Date(789);
    const zero = '000000000000000000000000';
    const one = '000000010000000000000000';
    const identity = (hex: string) => hex;
    for (const [op, convertedOp, exact, subsecond] of [
      ['$gte', '$gte', zero, one],
      ['$gt', '$gte', one, one],
      ['$lt', '$lt', zero, one],
      ['$lte', '$lt', one, one],
    ]) {
      expect(
        convertIdDateBounds({ _id: { [op]: epoch } }, identity).filter
      ).to.deep.equal({ _id: { [convertedOp]: exact } });
      expect(
        convertIdDateBounds({ _id: { [op]: fractional } }, identity).filter
      ).to.deep.equal({ _id: { [convertedOp]: subsecond } });
    }
    const filter = {
      $nor: [
        {
          $and: [
            {
              $or: [
                { _id: { $not: { $lte: epoch, $gt: epoch } } },
                {
                  _id: { $eq: epoch, $in: [epoch], $ne: epoch },
                  nested: { _id: { $gt: epoch } },
                },
              ],
            },
          ],
        },
      ],
    };
    expect(convertIdDateBounds(filter, identity).filter).to.deep.equal({
      $nor: [
        {
          $and: [
            {
              $or: [
                { _id: { $not: { $gte: one, $lt: one } } },
                filter.$nor[0].$and[0].$or[1],
              ],
            },
          ],
        },
      ],
    });
  });
});

describe('hexadecimal ObjectId filter text', function () {
  const hex = '692cda800000000000000000';
  const oid = { oid: hex };
  const convert = (query: unknown, types: (path: string) => string[]) =>
    convertFilterObjectIds(
      query,
      types,
      (oid) => ({ oid }),
      (path) => {
        const loaded = types(path);
        return loaded.length === 1 && loaded[0] === 'ObjectId';
      }
    );

  it('adds ObjectId equality matches for unknown or ObjectId fields, leaving ranges typed unless only ObjectId is known', function () {
    for (const types of [
      [],
      ['ObjectId'],
      ['ObjectId', 'String'],
      ['ObjectId', 'Date'],
      ['String'],
    ]) {
      expect(convert({ id: hex }, () => types).filter).to.deep.equal({
        id: { $in: [hex, oid] },
      });
      expect(
        convert({ id: { $eq: hex, $ne: hex } }, () => types).filter
      ).to.deep.equal({ id: { $in: [hex, oid], $nin: [hex, oid] } });
      for (const op of ['$in', '$nin']) {
        expect(
          convert({ id: { [op]: [hex, oid, null, 'abc'] } }, () => types).filter
        ).to.deep.equal({ id: { [op]: [hex, oid, oid, null, 'abc'] } });
      }
      for (const op of ['$gt', '$gte', '$lt', '$lte']) {
        expect(
          convert({ id: { [op]: hex } }, () => types).filter
        ).to.deep.equal({
          id: {
            [op]: types.length === 1 && types[0] === 'ObjectId' ? oid : hex,
          },
        });
      }
    }
    for (const op of ['$regex', '$expr', '$where', '$text', '$unknown']) {
      const query = { [op]: { id: hex }, id: { [op]: hex } };
      expect(convert(query, () => ['ObjectId']).filter).to.equal(query);
    }
    for (const types of [['Null'], ['Date']]) {
      const query = { id: hex };
      expect(convert(query, () => types).filter).to.equal(query);
    }
    const literals = { ids: [hex], nested: { id: hex } };
    expect(convert(literals, () => ['ObjectId']).filter).to.equal(literals);
  });

  it('converts equality and membership independently in the same condition', function () {
    expect(
      convert(
        { id: { $eq: hex, $in: [hex, 'another'], $ne: hex, $nin: ['other'] } },
        () => ['String']
      ).filter
    ).to.deep.equal({
      $and: [
        { id: { $in: [hex, oid, 'another'], $nin: ['other', hex, oid] } },
        { id: { $in: [hex, oid] } },
      ],
    });
  });

  it('leaves all operators in an ambiguous nested condition as typed', function () {
    const condition = {
      $eq: hex,
      $in: [hex],
      $not: { $eq: hex },
      $gt: hex,
    };
    const query = {
      negated: { $not: condition },
      items: { $elemMatch: condition },
      other: hex,
    };
    expect(convert(query, () => ['ObjectId'])).to.deep.equal({
      filter: { ...query, other: { $in: [hex, oid] } },
      convertedDates: [],
      convertedText: ['other'],
      conversionPaths: { searching: ['other'], excluding: [], comparing: [] },
    });
  });

  it('leaves date bounds inside an ambiguous nested condition as typed', function () {
    const query = {
      _id: {
        $not: {
          $eq: hex,
          $in: [hex],
          $not: { $eq: hex },
          $gte: new Date('2025-12-01'),
        },
      },
    };
    expect(convert(query, () => ['ObjectId'])).to.deep.equal({
      filter: query,
      convertedDates: [],
      convertedText: [],
      conversionPaths: { searching: [], excluding: [], comparing: [] },
    });
  });

  it('preserves both formats for mixed equality and leaves mixed ranges alone', function () {
    const mixed = () => ['ObjectId', 'String', 'Null'];
    expect(convert({ id: hex }, mixed).filter).to.deep.equal({
      id: { $in: [hex, oid] },
    });
    expect(
      convert({ id: { $eq: hex, $ne: hex, $lte: hex } }, mixed).filter
    ).to.deep.equal({ id: { $in: [hex, oid], $nin: [hex, oid], $lte: hex } });
    expect(
      convert({ id: { $in: [hex], $nin: [hex] } }, mixed).filter
    ).to.deep.equal({ id: { $in: [hex, oid], $nin: [hex, oid] } });
  });

  it('uses nested field paths through logical operators and array predicates', function () {
    const types = (path: string) =>
      ['orders.customerId', 'orders.itemIds'].includes(path)
        ? ['ObjectId', 'Null']
        : [];
    const query = {
      $nor: [
        {
          $or: [
            {
              $and: [
                {
                  orders: {
                    $elemMatch: {
                      customerId: { $not: { $eq: hex } },
                      itemIds: { $elemMatch: { $in: [hex] } },
                    },
                  },
                },
                { 'orders.itemIds': [hex] },
              ],
            },
          ],
        },
      ],
    };
    expect(convert(query, types)).to.deep.equal({
      filter: {
        $nor: [
          {
            $or: [
              {
                $and: [
                  {
                    orders: {
                      $elemMatch: {
                        customerId: { $not: { $in: [hex, oid] } },
                        itemIds: { $elemMatch: { $in: [hex, oid] } },
                      },
                    },
                  },
                  { 'orders.itemIds': [hex] },
                ],
              },
            ],
          },
        ],
      },
      convertedDates: [],
      convertedText: ['orders.customerId', 'orders.itemIds'],
      conversionPaths: {
        searching: ['orders.customerId'],
        excluding: ['orders.itemIds'],
        comparing: [],
      },
    });
  });
  it('records each kind at the point where text expanded or was replaced', function () {
    const result = convertFilterObjectIds(
      {
        equality: { $in: [hex] },
        excluded: { $ne: hex, $nin: [hex] },
        boundary: { $gte: hex },
        _id: { $lt: new Date('2026-01-01') },
      },
      () => ['ObjectId'],
      (value) => ({ oid: value }),
      () => true
    );
    expect(result.conversionPaths).to.deep.equal({
      searching: ['equality'],
      excluding: ['excluded'],
      comparing: ['boundary'],
    });
    expect(result.convertedDates).to.have.lengthOf(1);
  });
});
