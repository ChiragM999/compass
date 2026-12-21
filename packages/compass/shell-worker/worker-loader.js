'use strict';
/* eslint-env worker */
// Compiling the 10 MB shell takes most of the time to open it, so this runs it
// with the same V8 code cache as the bundles of the window.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const name = 'worker-main.js';
const file = path.join(__dirname, name);

function loadCodeCache() {
  try {
    return require(path.join(__dirname, '..', 'code-cache.js'));
  } catch {
    // Only installed in packaged builds
    return undefined;
  }
}

const codeCache = loadCodeCache();
if (codeCache) {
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
    // Functions that run while the shell starts have to be in the cache too
    setTimeout(() => codeCache.save(name, script), 900);
  }
} else {
  require(file);
}
