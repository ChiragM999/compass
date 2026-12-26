import {
  QueryHistoryFiles,
  createFieldValueFileReader,
  getStoragePath,
} from '@mongodb-js/compass-user-data';
import { ipcMain } from '@mongodb-js/hadron-ipc';
import { createLogger } from '@mongodb-js/compass-logging';
import { Preferences } from './preferences';
import type {
  AllPreferences,
  PreferenceStateInformation,
  UserConfigurablePreferences,
  UserPreferences,
  CompassRunningEnvironment,
} from './preferences-schema';
import type { PreferenceSandboxProperties } from './preferences';
import type { ParsedGlobalPreferencesResult } from './global-config';

import type { PreferencesSafeStorage } from './preferences-persistent-storage';
import { PersistentStorage } from './preferences-persistent-storage';
import { InMemoryStorage } from './preferences-in-memory-storage';
import { updateQueryHistoryFiles } from './query-history-preferences';
import { getActiveUser, type PreferencesAccess } from '.';

const compassPreferencesLogger = createLogger('COMPASS-PREFERENCES');
let preferencesSingleton: Preferences | undefined;

export async function setupPreferences(
  globalPreferences: ParsedGlobalPreferencesResult,
  safeStorage: PreferencesSafeStorage,
  runningEnvironment: CompassRunningEnvironment = 'desktop'
): Promise<PreferencesAccess> {
  if (preferencesSingleton) {
    throw new Error('Preferences setup already been called!');
  }

  const preferencesStorage =
    process.env.COMPASS_TEST_USE_PREFERENCES_SANDBOX === 'true'
      ? new InMemoryStorage()
      : new PersistentStorage(undefined, safeStorage);

  const preferences = (preferencesSingleton = new Preferences({
    logger: compassPreferencesLogger,
    globalPreferences,
    preferencesStorage,
    runningEnvironment,
  }));

  await preferences.setupStorage();

  if (!ipcMain) {
    // Ignore missing ipc if COMPASS_TEST_ env is set, this means that we are in
    // a test environment where it's expected not to have ipc
    if (process.env.COMPASS_TEST_USE_PREFERENCES_SANDBOX === 'true') {
      return preferencesMain;
    }
    throw new Error('Trying to setup preferences in unsupported environments');
  }

  preferences.onPreferencesChanged(
    (changedPreferencesValues: Partial<AllPreferences>) => {
      ipcMain?.broadcast(
        'compass:preferences-changed',
        changedPreferencesValues
      );
    }
  );

  const history =
    runningEnvironment === 'desktop'
      ? new QueryHistoryFiles(
          () => preferences.getPreferences(),
          (size) =>
            ipcMain?.broadcast('compass:query-history-size-changed', size),
          undefined,
          (id) => ipcMain?.broadcast('compass:query-history-removed', id)
        )
      : undefined;

  ipcMain.handle(
    'compass:save-preferences',
    async (event: unknown, attributes: Partial<AllPreferences>) => {
      const previousLimit = preferences.getPreferences().queryHistoryLimit;
      const next = await preferences.savePreferences(attributes);
      if (history) {
        await updateQueryHistoryFiles(
          history,
          attributes,
          previousLimit,
          next.queryHistoryLimit
        );
      }
      return next;
    }
  );

  if (runningEnvironment === 'desktop') {
    const reader = () => createFieldValueFileReader(getStoragePath());
    ipcMain.handle('compass:field-values-path', () => reader().path);
    ipcMain.handle('compass:field-values-read', () => reader().read());
  }

  if (history) {
    ipcMain.handle(
      'compass:query-history-add',
      (_event, id: string, record: string, keepValues: boolean) =>
        history.add(id, record, keepValues)
    );
    ipcMain.handle(
      'compass:query-history-snapshot',
      (_event, revision?: number) => history.snapshot(revision)
    );
    ipcMain.handle(
      'compass:query-history-has',
      (_event, id: string, source: 'archive' | 'recent') =>
        history.has(id, source)
    );
    ipcMain.handle(
      'compass:query-history-write-recent',
      (_event, id: string, record: string, existing: boolean) =>
        history.writeRecent(id, record, existing)
    );
    ipcMain.handle(
      'compass:query-history-remove-recent',
      (_event, id: string) => history.removeRecent(id)
    );
    ipcMain.handle('compass:query-history-remove', (_event, id: string) =>
      history.remove(id)
    );
    ipcMain.handle('compass:query-history-clear', () => history.clear());
    ipcMain.handle('compass:query-history-size', () => history.size());
  }

  ipcMain.handle('compass:get-preferences', () => {
    return preferences.getPreferences();
  });

  ipcMain.handle('compass:get-preference-states', () => {
    return preferences.getPreferenceStates();
  });

  ipcMain.handle('compass:get-settings-ui-preferences', () => {
    return preferences.getSettingsUIPreferences();
  });

  ipcMain.handle('compass:get-preference-sandbox-properties', () => {
    return preferences.getPreferenceSandboxProperties();
  });
  return preferencesMain;
}

const makePreferenceMain = (
  preferences: () => Preferences | undefined
): PreferencesAccess => ({
  async savePreferences(
    attributes: Partial<UserPreferences>
  ): Promise<AllPreferences> {
    return (
      preferences()?.savePreferences?.(attributes) ?? ({} as AllPreferences)
    );
  },
  // eslint-disable-next-line @typescript-eslint/require-await
  async refreshPreferences(): Promise<AllPreferences> {
    return preferences()?.getPreferences?.() ?? ({} as AllPreferences);
  },
  getPreferences(): AllPreferences {
    return preferences()?.getPreferences?.() ?? ({} as AllPreferences);
  },
  // eslint-disable-next-line @typescript-eslint/require-await
  async getSettingsUIPreferences(): Promise<
    Partial<UserConfigurablePreferences>
  > {
    return preferences()?.getSettingsUIPreferences?.() ?? {};
  },
  // eslint-disable-next-line @typescript-eslint/require-await
  async getPreferenceStates(): Promise<PreferenceStateInformation> {
    return preferences()?.getPreferenceStates() ?? {};
  },
  onPreferenceValueChanged<K extends keyof AllPreferences>(
    preferenceName: K,
    callback: (value: AllPreferences[K]) => void
  ): () => void {
    return (
      preferences()?.onPreferencesChanged?.(
        (preferences: Partial<AllPreferences>) => {
          if (Object.keys(preferences).includes(preferenceName)) {
            return callback((preferences as AllPreferences)[preferenceName]);
          }
        }
      ) ??
      (() => {
        /* no fallback */
      })
    );
  },
  async createSandbox(): Promise<PreferencesAccess> {
    const props = await preferences()?.getPreferenceSandboxProperties();
    return createSandboxAccessFromProps(props);
  },
  getPreferencesUser() {
    const prefs = preferences();
    if (!prefs) {
      throw new Error('Can not get user');
    }
    return getActiveUser(prefs);
  },
});
export async function createSandboxAccessFromProps(
  props: PreferenceSandboxProperties | undefined
): Promise<PreferencesAccess> {
  const sandbox = await Preferences.CreateSandbox(
    props,
    compassPreferencesLogger
  );
  return makePreferenceMain(() => sandbox);
}
export const preferencesMain: PreferencesAccess = makePreferenceMain(
  () => preferencesSingleton
);
