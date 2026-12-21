'use strict';
// V8 code cache shared by main-fast.js (main process) and fast-loader.js
// (renderer). It only saves time: the app works the same without it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const cacheRoot = path.join(
  process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'),
  'mongodb-compass-fast'
);
const cacheKey = `__BUILD_ID__-${process.versions.v8}-${process.arch}`;
const userDir = path.join(cacheRoot, cacheKey);
// Filled by startup/warm-cache.js when the app is packaged
const shippedDir = path.join(__dirname, 'code-cache', cacheKey);

// V8 does not verify the contents in release builds and crashes on a damaged
// cache, so every file ends with a checksum
const CHECKSUM_LENGTH = 4;

function read(dir, name) {
  try {
    const file = fs.readFileSync(path.join(dir, `${name}.cache`));
    const data = file.subarray(0, -CHECKSUM_LENGTH);
    const expected = file.readUInt32LE(data.length);
    return zlib.crc32(data) === expected ? data : undefined;
  } catch {
    return undefined;
  }
}

// For the processes that load ES modules, which can't go through `compile`
exports.nodeCacheDir = path.join(userDir, 'node');

exports.compile = (name, source, filename) => {
  const options = {
    filename,
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  };
  let script;
  for (const dir of [shippedDir, userDir]) {
    const cachedData = read(dir, name);
    if (!cachedData) continue;
    // V8 compiles the source normally when it rejects the cache
    script = new vm.Script(source, { ...options, cachedData });
    if (!script.cachedDataRejected) return { script, hit: true };
  }
  return { script: script ?? new vm.Script(source, options), hit: false };
};

exports.saveStyles = (html) => {
  fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(userDir, 'styles.html'), html);
};

exports.save = (name, script) => {
  try {
    const data = script.createCachedData();
    const checksum = Buffer.alloc(CHECKSUM_LENGTH);
    checksum.writeUInt32LE(zlib.crc32(data));
    const file = path.join(userDir, `${name}.cache`);
    const temporary = `${file}.${process.pid}`;
    fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(temporary, Buffer.concat([data, checksum]));
    fs.renameSync(temporary, file);
  } catch {
    // Compiled again on the next launch
  }
};

exports.removeOldCaches = () => {
  try {
    for (const entry of fs.readdirSync(cacheRoot)) {
      if (entry !== cacheKey) {
        fs.rmSync(path.join(cacheRoot, entry), {
          recursive: true,
          force: true,
        });
      }
    }
  } catch {
    // Nothing was cached yet
  }
};
