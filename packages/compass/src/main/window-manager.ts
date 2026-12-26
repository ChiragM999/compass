/**
 * A high-level wrapper around electron's builtin [BrowserWindow][0] class.
 * https://github.com/atom/electron/blob/main/docs/api/browser-window.md
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { once } from 'node:events';
import type { HadronIpcMainEvent } from '@mongodb-js/hadron-ipc';
import { ipcMain } from '@mongodb-js/hadron-ipc';
import type {
  BrowserWindowConstructorOptions,
  FindInPageOptions,
  Rectangle,
  WebPreferences,
} from 'electron';
import {
  app as electronApp,
  dialog,
  shell,
  screen as electronScreen,
  BrowserWindow,
} from 'electron';
import { enable } from '@electron/remote/main';

import { createLogger, mongoLogId } from '@mongodb-js/compass-logging';
import { createIpcTrack } from '@mongodb-js/compass-telemetry';
import COMPASS_ICON from './icon';
import type { CompassApplication } from './application';
import {
  getWindowAutoConnectPreferences,
  registerMongoDbUrlForBrowserWindow,
  registerConnectionIdForBrowserWindow,
} from './auto-connect';

const { debug, log } = createLogger('COMPASS-WINDOW-MANAGER');
const track = createIpcTrack();

const earlyOpenUrls: string[] = [];
function earlyOpenUrlListener(
  event: { preventDefault: () => void },
  url: string
) {
  event.preventDefault();
  earlyOpenUrls.push(url);
}
export function installEarlyOpenUrlListener(): void {
  electronApp.on('open-url', earlyOpenUrlListener);
}

export function uninstallEarlyOpenUrlListener(): void {
  electronApp.off('open-url', earlyOpenUrlListener);
}

/**
 * Constants for window sizes on multiple platforms
 */

/**
 * The outer dimensions to use for new windows.
 */
const DEFAULT_WIDTH = 1432;
const DEFAULT_HEIGHT = (() => {
  let height = 840;
  /**
   * Adjust the heights to account for platforms
   * that use a single menu bar at the top of the screen.
   */
  if (process.platform === 'linux') {
    height -= 30;
  } else if (process.platform === 'darwin') {
    height -= 60;
  }
  return height;
})();

// We set the min width to 1025 so that the screensize breakpoints of leafygreen
// components are not hit. The breakpoints make the styles of the Select component
// change significantly at widths of 1024 and less.
const MIN_WIDTH = process.env.COMPASS_MIN_WIDTH ?? 1025;
const MIN_HEIGHT = process.env.COMPASS_MIN_HEIGHT ?? 640;
const SAVE_DEBOUNCE_DELAY = 500; // 500ms delay for save operations

/**
 * The app's HTML shell which is the output of `./src/index.html`
 * created by the `build:pages` gulp task.
 */
const DEFAULT_URL =
  process.env.COMPASS_INDEX_RENDERER_URL ||
  pathToFileURL(path.join(__dirname, 'index.html')).toString();

const DEFAULT_WEB_PREFERENCES: WebPreferences = {
  nodeIntegration: true,
  contextIsolation: false,
  nodeIntegrationInWorker: false,
  preload: path.join(__dirname, 'preload.js'),
};

const DEFAULT_WINDOW_OPTIONS: BrowserWindowConstructorOptions = {
  width: DEFAULT_WIDTH,
  height: DEFAULT_HEIGHT,
  minWidth: Number(MIN_WIDTH),
  minHeight: Number(MIN_HEIGHT),
  /**
   * On Windows and macOS, this will be set automatically to the optimal
   * app icon.  Only on Linux do we need to set this explictly.
   *
   * @see https://jira.mongodb.org/browse/COMPASS-586
   */
  icon: process.platform === 'linux' ? COMPASS_ICON : undefined,
  show: !!process.env.DEBUG_MAIN_WINDOW,
  backgroundColor: '#ffffff',
};

type EarlyWindow = {
  window: BrowserWindow;
  readyToShow: Promise<unknown>;
  /** Lets the page run the application */
  setReady: () => void;
};

