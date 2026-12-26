'use strict';
// Entry point of the packaged app. Runs the main-process bundles with a V8 code
// cache, because Node's own compile cache drops most functions before it saves.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const codeCache = require('./code-cache.js');

// Read by the utility processes when they start
process.env.NODE_COMPILE_CACHE ??= codeCache.nodeCacheDir;

const pending = [];
let saveTimer;
const originalLoader = Module._extensions['.js'];
Module._extensions['.js'] = function (module, filename) {
  if (path.dirname(filename) !== __dirname) {
    return originalLoader(module, filename);
  }
  const name = path.basename(filename);
  const source = Module.wrap(fs.readFileSync(filename, 'utf8'));
  const { script, hit } = codeCache.compile(name, source, filename);
  if (!hit) {
    pending.push([name, script]);
    // Late enough to include functions compiled lazily during startup, early
    // enough that V8 has not flushed their bytecode yet. Chunks loaded on first
    // use (sign in, update check) get here long after startup
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveCache, 4500).unref();
  }
  script
    .runInThisContext()
    .call(
      module.exports,
      module.exports,
      Module.createRequire(filename),
      module,
      filename,
      __dirname
    );
};

function saveCache() {
  for (const [name, script] of pending.splice(0)) {
    codeCache.save(name, script);
  }
}

// Not part of saveCache: with the cache that ships with the app there is nothing
// to save, and the folders of earlier versions would stay
setTimeout(codeCache.removeOldCaches, 10_000).unref();

// GTK starts after this file has run, and then opens every picture of the pointer
// theme at least twice, although Compass never shows a pointer that GTK draws.
// Chromium and GTK popups get the theme back once the application is ready
if (process.env.WAYLAND_DISPLAY) {
  const pointerThemes = process.env.XCURSOR_PATH;
  process.env.XCURSOR_PATH = '/nonexistent';
  require('electron').app.once('ready', () => {
    if (pointerThemes === undefined) delete process.env.XCURSOR_PATH;
    else process.env.XCURSOR_PATH = pointerThemes;
  });
}

// Electron downloads spell check dictionaries from a Google server unless the
// profile has them, and looks for them as soon as the session exists, so the
// English ones that ship with the app are put there first. The version in the
// file names belongs to the Electron release: after an upgrade take the new files
// from the hunspell_dictionaries.zip of that release
function installDictionaries() {
  const from = path.join(__dirname, 'dictionaries');
  const to = path.join(
    require('electron').app.getPath('userData'),
    'Dictionaries'
  );
  try {
    for (const name of fs.readdirSync(from)) {
      const target = path.join(to, name);
      if (name.endsWith('.bdic') && !fs.existsSync(target)) {
        fs.mkdirSync(to, { recursive: true });
        fs.copyFileSync(path.join(from, name), target);
      }
    }
  } catch {
    // Without them the dictionary is downloaded, as in other Electron apps
  }
}

const earlyWindow = require('./early-window.js');
if (earlyWindow.isPossible) {
  installDictionaries();
  void require('electron')
    .app.whenReady()
    .then(earlyWindow.open)
    .then(() => {
      require('./main.js');
    })
    .catch((error) => {
      // The window is still hidden, so nothing else would tell
      const { app, dialog } = require('electron');
      dialog.showErrorBox('Compass could not start', String(error?.stack));
      app.exit(1);
    });
} else {
  require('./main.js');
}

// startup/warm-cache.js has no connection to open a shell with. V8 only accepts
// the cache of a process with the same flags, so this is the same kind of process
if (process.env.COMPASS_WARM_CACHE) {
  const { app, utilityProcess } = require('electron');
  void app.whenReady().then(() => {
    utilityProcess.fork(path.join(__dirname, 'warm-shell.js'), [], {
      env: { ...process.env, NODE_OPTIONS: '--disable-proto=throw' },
    });
  });
}
