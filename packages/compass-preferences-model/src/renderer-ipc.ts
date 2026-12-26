import type {
  FieldValueFileReadResult,
  QueryHistoryTransport,
} from '@mongodb-js/compass-user-data';
import { createFieldValueCatalog } from '@mongodb-js/compass-user-data';
import type { HadronIpcRenderer } from '@mongodb-js/hadron-ipc';
import { ipcRenderer } from '@mongodb-js/hadron-ipc';
import type {
  AllPreferences,
  PreferenceStateInformation,
  UserConfigurablePreferences,
  UserPreferences,
} from './preferences-schema';
import type { PreferenceSandboxProperties } from './preferences';
import { createSandboxAccessFromProps } from './setup-preferences';
import { getActiveUser, type PreferencesAccess } from '.';

/**
 * API to communicate with preferences from the electron renderer process.
 */
export const makePreferencesIpc = (
  ipcRenderer: HadronIpcRenderer | undefined
) => {
  if (!ipcRenderer) {
    throw new Error('IPC not available');
  }

  let cachedPreferences = {} as AllPreferences;
  let inflightCacheRefresh: Promise<AllPreferences> | undefined;
  async function refreshCachedPreferences(): Promise<AllPreferences> {
    inflightCacheRefresh = ipcRenderer!.invoke('compass:get-preferences');
    cachedPreferences = await inflightCacheRefresh;
    inflightCacheRefresh = undefined;
    return cachedPreferences;
  }
  void refreshCachedPreferences();
  ipcRenderer.on(
    'compass:preferences-changed',
    () =>
      void refreshCachedPreferences().catch(() => {
        /* ignore */
      })
  );

  function getPreferences(): AllPreferences {
    return { ...cachedPreferences };
  }

  // Every open collection tab listens, one IPC listener serves all of them.
  const ipc = ipcRenderer;
  function sharedListener<T>(channel: string) {
    const listeners = new Set<(value: T) => void>();
    const handler = (_event: unknown, value: T) => {
      for (const listener of [...listeners]) listener(value);
    };
    return (listener: (value: T) => void) => {
      if (!listeners.size) ipc.on(channel, handler);
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener) && !listeners.size) {
          ipc.removeListener(channel, handler);
        }
      };
    };
  }
  const sizeChanged = sharedListener<number>(
    'compass:query-history-size-changed'
  );
  const recentsRemoved = sharedListener<string | undefined>(
    'compass:query-history-removed'
  );

  const queryHistory: QueryHistoryTransport = {
    add: (id, record, keepValues) =>
      ipcRenderer.invoke('compass:query-history-add', id, record, keepValues),
    snapshot: (revision) =>
      ipcRenderer.invoke('compass:query-history-snapshot', revision),
    clear: () => ipcRenderer.invoke('compass:query-history-clear'),
    has: (id, source) =>
      ipcRenderer.invoke('compass:query-history-has', id, source),
    writeRecent: (id, record, existing) =>
      ipcRenderer.invoke(
        'compass:query-history-write-recent',
        id,
        record,
        existing
      ),
    removeRecent: (id) =>
      ipcRenderer.invoke('compass:query-history-remove-recent', id),
    remove: (id) => ipcRenderer.invoke('compass:query-history-remove', id),
    size: () => ipcRenderer.invoke('compass:query-history-size'),
    onSizeChanged: (listener) => sizeChanged(listener),
    onRecentsRemoved: (listener) => recentsRemoved(listener),
  };

  return {
    queryHistory,
    fieldValues: createFieldValueCatalog({
      path: () => ipcRenderer.invoke('compass:field-values-path'),
      read: (): Promise<FieldValueFileReadResult> =>
        ipcRenderer.invoke('compass:field-values-read'),
    }),
    async savePreferences(
      attributes: Partial<UserPreferences>
    ): Promise<AllPreferences> {
      await ipcRenderer.invoke('compass:save-preferences', attributes);
      return await refreshCachedPreferences();
    },
    refreshPreferences(): Promise<AllPreferences> {
      return refreshCachedPreferences();
    },
    getPreferences,
    getSettingsUIPreferences(): Promise<Partial<UserConfigurablePreferences>> {
      return ipcRenderer.invoke('compass:get-settings-ui-preferences');
    },
    getPreferenceStates(): Promise<PreferenceStateInformation> {
      return ipcRenderer.invoke('compass:get-preference-states');
    },
    onPreferenceValueChanged<K extends keyof AllPreferences>(
      preferenceName: K,
      callback: (value: AllPreferences[K]) => void
    ): () => void {
      let isUnsubscribed = false;
      const listener = (_: unknown, changedPreferences: AllPreferences) => {
        // Ensure that .getPreferences() calls return the right value inside the callback.
        Object.assign(cachedPreferences, changedPreferences);
        if (Object.keys(changedPreferences).includes(preferenceName)) {
          return callback(changedPreferences[preferenceName]);
        }
      };

      // Account for the possibility that we are currently refreshing
      // preferences, which may update the value of this preference in the
      // renderer cache, but not result in a call to
      // compass:preferences-changed (because that call was the one which
      // triggered the refresh).
      void inflightCacheRefresh?.then((preferences) => {
        if (!isUnsubscribed) listener({}, preferences);
      });

      ipcRenderer.on('compass:preferences-changed', listener);
      return () => {
        isUnsubscribed = true;
        ipcRenderer.removeListener('compass:preferences-changed', listener);
      };
    },
    async createSandbox(): Promise<PreferencesAccess> {
      const props: PreferenceSandboxProperties | undefined =
        await ipcRenderer.invoke('compass:get-preference-sandbox-properties');
      return createSandboxAccessFromProps(props);
    },
    getPreferencesUser() {
      return getActiveUser({ getPreferences });
    },
  };
};

export const preferencesIpc: PreferencesAccess | undefined = ipcRenderer
  ? makePreferencesIpc(ipcRenderer)
  : undefined;
