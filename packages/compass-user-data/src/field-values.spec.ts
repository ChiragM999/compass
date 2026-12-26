import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect } from 'chai';
import { createFieldValueFileReader } from './field-value-file-reader';
import { createFieldValueCatalog, parseFieldValues } from './field-values';

const scope = {
  connectionId: 'example-stage-id',
  database: 'demo',
  collection: 'parcels',
};
const row = {
  ...scope,
  fields: { 'delivery.priority': [1, '1', true, 1, '1', 'a"\\b'] },
};
const fixture = (collections: unknown[] = [row]) =>
  JSON.stringify({ version: 1, collections });

describe('field values', function () {
  it('reads exact scope and path with typed, deduplicated values', function () {
    const result = parseFieldValues(fixture());
    if (result.status !== 'loaded') throw new Error('Expected loaded values');
    expect(result.fieldCount).to.equal(1);
    expect(result.getValues(scope, 'delivery.priority')).to.deep.equal([
      1,
      '1',
      true,
      'a"\\b',
    ]);
    expect(result.getValues(scope, 'priority')).to.deep.equal([]);
    expect(
      result.getValues(
        { ...scope, connectionId: 'example-other-id' },
        'delivery.priority'
      )
    ).to.deep.equal([]);
    expect(
      result.getValues({ ...scope, database: 'Demo' }, 'delivery.priority')
    ).to.deep.equal([]);
    expect(
      result.getValues({ ...scope, collection: 'parcel' }, 'delivery.priority')
    ).to.deep.equal([]);
  });

  it('rejects all rows on invalid data with a safe reason and row number', function () {
    const invalidRow = (fields: unknown) => ({
      ...row,
      connectionId: 'example-other-id',
      fields,
    });
    for (const field of [
      'a..b',
      'x.$y',
      '__proto__',
      'a.constructor',
      'a\0b',
      'é'.repeat(129),
    ]) {
      expect(
        parseFieldValues(fixture([row, invalidRow({ [field]: [1] })]))
      ).to.deep.equal({ status: 'invalid', reason: 'invalid-field', row: 2 });
    }
    for (const values of [
      [null],
      [1.5],
      [Number.MAX_SAFE_INTEGER + 1],
      ['é'.repeat(65)],
      Array(101).fill(1),
    ]) {
      expect(
        parseFieldValues(fixture([row, invalidRow({ valid: values })]))
      ).to.deep.equal({ status: 'invalid', reason: 'invalid-values', row: 2 });
    }
    expect(parseFieldValues(fixture([row, row]))).to.deep.equal({
      status: 'invalid',
      reason: 'duplicate-scope',
      row: 2,
    });
    expect(
      parseFieldValues(
        fixture([
          invalidRow(
            Object.fromEntries(
              Array.from({ length: 1001 }, (_, i) => ['field' + i, []])
            )
          ),
        ])
      )
    ).to.deep.equal({ status: 'invalid', reason: 'too-many-fields', row: 1 });
    expect(parseFieldValues('{"version":2,"collections":[]}')).to.deep.equal({
      status: 'invalid',
      reason: 'invalid-format',
    });
    expect(
      parseFieldValues('{"version":1,"collections":[],"extra":true}')
    ).to.deep.equal({ status: 'invalid', reason: 'invalid-format' });
    expect(parseFieldValues(fixture(Array(101).fill(row)))).to.deep.equal({
      status: 'invalid',
      reason: 'invalid-format',
    });
  });

  it('reports missing, oversized, malformed and non-regular files on fresh reads', async function () {
    const dir = await mkdtemp(join(tmpdir(), 'field-values-'));
    const file = createFieldValueFileReader(dir);
    const storage = createFieldValueCatalog({
      path: () => Promise.resolve(file.path),
      read: () => file.read(),
    });
    try {
      expect(await storage.reload()).to.deep.equal({ status: 'missing' });
      await mkdir(dirname(file.path));
      await writeFile(file.path, fixture());
      expect(await storage.reload()).to.include({
        status: 'loaded',
        fieldCount: 1,
      });
      expect(await storage.getValues(scope, 'delivery.priority')).to.include(1);
      await writeFile(file.path, Buffer.alloc(256 * 1024 + 1));
      expect(await storage.reload()).to.deep.equal({
        status: 'invalid',
        reason: 'file-too-large',
      });
      await writeFile(file.path, '{bad json');
      expect(await storage.reload()).to.deep.equal({
        status: 'invalid',
        reason: 'invalid-json',
      });
      await writeFile(
        file.path,
        Buffer.concat([
          Buffer.from('{"version":1,"collections":[],"x":"'),
          Buffer.from([0xff]),
          Buffer.from('"}'),
        ])
      );
      expect(await storage.reload()).to.deep.equal({
        status: 'invalid',
        reason: 'invalid-json',
      });
      await rm(file.path);
      expect(await storage.reload()).to.deep.equal({ status: 'missing' });
      await mkdir(file.path);
      expect(await storage.reload()).to.deep.equal({
        status: 'invalid',
        reason: 'not-regular-file',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
