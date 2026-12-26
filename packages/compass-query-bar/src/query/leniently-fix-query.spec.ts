import { expect } from 'chai';
import { lenientlyFixQuery, parseIdList } from './leniently-fix-query';

describe('lenientlyFixQuery [Utils]', function () {
  describe('when the value is empty', function () {
    it('returns a fix action with the wrapping braces', async function () {
      const query = await lenientlyFixQuery(' ');
      expect(query).to.equal('\\{${}}');
    });
  });

  describe('when the value might be a valid query', function () {
    it('should wrap the valid query between braces', async function () {
      const query = await lenientlyFixQuery('a: 1');
      expect(query).to.equal('\\{a: 1${}}');
    });
  });

  describe('when an existing query was pasted and is valid', function () {
    it('returns a no-op with the existing query', async function () {
      const query = await lenientlyFixQuery('{ query: 1 }');

      expect(query).to.equal(false);
    });
  });

  describe('when an existing query was pasted with duplicated braces on the ends', function () {
    it('returns a fixed query with removed duplicated braces', async function () {
      const query = await lenientlyFixQuery('{{ query: 1 }}');

      expect(query).to.equal('\\{ query: 1 ${}}');
    });
  });

  describe('when an ObjectId is pasted alone', function () {
    it('returns a fix action with _id: ObjectId("<id>")', async function () {
      const query = await lenientlyFixQuery('{578cfb38d5021e616087f53f}');
      expect(query).to.equal(
        '\\{ _id: ObjectId("578cfb38d5021e616087f53f") ${}}'
      );
    });
  });

  describe('when a valid ObjectId query is pasted', function () {
    it('returns a no-op with the existing query', async function () {
      const query = await lenientlyFixQuery(
        '{ _id: ObjectId("507f1f77bcf86cd799439011") }'
      );

      expect(query).to.equal(false);
    });
  });

  describe('when an invalid ObjectId is pasted', function () {
    it('returns a no-op with the existing query', async function () {
      const queryWith25Chars = await lenientlyFixQuery(
        '{578cfb38d5021e616087f53f1}'
      );
      expect(queryWith25Chars).to.equal(false);

      const queryWithObjectIdNoBraces = await lenientlyFixQuery(
        '578cfb38d5021e616087f53f1'
      );
      expect(queryWithObjectIdNoBraces).to.equal(false);

      const pineappleQuery = await lenientlyFixQuery('{pineapple}');
      expect(pineappleQuery).to.equal(false);
    });
  });
});

describe('parseIdList', function () {
  it('keeps exact strings and deduplicates in input order', function () {
    expect(parseIdList(' 001,002,001 ')).to.deep.equal({
      ids: ['001', '002'],
      duplicates: 1,
      kind: 'text',
      filter: '{ _id: { $in: ["001","002"] } }',
    });
    expect(
      parseIdList('ABCDEF123456ABCDEF123456\r\nabcdef123456abcdef123456\r\n')
    ).to.deep.include({ kind: 'hex' });
  });

  it('uses literal quoted strings', function () {
    const ids = ['${dollars}', "O'Neil", 'a"b', 'x\ny'];
    expect(parseIdList(JSON.stringify(ids))).to.deep.include({ ids });
    for (const copied of [
      ids.map((id) => JSON.stringify(id)).join(',\n  '),
      ids.map((id) => `${JSON.stringify(id)},`).join('\r\n'),
    ]) {
      expect(parseIdList(copied), copied).to.deep.include({ ids });
    }
    expect(parseIdList(String.raw`'O\'Neil','a"b'`)).to.deep.include({
      ids: ["O'Neil", 'a"b'],
    });
  });

  it('leaves ambiguous and malformed input alone', function () {
    for (const input of [
      '[1,2]',
      '["a",2]',
      '["a",""]',
      'a,"b"',
      'a,b\nc',
      'a,,b',
      'a\n\nb',
      'a,b,',
      'a',
      '{a: 1}',
      'a,/* b */',
      '"a","\\x00"',
    ]) {
      expect(parseIdList(input), input).to.be.undefined;
    }
  });

  it('bounds original tokens, UTF-8 input, decoded IDs and generated filters', function () {
    expect(parseIdList(Array(501).fill('a').join(','))).to.equal('too-large');
    expect(parseIdList(`${'é'.repeat(129)},b`)).to.be.undefined;
    expect(parseIdList(JSON.stringify(['é'.repeat(129), 'b']))).to.equal(
      'too-large'
    );
    expect(parseIdList('é'.repeat(32769))).to.equal('too-large');
    const inputs = Array.from(
      { length: 500 },
      (_, i) => 'a'.repeat(127) + String(i)
    );
    expect(parseIdList(inputs.join(','))).to.equal('too-large');
  });
});
