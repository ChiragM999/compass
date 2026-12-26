import { expect } from 'chai';
import { Document } from '@mongodb-js/hadron-document';
import {
  Binary,
  BSONRegExp,
  Code,
  Decimal128,
  Long,
  ObjectId,
  UUID,
} from 'bson';
import { searchDocuments } from './search-documents';

const search = (docs: Document[], text: string) =>
  searchDocuments(docs, text, new AbortController().signal);

describe('searchDocuments', function () {
  it('finds names and values in order, including folded and layout-hidden fields', async function () {
    const first = new Document({
      'literal.key.(': { city: 'Place .(' },
      visible: [{ note: '.(' }],
      ...Object.fromEntries(
        Array.from({ length: 80 }, (_, index) => ['field' + index, index])
      ),
      last: 'End .(',
    });
    const second = new Document({ value: '.(' });
    const { hits } = await search([first, second], '.(');
    expect(
      hits.map(({ docIndex, path, inName }) => [docIndex, path, inName])
    ).to.deep.equal([
      [0, ['literal.key.('], true],
      [0, ['literal.key.(', 'city'], false],
      [0, ['visible', 0, 'note'], false],
      [0, ['last'], false],
      [1, ['value'], false],
    ]);
    expect(hits[4].doc).to.equal(second);
    expect(first.elements.untouchedSource).to.exist;
    expect(
      (await search([first], '0')).hits.some(
        ({ path, inName }) => path.includes(0) && inName
      )
    ).to.be.false;
  });

  it('searches supported scalar representations and omits binary or invalid dates', async function () {
    const doc = new Document({
      a: new Date('2025-12-01T00:00:00Z'),
      b: new ObjectId('000000000000000000000001'),
      c: new UUID('dba5c72a-3e64-4f45-80ae-42f048230022'),
      d: Long.fromString('99223344556677'),
      e: Decimal128.fromString('200.151'),
      f: 23,
      g: false,
      h: null,
      i: new BSONRegExp('Pattern'),
      j: /NativePattern/,
      k: new Code('return sample'),
      l: new Binary(Buffer.from('binary-only')),
      m: new Date(NaN),
    });
    for (const [value, path] of [
      ['2025-12-01T', 'a'],
      ['000000000000000000000001', 'b'],
      ['DBA5C72A', 'c'],
      ['9922334455', 'd'],
      ['200.151', 'e'],
      ['23', 'f'],
      ['FALSE', 'g'],
      ['NULL', 'h'],
      ['pAtTeRn', 'i'],
      ['nativepattern', 'j'],
      ['return sample', 'k'],
    ]) {
      expect(
        (await search([doc], value)).hits.some(
          (hit) => hit.path[0] === path && !hit.inName
        )
      ).to.be.true;
    }
    expect((await search([doc], 'binary-only')).hits).to.deep.equal([]);
    expect((await search([doc], 'Invalid Date')).hits).to.deep.equal([]);
  });

  it('uses edited fields, skips removed fields, and leaves nested lists untouched', async function () {
    const doc = new Document({
      kept: 'original needle',
      removed: 'old needle',
      nested: { x: 'nested needle' },
    });
    doc.elements.get('kept')?.edit('edited needle');
    doc.elements.get('removed')?.remove();
    const nested = doc.elements.get('nested')?.elements;
    expect(nested?.untouchedSource).to.exist;
    expect(
      (await search([doc], 'NEEDLE')).hits.map(({ snippet }) => snippet)
    ).to.deep.equal(['edited needle', 'nested needle']);
    expect(nested?.untouchedSource).to.exist;
  });

  it('finds clipped text and matches deep in arrays while bounding the returned hits', async function () {
    const long = 'x'.repeat(200) + 'needle' + 'y'.repeat(200);
    const matches = new Document({
      entries: [...Array(1200).fill(''), ...Array(1100).fill(long)],
    });
    const { hits, capped } = await search([matches], 'needle');
    expect(capped).to.be.true;
    expect(hits).to.have.length(1000);
    expect(hits[0].path).to.deep.equal(['entries', 1200]);
    expect(hits[0].snippet).to.have.length(80).and.contain('needle');
  });

  it('yields to newer input and drops results on cancellation', async function () {
    const docs = Array.from(
      { length: 100 },
      () =>
        new Document({
          ...Object.fromEntries(
            Array.from({ length: 150 }, (_, index) => [
              'field' + index,
              'x'.repeat(4096),
            ])
          ),
        })
    );
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 0);
    try {
      const pending = searchDocuments(
        docs,
        'a needle that is absent',
        controller.signal
      );
      expect(await pending).to.deep.equal({ hits: [], capped: false });
      expect(controller.signal.aborted).to.be.true;
    } finally {
      clearTimeout(timer);
    }
  });
  it('finds text across a scan boundary and lets input abort a long-text batch', async function () {
    const boundary = new Document({
      text: 'x'.repeat(16 * 1024 - 3) + 'NEEDLE' + 'y'.repeat(100),
    });
    const result = await searchDocuments(
      [boundary],
      'needle',
      new AbortController().signal
    );
    expect(result.hits[0]?.snippet).to.include('NEEDLE');

    const text = 'x'.repeat(1024 * 1024);
    const docs = Array.from({ length: 100 }, () => new Document({ text }));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 0);
    try {
      expect(
        await searchDocuments(docs, 'x'.repeat(40) + 'z', controller.signal)
      ).to.deep.equal({ hits: [], capped: false });
      expect(controller.signal.aborted).to.equal(true);
    } finally {
      clearTimeout(timer);
    }
  });
});
