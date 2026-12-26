import { Binary, Decimal128, Double, Int32, Long, ObjectId } from 'bson';
import { expect } from 'chai';
import HadronDocument from '@mongodb-js/hadron-document';
import { createPageValueSource } from './page-values';

function page(docs: { doc: Record<string, unknown> }[]) {
  return {
    docs,
    resultId: 1,
    collectionEncrypted: false,
    encryptionMode: 'unavailable',
  } satisfies ReturnType<Parameters<typeof createPageValueSource>[0]>;
}

describe('Documents page values', function () {
  const signal = new AbortController().signal;

  it('reads own dotted paths from the original returned BSON only after a request', async function () {
    const doc = new HadronDocument({ shipping: { status: 'sent' } });
    doc.getChild(['shipping', 'status'])?.edit('draft');
    const inherited: unknown = Object.create({ status: 'inherited' });
    const snapshot = page([
      doc,
      { doc: { shipping: { status: 'open' } } },
      { doc: { shipping: [{ status: 'array' }] } },
      { doc: { 'shipping.status': 'literal' } },
      { doc: { shipping: inherited } },
    ]);
    let touched = false;
    Object.defineProperty(snapshot.docs[1].doc, 'dangerous', {
      get() {
        touched = true;
        return 'getter';
      },
    });
    const source = createPageValueSource(() => snapshot);
    expect(source.getGeneration()).to.be.a('number');
    expect(await source.read('shipping.status', signal)).to.deep.equal([
      'sent',
      'open',
    ]);
    expect(await source.read('shipping.0.status', signal)).to.deep.equal([]);
    expect(await source.read('dangerous', signal)).to.deep.equal([]);
    expect(touched).to.equal(false);
  });

  it('deduplicates short strings, booleans and exact safe BSON integers by type', async function () {
    const input = [
      '7',
      new Int32(7),
      new Double(7),
      Long.fromNumber(7),
      Decimal128.fromString('700E-2'),
      true,
      '界'.repeat(43),
      'x'.repeat(128),
      'x'.repeat(129),
      Long.MAX_VALUE,
      Decimal128.fromString('7.00000000000000000001'),
      new Double(7.5),
      [7],
      new Binary(),
      new ObjectId(),
      null,
    ];
    const snapshot = page(input.map((status) => ({ doc: { status } })));
    const source = createPageValueSource(() => snapshot);
    expect(await source.read('status', signal)).to.deep.equal([
      '7',
      7,
      true,
      'x'.repeat(128),
    ]);
  });

  it('blocks sensitive paths, decrypted ancestors and unknown encryption state', async function () {
    const marked = { payment: { status: 'private' }, status: 'public' };
    Object.defineProperty(marked, Symbol.for('@@mdb.decryptedKeys'), {
      value: ['payment'],
    });
    const snapshot = page([
      { doc: marked },
      { doc: { accessToken: 'no', status: 'normal' } },
    ]);
    const source = createPageValueSource(() => snapshot);
    expect(await source.read('payment.status', signal)).to.deep.equal([]);
    expect(await source.read('accessToken', signal)).to.deep.equal([]);
    expect(await source.read('status', signal)).to.deep.equal([
      'public',
      'normal',
    ]);
    const unknown = createPageValueSource(() => ({
      ...snapshot,
      encryptionMode: undefined,
    }));
    const enabled = createPageValueSource(() => ({
      ...snapshot,
      encryptionMode: 'enabled',
    }));
    expect(unknown.getGeneration()).to.equal(undefined);
    expect(enabled.getGeneration()).to.equal(undefined);
    expect(await unknown.read('status', signal)).to.deep.equal([]);
    expect(await enabled.read('status', signal)).to.deep.equal([]);
    for (const collectionEncrypted of [true, undefined]) {
      const blocked = createPageValueSource(() => ({
        ...snapshot,
        collectionEncrypted,
      }));
      expect(blocked.getGeneration()).to.equal(undefined);
      expect(await blocked.read('status', signal)).to.deep.equal([]);
    }
  });

  it('stops after 100 rows or 20 distinct values', async function () {
    const cappedRows = page([
      ...Array.from({ length: 100 }, () => ({ doc: { item: 'repeat' } })),
      { doc: { item: 'outside' } },
    ]);
    const cappedValues = page(
      Array.from({ length: 25 }, (_, item) => ({ doc: { item } }))
    );
    expect(
      await createPageValueSource(() => cappedRows).read('item', signal)
    ).to.deep.equal(['repeat']);
    expect(
      await createPageValueSource(() => cappedValues).read('item', signal)
    ).to.deep.equal(Array.from({ length: 20 }, (_, index) => index));
  });

  it('invalidates the generation when the result or its loaded rows change', async function () {
    const first = page([{ doc: { item: 'first' } }]);
    let current = first;
    const source = createPageValueSource(() => current);
    const generation = source.getGeneration();
    const pending = source.read('item', signal);
    current = {
      ...current,
      docs: [...current.docs, { doc: { item: 'streamed' } }],
    };
    expect(source.getGeneration()).not.to.equal(generation);
    expect(await pending).to.deep.equal([]);
    const next = source.getGeneration();
    current = { ...current, resultId: 2 };
    expect(source.getGeneration()).not.to.equal(next);
    expect(await source.read('item', signal)).to.deep.equal([
      'first',
      'streamed',
    ]);
  });

  it('stops on cancellation or tab disposal', async function () {
    const snapshot = page([{ doc: { item: 'first' } }]);
    const source = createPageValueSource(() => snapshot);
    const controller = new AbortController();
    const pending = source.read('item', controller.signal);
    const reason = new Error('Cancelled');
    controller.abort(reason);
    expect(await pending.catch((error: unknown) => error)).to.equal(reason);
    const closing = source.read('item', signal);
    source.dispose();
    expect(await closing).to.deep.equal([]);
    expect(source.getGeneration()).to.equal(undefined);
  });
});
