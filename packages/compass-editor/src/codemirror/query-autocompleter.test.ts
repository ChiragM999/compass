import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { expect } from 'chai';
import { getConditionRanges, languages } from '../editor';
import { setupCodemirrorCompleter } from '../../test/completer';
import { createQueryAutocompleter } from './query-autocompleter';

const pineFields = ['pineapple', 'pine tree', 'pinecone', 'apple'];

describe('query autocompleter', function () {
  const { getCompletions, cleanup } = setupCodemirrorCompleter(
    createQueryAutocompleter
  );

  after(cleanup);

  it('suggests creation date ranges in the _id value', async function () {
    expect(
      (await getCompletions('{ _id: ')).map(({ label }) => label)
    ).to.deep.equal(['created after', 'created before', 'created between']);
  });

  it('adds filter value completions alongside existing _id snippets', async function () {
    const completions = await getCompletions(
      '{ _id: ',
      {},
      true,
      (_context, field) => [{ label: field === '_id' ? 'Today' : 'Other date' }]
    );
    expect(completions.map(({ label }) => label)).to.deep.equal([
      'Today',
      'created after',
      'created before',
      'created between',
    ]);
  });

  it('suggests date shortcuts for quoted field names with punctuation', async function () {
    const options = await getCompletions(
      '{ "created-at": ',
      {},
      true,
      (_context, field) => {
        expect(field).to.equal('created-at');
        return [{ label: 'Today' }];
      }
    );
    expect(options.map(({ label }) => label)).to.deep.equal(['Today']);
  });

  it('replaces the entire quoted value and preserves date snippets for an empty _id slot', async function () {
    const completion = createQueryAutocompleter(
      {},
      true,
      undefined,
      (_context, field, prefix, quoted) => {
        if (field === '_id') return Promise.resolve([{ label: '"sample"' }]);
        expect(field).to.equal('delivery.status');
        expect(prefix).to.equal('op');
        expect(quoted).to.equal(true);
        return Promise.resolve([{ label: '"open"' }]);
      }
    );
    const doc = '{ "delivery.status": "op-suffix" }';
    const state = EditorState.create({
      doc,
      extensions: languages['javascript-expression'](),
    });
    const replaced = await completion(
      new CompletionContext(state, doc.indexOf('-suffix'), true)
    );
    expect(doc.slice(replaced?.from, replaced?.to)).to.equal('"op-suffix"');
    expect(replaced?.options.map(({ label }) => label)).to.deep.equal([
      '"open"',
    ]);

    const list = await getCompletions('{ _id: ', {}, true, undefined, () =>
      Promise.resolve([{ label: '"sample"' }])
    );
    expect(list.map(({ label }) => label)).to.include.members([
      '"sample"',
      'created after',
    ]);
  });

  it('separates literal conditions and rejects ambiguous conditions', function () {
    const original =
      '{ $and: [{ city: "Pune, India" }, { total: { $gt: 500 } }] }';
    const separated = getConditionRanges(original);
    expect(
      separated?.ranges.map(({ from, to }) => original.slice(from, to))
    ).to.deep.equal(['{ city: "Pune, India" }', '{ total: { $gt: 500 } }']);
    for (const source of [
      '{ city: "Pune", "city": "Mumbai" }',
      '{ city: "Pune", /* note */ total: 5 }',
      '{ city: "Pune", ...other }',
      '{ city: "Pune", [field]: 1 }',
      '{ $and: [{ city: "Pune" }, , { total: 5 }] }',
    ]) {
      expect(getConditionRanges(source), source).to.be.undefined;
    }
  });

  it('returns completions matching the prefix of a field', async function () {
    expect(await getCompletions('foo')).to.have.lengthOf(0);

    expect(
      await getCompletions('{ pine', {
        fields: pineFields,
      })
    ).to.have.lengthOf(3);
  });

  it('does not complete field names when the prefix is a value', async function () {
    expect(
      await getCompletions('{ pineapple: pine', {
        fields: pineFields,
      })
    ).to.have.lengthOf(0);
  });

  it('returns completions matching the prefix of a query operator', async function () {
    expect(
      await getCompletions('{ $i', {
        fields: pineFields,
      })
    ).to.have.lengthOf(1);
  });

  it('returns completions matching the prefix of a bson value', async function () {
    expect(await getCompletions('{ pineapple: legacy')).to.have.lengthOf(3);
  });

  it("doesn't return anything when not matching identifier", async function () {
    expect(await getCompletions('[')).to.have.lengthOf(0);
  });

  it('completes "any text" when inside a string', async function () {
    expect(
      (await getCompletions('{ bar: 1, buz: 2, foo: "b')).map(
        (completion) => completion.label
      )
    ).to.deep.eq(['bar', '1', 'buz', '2', 'foo']);
  });

  it('does not return completions when inside a comment', async function () {
    expect(
      await getCompletions('// pine', { fields: pineFields })
    ).to.have.lengthOf(0);
    expect(
      await getCompletions('/* pine */', { fields: pineFields })
    ).to.have.lengthOf(0);
  });

  it('completes bson operators in an array', async function () {
    expect(
      await getCompletions('{ field: [pin', { fields: pineFields })
    ).to.have.lengthOf(0);
    expect(
      await getCompletions('{ field: [Obj', { fields: pineFields })
    ).to.have.lengthOf(1);
  });

  it('escapes field names that are not valid identifiers', async function () {
    expect(
      (
        await getCompletions('{ in', {
          fields: [
            'field name with spaces in it',
            'dots.and+what@not.in.it',
            'quotes"in"quotes',
          ],
        } as any)
      )
        .filter((completion) => completion.detail?.startsWith('field'))
        .map((completion) => completion.apply)
    ).to.deep.eq([
      '"field name with spaces in it"',
      '"dots.and+what@not.in.it"',
      '"quotes\\"in\\"quotes"',
    ]);
  });
});