declare global {
  /** The window that startup/early-window.js opened before this code was loaded */
  var compassEarlyWindow: EarlyWindow | undefined;
}

function takeEarlyWindow(): EarlyWindow | undefined {
  const early = globalThis.compassEarlyWindow;
  globalThis.compassEarlyWindow = undefined;
  return early?.window.isDestroyed() ? undefined : early;
}

async function showWindowWhenReady(
  bw: BrowserWindow,
  readyToShow: Promise<unknown>,
  isMaximized?: boolean,
  isFullScreen?: boolean
) {
  await readyToShow;
  if (isMaximized) {
    // win.maximize() maximizes the window.
    // This will also show (but not focus) the window if it isn't being displayed already.
    bw.maximize();
    bw.focus();
    return;
  }

  if (isFullScreen) {
    bw.setFullScreen(true);
  }

  bw.show();
}

type WindowSize = Pick<Rectangle, 'width' | 'height'>;

const restoredWindowSizes = new WeakMap<
  BrowserWindow,
  { saved: WindowSize; initial: WindowSize }
>();

/**
 * Save window bounds to preferences
 */
async function saveWindowBounds(
  window: BrowserWindow,
  compassApp: typeof CompassApplication
) {
  try {
    const bounds = window.getBounds();
    const isMaximized = window.isMaximized();
    const isFullScreen = window.isFullScreen();
    const restored = restoredWindowSizes.get(window);
    const normalBounds = restored ? window.getNormalBounds() : bounds;
    const size = getWindowSizeToSave(normalBounds, restored);
    if (restored && size !== restored.saved) {
      restoredWindowSizes.delete(window);
    }

    await compassApp.preferences.savePreferences({
      windowBounds: {
        x: bounds.x,
        y: bounds.y,
        width: size.width,
        height: size.height,
        isMaximized,
        isFullScreen,
      },
    });
  } catch (err) {
    log.warn(
      mongoLogId(1_001_000_378),
      'Window Manager',
      'Failed to save window bounds',
      { message: (err as Error).message }
    );
  }
}

/**
 * Returns true if at least 100px of the window is visible on a connected display.
 * When a secondary monitor is disconnected, saved coordinates can land entirely
 * off-screen; this guard lets us fall back to Electron's default centering instead.
 */
export function isOnScreen(bounds: {
  x: number;
  y: number;
  width: number;
  height: number;
}): boolean {
  const MIN_VISIBLE = 100;
  return electronScreen.getAllDisplays().some(({ workArea }) => {
    return (
      bounds.x + bounds.width >= workArea.x + MIN_VISIBLE &&
      bounds.x <= workArea.x + workArea.width - MIN_VISIBLE &&
      bounds.y + bounds.height >= workArea.y + MIN_VISIBLE &&
      bounds.y <= workArea.y + workArea.height - MIN_VISIBLE
    );
  });
}

export function getWindowSizeToSave(
  current: WindowSize,
  restored?: { saved: WindowSize; initial: WindowSize }
): WindowSize {
  if (
    restored &&
    current.width === restored.initial.width &&
    current.height === restored.initial.height
  ) {
    return restored.saved;
  }
  return current;
}

/**
 * Get saved window bounds from preferences
 */
function getSavedWindowBounds(compassApp: typeof CompassApplication) {
  const windowBounds =
    compassApp.preferences.getPreferences().windowBounds ?? {};
  const { width, height, x, y, ...rest } = windowBounds;
  const size = {
    width: width ?? DEFAULT_WIDTH,
    height: height ?? DEFAULT_HEIGHT,
  };

  const hasSavedSize = width !== undefined || height !== undefined;

  // Only restore position if the window would still be visible on a connected display.
  if (x !== undefined && y !== undefined && isOnScreen({ x, y, ...size })) {
    return { ...rest, ...size, x, y, hasSavedSize };
  }

  return { ...rest, ...size, hasSavedSize };
}

