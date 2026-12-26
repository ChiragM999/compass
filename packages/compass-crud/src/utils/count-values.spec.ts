import { expect } from 'chai';
import { Decimal128, Long, ObjectId } from 'bson';
import {
  buildCountValuesPipeline,
  readCountValuesResult,
} from './count-values';

describe('count values', function () {
  it('matches the applied BSON, limits the default scan, and uses only read stages', function () {
    const filter = { _id: new ObjectId('000000000000000000000001') };
    const path = ['parcel', 'weight'];
    const first = buildCountValuesPipeline(filter, path);
    const all = buildCountValuesPipeline(filter, path, 'all');
    expect(first[0].$match).to.equal(filter);
    expect(first[1]).to.deep.equal({ $limit: 2000 });
    expect(all).to.deep.equal([first[0], ...first.slice(2)]);
    expect(all.map((stage) => Object.keys(stage))).to.deep.equal([
      ['$match'],
      ['$project'],
      ['$group'],
      ['$facet'],
    ]);
    expect(first.at(-1)?.$facet.buckets.at(-1)).to.deep.equal({ $limit: 51 });
    expect(first[2].$project.bucket.$switch.branches[1]).to.deep.equal({
      case: { $eq: [{ $type: '$parcel' }, 'array'] },
      then: { type: 'skipped', value: null },
    });
  });

  it('rejects ambiguous or unsafe segments', function () {
    for (const path of [
      [],
      [''],
      ['a.b'],
      ['items', '0'],
      ['$status'],
      ['a\0b'],
    ]) {
      expect(() => buildCountValuesPipeline({}, path)).to.throw(
        'Invalid count field path'
      );
    }
  });

  it('preserves the type and precision of returned values and the full summary', function () {
    const decimal = Decimal128.fromString('1234567890.123456789');
    const large = Long.fromString('9007199254740993');
    const buckets = [
      { _id: { type: 'long', value: large }, count: 12 },
      { _id: { type: 'decimal', value: decimal }, count: 12 },
      { _id: { type: 'double', value: 1 }, count: 10 },
      { _id: { type: 'int', value: 1 }, count: 10 },
      { _id: { type: 'string', value: '1' }, count: 10 },
      ...Array.from({ length: 46 }, (_, i) => ({
        _id: { type: 'int', value: i + 2 },
        count: 1,
      })),
    ];
    const result = readCountValuesResult([
      {
        buckets,
        totals: [{ total: large, missing: 7, null: 2, skipped: 4 }],
      },
    ]);
    expect(result).to.include({
      total: 9007199254740993n,
      missing: 7n,
      null: 2n,
      skipped: 4n,
      capped: true,
    });
    expect(result.buckets).to.have.length(50);
    expect(result.buckets.slice(0, 5)).to.deep.equal([
      { type: 'long', value: large, count: 12n },
      { type: 'decimal', value: decimal, count: 12n },
      { type: 'double', value: 1, count: 10n },
      { type: 'int', value: 1, count: 10n },
      { type: 'string', value: '1', count: 10n },
    ]);
  });

  it('reads an empty facet and rejects malformed results', function () {
    expect(readCountValuesResult([{ buckets: [], totals: [] }])).to.deep.equal({
      buckets: [],
      capped: false,
      total: 0n,
      missing: 0n,
      null: 0n,
      skipped: 0n,
    });
    expect(() => readCountValuesResult([])).to.throw(
      'Invalid count values result'
    );
    expect(() =>
      readCountValuesResult([{ buckets: [], totals: [{ total: -1 }] }])
    ).to.throw('Invalid count values result');
  });
});
