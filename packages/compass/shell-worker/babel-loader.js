'use strict';
// Loads the Babel rewriter the first time a command needs it, with the same V8
// code cache as the worker itself: compiling Babel is most of that first use.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const name = 'babel-rewriter.js';
const file = path.join(__dirname, name);

function loadCodeCache() {
  try {
    return require(path.join(__dirname, '..', 'code-cache.js'));
  } catch {
    // Only installed in packaged builds
    return undefined;
  }
}

function load() {
  const codeCache = loadCodeCache();
  if (!codeCache) return require(file);
  const { script, hit } = codeCache.compile(
    name,
    // esbuild escapes everything that is not ASCII
    Module.wrap(fs.readFileSync(file, 'latin1')),
    file
  );
  const main = { exports: {} };
  script
    .runInThisContext()
    .call(main.exports, main.exports, require, main, file, __dirname);
  if (!hit) {
    // After the first commands went through, so their functions are in the cache
    setTimeout(() => codeCache.save(name, script), 1000).unref();
  }
  return main.exports;
}

module.exports = load();
