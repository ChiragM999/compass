'use strict';
// Starts the shell's worker once, which saves its code cache. Only used by
// startup/warm-cache.js
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const Worker = require('web-worker');

new Worker(
  pathToFileURL(path.join(__dirname, 'shell-worker', 'worker-runtime.js')).href,
  // As compass-shell/src/utility/session.ts starts it
  { type: 'module' }
);
setTimeout(() => undefined, 60_000);
