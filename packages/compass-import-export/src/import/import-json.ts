import type { Readable, TransformCallback } from 'node:stream';
import { EJSON } from 'bson';
import toNS from '@mongodb-js/mongodb-ns';
import Parser from 'stream-json/Parser';
import type Assembler from 'stream-json/Assembler';
import StreamArray from 'stream-json/streamers/StreamArray';
import StreamValues from 'stream-json/streamers/StreamValues';

import { createDebug } from '../utils/logger';
import { doImport } from './import-utils';
import type { ImportOptions, ImportResult } from './import-types';

const debug = createDebug('import-json');

type JSONVariant = 'json' | 'jsonl';

type ImportJSONOptions = ImportOptions & {
  input: Readable;
  jsonVariant: JSONVariant;
};

type NumberAssembler = Assembler & {
  numberValue: (text: string) => void;
  _saveValue: (value: unknown) => void;
};

const MIN_LONG = -(2n ** 63n);
const MAX_LONG = 2n ** 63n - 1n;
const MAX_DECIMAL128_DIGITS = 34;

function preserveNumbers(assembler: NumberAssembler, documentDepth: number) {
  assembler.numberValue = function (text) {
    const value = Number(text);
    if (Number.isInteger(value) && assembler.depth >= documentDepth) {
      const parentKey = assembler.stack[assembler.stack.length - 1];
      if (
        assembler.key !== '$date' &&
        parentKey !== '$timestamp' &&
        parentKey !== '$binary'
      ) {
        if (/[.eE]/.test(text)) {
          assembler._saveValue({ $numberDouble: text });
          return;
        }
        if (!Number.isSafeInteger(value)) {
          const exact = BigInt(text);
          if (exact >= MIN_LONG && exact <= MAX_LONG) {
            assembler._saveValue({ $numberLong: text });
            return;
          }
          const [, digits] = /^-?(\d+?)0*$/.exec(text) ?? [];
          if (
            BigInt(value) !== exact &&
            digits.length <= MAX_DECIMAL128_DIGITS
          ) {
            assembler._saveValue({ $numberDecimal: text });
            return;
          }
        }
      }
    }
    assembler._saveValue(value);
  };
}

class ExactStreamValues extends StreamValues {
  declare _assembler: NumberAssembler;

  constructor() {
    super();
    preserveNumbers(this._assembler, 1);
  }
}

class ExactStreamArray extends StreamArray {
  declare _assembler: NumberAssembler;

  constructor() {
    super();
    preserveNumbers(this._assembler, 2);
  }
}

function createImportParser(jsonStreaming: boolean) {
  const parser = Parser.parser({ jsonStreaming, streamValues: false });
  const processBuffer: unknown = Reflect.get(parser, '_processBuffer');
  if (typeof processBuffer !== 'function') {
    throw new Error('JSON parser does not support streaming imports');
  }

  let parseError: Error | undefined;
  let flushing = false;
  const flush = parser._flush?.bind(parser);
  parser._flush = (callback) => {
    if (parseError || !flush) {
      callback();
    } else {
      flushing = true;
      flush(callback);
    }
  };

  // Reporting a transform error through Node streams discards buffered
  // tokens. End the readable side and report the error after the good prefix.
  Object.assign(parser, {
    _processBuffer(callback: TransformCallback) {
      if (parseError) {
        callback();
        return;
      }
      processBuffer.call(parser, (error: Error | null) => {
        if (error) {
          parseError = error;
          if (!flushing) {
            parser.push(null);
          }
        }
        callback();
      });
    },
  });

  return { parser, getParseError: () => parseError };
}

class JSONTransformer {
  readonly getParseError: () => Error | undefined;

  constructor(getParseError: () => Error | undefined) {
    this.getParseError = getParseError;
  }

  transform(chunk: any) {
    // make sure files parsed as jsonl only contain objects with no arrays and simple values
    // (this will either stop the entire import and throw or just skip this
    // one value depending on the value of stopOnErrors)
    if (Object.prototype.toString.call(chunk.value) !== '[object Object]') {
      throw new Error('Value is not an object');
    }

    return EJSON.deserialize(chunk.value as Document, {
      relaxed: false,
    });
  }

  lineAnnotation(numProcessed: number): string {
    return ` [Index ${numProcessed - 1}]`;
  }
}

export async function importJSON({
  dataService,
  ns,
  abortSignal,
  progressCallback,
  errorCallback,
  stopOnErrors,
  input,
  jsonVariant,
}: ImportJSONOptions): Promise<ImportResult> {
  debug('importJSON()', { ns: toNS(ns) });

  if (ns === 'test.compass-import-abort-e2e-test') {
    // Give the test more than enough time to click the abort before we continue.
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  const { parser, getParseError } = createImportParser(jsonVariant === 'jsonl');
  const transformer = new JSONTransformer(getParseError);

  const streams = [
    parser,
    jsonVariant === 'jsonl' ? new ExactStreamValues() : new ExactStreamArray(),
  ];

  return await doImport(input, streams, transformer, {
    dataService,
    ns,
    abortSignal,
    progressCallback,
    errorCallback,
    stopOnErrors,
  });
}
