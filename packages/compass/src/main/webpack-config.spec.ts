import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { compileFunction } from 'node:vm';
import { expect } from 'chai';
import type * as installedBson from 'bson';

type Rule = {
  test?: RegExp;
  sideEffects?: boolean;
  options?: { replacements: [string, string][] };
};
type Config = { name?: string; module: { rules: Rule[] } };
type Bson = typeof installedBson;
type Options = Parameters<Bson['deserialize']>[1];
type Flags = { WEBPACK_BUILD: boolean };
type Loader = { getOptions: () => Rule['options']; resourcePath: string };

/* eslint-disable @typescript-eslint/no-require-imports */
const createConfig: (
  env: Flags,
  args: { mode: 'production'; env: Flags }
) => Config[] = require('../../webpack.config.js');
/* eslint-enable @typescript-eslint/no-require-imports */

function rendererRules(): Rule[] {
  const nodeEnv = process.env.NODE_ENV;
  try {
    const configs = createConfig(
      { WEBPACK_BUILD: true },
      { mode: 'production', env: { WEBPACK_BUILD: true } }
    );
    // The window is the only configuration without a name
    return configs.find((config) => !config.name)?.module.rules ?? [];
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
}

function loadBson(file: string, source: string): Bson {
  const module = { exports: {} };
  compileFunction(source, ['exports', 'module', 'require'], { filename: file })(
    module.exports,
    module,
    require
  );
  return module.exports as Bson;
}

// Mulberry32, so that a failure can be repeated
function randomNumbers(seed: number) {
  return (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return (((t ^ (t >>> 14)) >>> 0) % below) | 0;
  };
}

const TYPES = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 127, 255,
];
const NAMES = [
  '_id',
  'a',
  'name',
  'createdAt',
  'tags',
  'total',
  '__proto__',
  'constructor',
  '$ref',
  '$id',
  '$db',
  '0',
  '1',
  'é',
  '',
];

function documentGenerator(random: (below: number) => number) {
  const int32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeInt32LE(value);
    return buffer;
  };
  const bytes = (length: number) =>
    Buffer.from(Array.from({ length }, () => random(256)));
  const pick = <T>(values: T[]) => values[random(values.length)];
  const text = (): Buffer => {
    const kind = random(10);
    if (kind === 0) return bytes(random(30));
    if (kind === 1) return Buffer.from('héllo 漢字 '.repeat(random(20)));
    if (kind === 2) return Buffer.from('long '.repeat(random(200)));
    // Few different values, so that the same short text comes back
    return Buffer.from('value'.repeat(3).slice(0, random(12)) + random(5));
  };
  const cstring = (value: string | Buffer) =>
    Buffer.concat([Buffer.from(value), Buffer.from([0])]);
  const string = () => {
    const value = cstring(text());
    return Buffer.concat([int32(value.length), value]);
  };
  const sized = (parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([int32(body.length + 4), body]);
  };
  const element = (type: number, name: string, depth: number): Buffer => {
    const value = (): Buffer => {
      switch (type) {
        case 2:
        case 13:
        case 14:
          return string();
        case 3:
          return document(depth + 1);
        case 4:
          return array(depth + 1);
        case 5: {
          const subtype = pick([0, 2, 3, 4, 6, 9, 128]);
          const data = bytes(subtype === 4 ? 16 : random(24));
          const body =
            subtype === 2
              ? Buffer.concat([int32(data.length), data])
              : subtype === 9
                ? Buffer.concat([Buffer.from([3, 0]), data])
                : data;
          return Buffer.concat([
            int32(body.length),
            Buffer.from([subtype]),
            body,
          ]);
        }
        case 7:
          return bytes(12);
        case 8:
          return Buffer.from([random(20) === 0 ? 2 : random(2)]);
        case 9:
        case 17:
        case 18:
          return random(2)
            ? bytes(8)
            : Buffer.concat([bytes(5), Buffer.alloc(3)]);
        case 11:
          return Buffer.concat([
            cstring(pick(['a.*', '^x$', ''])),
            cstring(pick(['', 'i', 'ms'])),
          ]);
        case 12:
          return Buffer.concat([string(), bytes(12)]);
        case 15:
          return sized([string(), document(depth + 1)]);
        case 1:
          return bytes(8);
        case 16:
          return bytes(4);
        case 19:
          return bytes(16);
        default:
          return Buffer.alloc(0);
      }
    };
    return Buffer.concat([Buffer.from([type]), cstring(name), value()]);
  };
  const type = (depth: number) => {
    const picked = pick(TYPES);
    return depth > 2 && [3, 4, 15].includes(picked) ? 16 : picked;
  };
  const shapes = Array.from({ length: 8 }, () =>
    Array.from({ length: 2 + random(9) }, () => ({
      name: pick(NAMES),
      type: type(1),
    }))
  );
  function document(depth: number): Buffer {
    // Mostly the same fields as earlier documents, sometimes a changed list
    const fields = depth > 2 ? [] : [...pick(shapes)];
    if (random(3) === 0) {
      fields.splice(random(fields.length + 1), random(2), {
        name: pick(NAMES),
        type: type(depth),
      });
    }
    return sized([
      ...fields.map((field) =>
        element(depth > 1 ? type(depth) : field.type, field.name, depth)
      ),
      Buffer.from([0]),
    ]);
  }
  function array(depth: number): Buffer {
    const length = random(10) === 0 ? 60 + random(20) : random(6);
    return sized([
      ...Array.from({ length }, (_, i) => element(type(depth), `${i}`, depth)),
      Buffer.from([0]),
    ]);
  }
  return () => {
    const valid = document(0);
    const damage = random(10);
    if (damage === 0) return valid.subarray(0, random(valid.length));
    if (damage < 3) {
      const damaged = Buffer.from(valid);
      for (let i = random(3); i >= 0; i--) {
        damaged[random(damaged.length)] = random(256);
      }
      return damaged;
    }
    return valid;
  };
}