export function fitEarlyWindowBounds(
  bounds: WindowSize & Partial<Pick<Rectangle, 'x' | 'y'>>,
  currentBounds: Rectangle,
  hasSavedSize = false
) {
  // Saved coordinates may be unavailable on Wayland even for a secondary
  // display. Only the default size is limited to the startup display.
  const displays = hasSavedSize ? electronScreen.getAllDisplays() : [];
  const fittingDisplay = displays.find(
    ({ workArea }) =>
      bounds.width <= workArea.width && bounds.height <= workArea.height
  );
  const workArea = hasSavedSize
    ? (fittingDisplay?.workArea ??
      displays.reduce(
        (largest, { workArea }) =>
          workArea.width * workArea.height > largest.width * largest.height
            ? workArea
            : largest,
        { width: 0, height: 0 }
      ))
    : electronScreen.getDisplayMatching(currentBounds).workArea;
  return {
    ...bounds,
    width: Math.max(Number(MIN_WIDTH), Math.min(bounds.width, workArea.width)),
    height: Math.max(
      Number(MIN_HEIGHT),
      Math.min(bounds.height, workArea.height)
    ),
  };
}

/**
 * Call me instead of using `new BrowserWindow()` directly because i'll:
 *
 * 1. Make sure the window is the right size
 * 2. Doesn't load a blank screen
 * 3. Overrides `window.open` so we have control over message passing via URL's
 *
 *
 * @param {Object} opts - Smaller subset of [`BrowserWindow#options`][0].
 * @return {BrowserWindow}
 * [0]: http://git.io/vnwTY
 */
