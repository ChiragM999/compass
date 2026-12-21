// Replaces @mongosh/async-rewriter2 in the shell worker. That package runs four
// Babel passes over every command, and loading Babel is a large part of opening
// a shell. Here Babel is a file of its own next to the worker, loaded only for
// code that uses a construct the small rewriter in fast-async-rewrite.ts does
// not cover.
import runtimeSupport from '@mongosh/async-rewriter2/lib/runtime-support.out.nocov';
import type BabelAsyncWriter from '@mongosh/async-rewriter2/lib/async-writer-babel';
import { fastAsyncRewrite } from './fast-async-rewrite';

let babelWriter: BabelAsyncWriter | undefined;

function babel(): BabelAsyncWriter {
  if (!babelWriter) {
    // Not bundled: build.js writes this file next to the worker
    const loaded: {
      default: typeof BabelAsyncWriter;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
    } = require('./async-rewriter-babel.js');
    babelWriter = new loaded.default();
  }
  return babelWriter;
}

export class AsyncWriter {
  process(code: string): string {
    return fastAsyncRewrite(code) ?? babel().process(code);
  }

  unprocessedRuntimeSupportCode(): string {
    return babel().unprocessedRuntimeSupportCode();
  }

  runtimeSupportCode(): string {
    return runtimeSupport;
  }
}

export default AsyncWriter;