function result(bson: Bson, input: Uint8Array, options: Options): string {
  try {
    // A string keeps class names, field order, -0 and NaN, across both copies
    return inspect(bson.deserialize(input, options), {
      depth: Infinity,
      maxArrayLength: Infinity,
      maxStringLength: Infinity,
      breakLength: Infinity,
      customInspect: false,
    });
  } catch (error) {
    const { constructor, message } = error as Error;
    return `${constructor.name}: ${message}`;
  }
}

describe('webpack.config.js', function () {
  let rules: Rule[];

  before(function () {
    this.timeout(60_000);
    rules = rendererRules();
  });

  it('does not let the window drop modules of compass-user-data', function () {
    const unused = (file: string) =>
      rules.some((rule) => rule.sideEffects === false && rule.test?.test(file));

    expect(unused('/x/packages/compass-crud/src/index.ts')).to.equal(true);
    expect(unused('/x/packages/compass-user-data/src/index.ts')).to.equal(
      false
    );
  });

  it('decodes BSON like the installed package after the text replacements', function () {
    const file = require.resolve('bson').replace(/[^/\\]+$/, 'bson.cjs');
    const rule = rules.find(
      (rule) => rule.options && rule.test?.test(path.normalize(file))
    );
    /* eslint-disable @typescript-eslint/no-require-imports */
    const replaceText: (
      this: Loader,
      source: string
    ) => string = require('../../startup/replace-text-loader.js');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const source = fs.readFileSync(file, 'utf8');
    const original = loadBson(file, source);
    const patched = loadBson(
      file,
      replaceText.call(
        { getOptions: () => rule?.options, resourcePath: file },
        source
      )
    );
    const allOptions: Options[] = [
      {},
      { promoteValues: false },
      { promoteLongs: false, promoteBuffers: true, bsonRegExp: true },
      { useBigInt64: true },
      { raw: true },
      { fieldsAsRaw: { tags: true, a: true } },
      { validation: { utf8: false } },
    ];
    const random = randomNumbers(20261224);
    const next = documentGenerator(random);
    let rejected = 0;

    for (let i = 0; i < 6000; i++) {
      const bytes = new Uint8Array(next());
      // The decoder takes another way for Buffers than for plain byte arrays
      const input = i % 100 < 50 ? Buffer.from(bytes.buffer) : bytes;
      // Runs of the same options, so that the patched decoder reuses its shapes
      const options = allOptions[Math.floor(i / 50) % allOptions.length];
      const expected = result(original, input, options);
      if (/^\w*Error: /.test(expected)) rejected++;
      const actual = result(patched, input, options);
      if (actual !== expected) {
        expect(
          actual,
          `document ${i}: ${Buffer.from(bytes.buffer).toString('hex')}`
        ).to.equal(expected);
      }
    }

    // Both valid and broken documents must be part of the comparison
    expect(rejected).to.be.within(500, 4500);
  });
});