function showConnectWindow(
  compassApp: typeof CompassApplication,
  {
    rendererUrl = DEFAULT_URL,
    mongodbUrl,
    connectionId,
    ...opts
  }: Partial<
    BrowserWindowConstructorOptions & {
      rendererUrl: string;
      mongodbUrl: string;
      connectionId: string;
    }
  > = {}
): BrowserWindow {
  // Get saved window bounds
  const { isMaximized, isFullScreen, hasSavedSize, ...bounds } =
    getSavedWindowBounds(compassApp);

  const webPreferences: WebPreferences = {
    ...DEFAULT_WEB_PREFERENCES,
    ...opts.webPreferences,
  };

  const windowOpts = {
    ...DEFAULT_WINDOW_OPTIONS,
    ...bounds,
    ...opts,
    webPreferences,
  };

  const primaryDisplay = electronScreen.getPrimaryDisplay();
  log.info(
    mongoLogId(1_001_000_380),
    'Window Manager',
    'Creating new browser window',
    {
      options: windowOpts,
      screenSize: {
        width: primaryDisplay.workAreaSize.width,
        height: primaryDisplay.workAreaSize.height,
      },
    }
  );

  debug('creating new main window:', windowOpts);
  const early =
    rendererUrl === DEFAULT_URL && Object.keys(opts).length === 0
      ? takeEarlyWindow()
      : undefined;
  let window: BrowserWindow | null =
    early?.window ?? new BrowserWindow(windowOpts);
  if (early) {
    early.window.setMinimumSize(Number(MIN_WIDTH), Number(MIN_HEIGHT));
    early.window.setIcon(COMPASS_ICON);
    // setBounds can re-expand the hidden window beyond the work area.
    const fitted = fitEarlyWindowBounds(
      bounds,
      early.window.getBounds(),
      hasSavedSize
    );
    early.window.setBounds(fitted);
    if (hasSavedSize) {
      const restored = {
        saved: bounds,
        initial: early.window.getNormalBounds(),
      };
      restoredWindowSizes.set(early.window, restored);
      void early.readyToShow.then(() => {
        if (!early.window.isDestroyed()) {
          restored.initial = early.window.getNormalBounds();
        }
      });
    }
  }
  if (mongodbUrl) {
    registerMongoDbUrlForBrowserWindow(window, mongodbUrl);
  }
  if (connectionId) {
    registerConnectionIdForBrowserWindow(window, connectionId);
  }

  enable(window.webContents);
  const unsubscribeProxyListenerPromise = compassApp.setupProxySupport(
    window.webContents.session,
    'BrowserWindow'
  );

  compassApp.emit('new-window', window);

  // Set up window state persistence
  let saveTimeoutId: NodeJS.Timeout | null = null;
  const debouncedSaveWindowBounds = () => {
    if (saveTimeoutId) {
      clearTimeout(saveTimeoutId);
    }
    saveTimeoutId = setTimeout(() => {
      if (window && !window.isDestroyed()) {
        void saveWindowBounds(window, compassApp);
      }
      saveTimeoutId = null;
    }, SAVE_DEBOUNCE_DELAY); // Debounce to avoid too frequent saves
  };

  // Save window bounds when moved or resized
  window.on('move', debouncedSaveWindowBounds);
  window.on('moved', debouncedSaveWindowBounds);
  window.on('resize', debouncedSaveWindowBounds);
  window.on('resized', debouncedSaveWindowBounds);
  window.on('maximize', debouncedSaveWindowBounds);
  window.on('unmaximize', debouncedSaveWindowBounds);
  window.on('enter-full-screen', debouncedSaveWindowBounds);
  window.on('leave-full-screen', debouncedSaveWindowBounds);

  const onWindowClosed = () => {
    debug('Window closed. Dereferencing.');
    if (saveTimeoutId) {
      clearTimeout(saveTimeoutId);
    }
    window = null;
    void unsubscribeProxyListenerPromise.then((unsubscribe) => unsubscribe());
  };

  window.once('closed', onWindowClosed);

  debug(`Loading page ${rendererUrl} in main window`);

  void showWindowWhenReady(
    window,
    early?.readyToShow ?? once(window, 'ready-to-show'),
    isMaximized,
    isFullScreen
  );

  if (early) {
    early.setReady();
  } else {
    void window.loadURL(rendererUrl);
  }

  /**
   * Open all external http links in the system's web browser.
   */
  window.webContents.setWindowOpenHandler((details) => {
    try {
      const { protocol } = new URL(details.url);
      if (['http:', 'https:'].includes(protocol)) {
        void shell.openExternal(details.url);
      } else {
        throw new Error('Trying to open a non-http url: ' + details.url);
      }
    } catch (err) {
      log.warn(
        mongoLogId(1_001_000_429),
        'Window Manager',
        'Failed to open external url',
        { error: (err as Error).message }
      );
      // Do nothing if it's not a URL
    }
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', function (e, url) {
    e.preventDefault();
    debug(
      `Blocked navigation to url ${url} in main window. Make sure links are opened in a different window with _target="blank".`
    );
  });

  const crashedWindow = window;
  window.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') {
      return;
    }

    log.error(
      mongoLogId(1_001_000_433),
      'Window Manager',
      'Render process gone',
      {
        reason: details.reason,
        exitCode: details.exitCode,
      }
    );

    track('Render Process Gone', {
      reason: details.reason,
      exit_code: details.exitCode,
    });

    void offerReloadAfterCrash(crashedWindow, details.reason);
  });

  return window;
}

// Without this a crashed window stays empty and gives no hint what happened
async function offerReloadAfterCrash(window: BrowserWindow, reason: string) {
  if (window.isDestroyed()) return;
  const { response } = await dialog.showMessageBox(window, {
    type: 'error',
    message:
      reason === 'oom'
        ? 'This window ran out of memory'
        : 'This window stopped working',
    detail:
      'Unsaved changes are lost. Your saved connections, queries and diagrams are safe.',
    buttons: ['Reload', 'Close window'],
    defaultId: 0,
    cancelId: 1,
  });
  if (window.isDestroyed()) return;
  if (response === 0) window.webContents.reload();
  else window.destroy();
}

const onFindInPage = (
  evt: HadronIpcMainEvent,
  searchTerm: string,
  opt: FindInPageOptions = {}
) => {
  evt.sender.findInPage(searchTerm, opt);
};

const onStopFindInPage = (
  evt: HadronIpcMainEvent,
  action: 'clearSelection' | 'keepSelection' | 'activateSelection'
) => {
  evt.sender.stopFindInPage(action);
};

