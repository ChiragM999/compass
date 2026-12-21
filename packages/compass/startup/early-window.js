'use strict';
// Starting the process of a window takes longer than everything the main process
// has to do before it needs the window, so on Linux the first window opens before
// the main bundle is even loaded. It stays hidden, and fast-loader.js waits for
// `compass:window-ready` before it runs the application. showConnectWindow in
// src/main/window-manager.ts takes the window over.
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  crashReporter,
  ipcMain,
  session,
} = require('electron');

const ready = new WeakMap();
ipcMain.handle('compass:window-ready', ({ sender }) => ready.get(sender));

// These run without a window and exit
const commands =
  /^--(?:versions?|help|show-?example-?config|(?:import|export)-?connections)(?:=|$)/i;

exports.isPossible =
  process.platform === 'linux' &&
  !process.env.COMPASS_INDEX_RENDERER_URL &&
  !process.argv.some((arg) => commands.test(arg));

exports.open = () => {
  app.setPath(
    'crashDumps',
    path.join(app.getPath('userData'), 'CrashReporter')
  );
  crashReporter.start({ uploadToServer: false });
  // It downloads dictionaries, and the preference that forbids it is not loaded
  // yet. CompassApplication turns it on again
  session.defaultSession.setSpellCheckerEnabled(false);
  const window = new BrowserWindow({
    width: 1432,
    height: 810,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      nodeIntegrationInWorker: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  let setReady;
  ready.set(
    window.webContents,
    new Promise((resolve) => {
      setReady = resolve;
    })
  );
  globalThis.compassEarlyWindow = {
    window,
    readyToShow: new Promise((resolve) => {
      window.once('ready-to-show', resolve);
    }),
    setReady,
  };
  window
    .loadURL(pathToFileURL(path.join(__dirname, 'index.html')).toString())
    .catch(() => {});
  // Chromium needs this thread until the page has arrived at the window's process
  return new Promise((resolve) => {
    window.webContents.once('did-navigate', resolve);
    window.webContents.once('did-fail-load', resolve);
    window.once('closed', resolve);
  });
};
