import { Duplex, PassThrough, Readable } from 'node:stream';
import type { Document } from 'bson';
import Papa from 'papaparse';
import toNS from '@mongodb-js/mongodb-ns';

import { makeDocFromCSV, parseCSVHeaderName } from '../csv/csv-utils';
import type {
  Delimiter,
  Linebreak,
  IncludedFields,
  PathPart,
} from '../csv/csv-types';
import { createDebug } from '../utils/logger';
import { doImport } from './import-utils';
import type { ImportResult, ImportOptions } from './import-types';

const debug = createDebug('import-csv');

type ImportCSVOptions = ImportOptions & {
  input: Readable;
  delimiter?: Delimiter;
  newline: Linebreak;
  ignoreEmptyStrings?: boolean;
  fields: IncludedFields; // the type chosen by the user to make each field
};

class CSVTransformer {
  fields: IncludedFields;
  ignoreEmptyStrings?: boolean;
  headerFields: string[];
  parsedHeader?: Record<string, PathPart[]>;

  constructor({
    fields,
    ignoreEmptyStrings,
  }: {
    fields: IncludedFields;
    ignoreEmptyStrings?: boolean;
  }) {
    this.fields = fields;
    this.ignoreEmptyStrings = ignoreEmptyStrings;
    this.headerFields = [];
  }

  transform({ data, errors }: Papa.ParseStepResult<string[]>): Document {
    const quoteError = errors.find(({ type }) => type === 'Quotes');
    if (quoteError) {
      throw new Error(quoteError.message);
    }
    if (!this.parsedHeader) {
      // There's a quirk in papaparse where it calls transformHeader()
      // before it finishes auto-detecting the line endings. We could pass
      // in a line ending that we previously detected (in guessFileType(),
      // perhaps?) or we can just strip the extra \r from the final header
      // name if it exists.
      if (this.headerFields.length) {
        const fixupFrom = this.headerFields[this.headerFields.length - 1];
        const fixupTo = fixupFrom.replace(/\r$/, '');
        this.headerFields[this.headerFields.length - 1] = fixupTo;
      }

      this.parsedHeader = {};
      for (const name of this.headerFields) {
        this.parsedHeader[name] = parseCSVHeaderName(name);
      }

      // TODO(COMPASS-7158): make sure array indexes start at 0 and have no
      // gaps, otherwise clean them up (ie. treat those parts as part of the
      // field name). So that you can't have a foo[1000000]
      // edge case.
    }

    const rowByName: Record<string, string> = Object.create(null);
    for (const [index, name] of this.headerFields.entries()) {
      rowByName[name] = data[index];
    }

    return makeDocFromCSV(
      rowByName,
      this.headerFields,
      this.parsedHeader,
      this.fields,
      {
        ignoreEmptyStrings: this.ignoreEmptyStrings,
      }
    );
  }

  lineAnnotation(numProcessed: number): string {
    return `[Row ${numProcessed}]`;
  }
}

export async function importCSV({
  dataService,
  ns,
  input,
  abortSignal,
  progressCallback,
  errorCallback,
  delimiter = ',',
  newline,
  ignoreEmptyStrings,
  stopOnErrors,
  fields,
}: ImportCSVOptions): Promise<ImportResult> {
  debug('importCSV()', { ns: toNS(ns), stopOnErrors });

  if (ns === 'test.compass-import-abort-e2e-test') {
    // Give the test more than enough time to click the abort before we continue.
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }

  const transformer = new CSVTransformer({ fields, ignoreEmptyStrings });

  const csvInput = new PassThrough().setEncoding('utf8');
  // Papa re-splits the unread input on every fast-mode resume. Keep one
  // group behind the row stream so a single read needn't resume the parser.
  const group: Papa.ParseStepResult<string[]>[] = [];
  let groupBytes = 0;
  let complete = false;
  let pausedParser: Papa.Parser | undefined;
  const rows = new Readable({
    objectMode: true,
    read() {
      if ((!pausedParser && !complete) || !drainGroup()) {
        return;
      }
      if (complete) {
        rows.push(null);
        return;
      }
      const parser = pausedParser;
      pausedParser = undefined;
      parser?.resume();
    },
  });

  function drainGroup(): boolean {
    while (group.length) {
      if (!rows.push(group.shift())) {
        return false;
      }
    }
    groupBytes = 0;
    return true;
  }

  const parseStream = Duplex.from({ writable: csvInput, readable: rows });

  Papa.parse<string[]>(csvInput, {
    delimiter,
    newline,
    skipEmptyLines: true,
    step(result, parser) {
      if (transformer.headerFields.length === 0) {
        const quoteError = result.errors.find(({ type }) => type === 'Quotes');
        if (quoteError) {
          rows.destroy(new Error(`Invalid CSV header: ${quoteError.message}`));
        } else {
          transformer.headerFields = result.data;
        }
        return;
      }
      if (rows.destroyed || abortSignal?.aborted) {
        parser.abort();
        return;
      }
      group.push(result);
      // Count separators too. A single complete record may cross the limit.
      groupBytes += result.data.length;
      for (const cell of result.data) {
        groupBytes += Buffer.byteLength(cell);
      }
      if ((group.length >= 64 || groupBytes >= 64 * 1024) && !drainGroup()) {
        pausedParser = parser;
        parser.pause();
      }
    },
    complete() {
      complete = true;
      if (!rows.destroyed && drainGroup()) {
        rows.push(null);
      }
    },
    error(error) {
      rows.destroy(error);
    },
  });

  return await doImport(input, [parseStream], transformer, {
    dataService,
    ns,
    abortSignal,
    progressCallback,
    errorCallback,
    stopOnErrors,
  });
}