/**
 * Respond to events relevant to BrowserWindow management from the renderer
 * process.
 *
 * Certain Electron API's are only accessible in the main process.
 * These are exposed via IPC so that renderer processes can access
 * those API's.
 */

async function onAppReady() {
  // install development tools (devtron, react tools) if in development mode
  if (process.env.NODE_ENV === 'development') {
    debug('Activating Compass specific devtools...');
    const { default: installDevtools, REACT_DEVELOPER_TOOLS } =
      await import('electron-devtools-installer');
    try {
      // @ts-expect-error typescript is right and default export from
      // electron-devtools-installer is not a function, but because we're
      // passing this code through the bundler it all works fine. In theory we
      // should switch tsconfing to moduleResolution: bundler to fix this, on
      // practice switching to anything that prefers esm over cjs causes a lot
      // of code to stop compiling because types are not being resolved
      // correctly, so we're just ignoring this error for now
      await installDevtools(REACT_DEVELOPER_TOOLS);
    } catch {
      // noop
    }
  }
}

class CompassWindowManager {
  private static initPromise: Promise<void> | null = null;

  private static async _init(compassApp: typeof CompassApplication) {
    electronApp.on('before-quit', function () {
      const first = BrowserWindow.getAllWindows()[0];
      if (first) {
        debug('sending `app:quit` msg');
        first.webContents.send('app:quit');
        // Save window bounds before quitting
        void saveWindowBounds(first, compassApp);
      }
    });

    electronApp.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        electronApp.quit();
      }
    });

    compassApp.on('show-connect-window', () => {
      showConnectWindow(compassApp);
    });

    ipcMain?.respondTo({
      'app:find-in-page': onFindInPage,
      'app:stop-find-in-page': onStopFindInPage,
      'compass:error:fatal'(_evt, meta) {
        ipcMain?.broadcast('compass:error:fatal', meta);
      },
      'compass:log'(_evt, meta) {
        ipcMain?.broadcast('compass:log', meta);
      },
      'test:show-connect-window': () => void showConnectWindow(compassApp),
      'app:connect-in-new-window': (event, connectionId: string) =>
        void showConnectWindow(compassApp, { connectionId }),
    });

    ipcMain?.handle('compass:get-window-auto-connect-preferences', (evt) => {
      const bw = BrowserWindow.fromWebContents(evt.sender);
      return getWindowAutoConnectPreferences(bw, compassApp.preferences);
    });

    ipcMain?.on('show-file', (evt, filename: string) => {
      shell.showItemInFolder(filename);
    });

    // To resize an electron window you have to do it from the main process.
    // This is here so that the e2e tests can resize the window from the
    // renderer process.
    ipcMain?.handle(
      'compass:maximize',
      (evt, width: number, height: number) => {
        const window = BrowserWindow.fromWebContents(evt.sender);
        if (width && height) {
          window?.setSize(width, height);
        } else {
          window?.maximize();
        }
        const [newWidth, newHeight] = window?.getSize() ?? [];
        return window ? { width: newWidth, height: newHeight } : null;
      }
    );

    await electronApp.whenReady();
    await onAppReady();

    // Start listening to the macOS activate event only after first Compass window
    // is shown. Otherwise activate can happen on application start and cause
    // multiple Compass windows to appear
    electronApp.on('activate', (evt, hasVisibleWindows) => {
      if (!hasVisibleWindows) {
        showConnectWindow(compassApp);
      }
    });
    uninstallEarlyOpenUrlListener();
    electronApp.on('open-url', (evt, url) => {
      evt.preventDefault();
      showConnectWindow(compassApp, { mongodbUrl: url });
    });

    showConnectWindow(compassApp, { mongodbUrl: earlyOpenUrls.shift() });
    // Handle the very unlikely case that multiple open-url events arrived before
    // this point by opening.
    for (const url of earlyOpenUrls) {
      showConnectWindow(compassApp, { mongodbUrl: url });
    }
  }

  static init(app: typeof CompassApplication): Promise<void> {
    return (this.initPromise ??= this._init(app));
  }
}

export { CompassWindowManager };
