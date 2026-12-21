import React from 'react';
import thunk from 'redux-thunk';
import { type Logger } from '@mongodb-js/compass-logging/provider';
import type {
  ConnectionInfoRef,
  DataService,
} from '@mongodb-js/compass-connections/provider';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import type { TrackFunction } from '@mongodb-js/compass-telemetry';
import { applyMiddleware, createStore } from 'redux';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type { WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import {
  Themes,
  ThemeProvider,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import reducer, {
  initialShellState,
  destroyCurrentRuntime,
  loadHistory,
} from './stores/store';
import TabShell from './components/compass-shell/tab-compass-shell';
import { HistoryStorage } from './modules/history-storage';

const DARK_SHELL_THEME = { theme: Themes.Dark, enabled: true };
const LIGHT_SHELL_THEME = { theme: Themes.Light, enabled: true };

type ShellPluginProps = {
  runtimeId?: string;
  initialEvaluate?: string | string[];
  initialInput?: string;
};

export function ShellPlugin(props: ShellPluginProps) {
  const followsCompassTheme = usePreference('shellFollowsCompassTheme');
  const compassDarkMode = useDarkMode();
  const isLightTheme = followsCompassTheme && !compassDarkMode;
  return (
    <ThemeProvider theme={isLightTheme ? LIGHT_SHELL_THEME : DARK_SHELL_THEME}>
      <TabShell {...props} />
    </ThemeProvider>
  );
}

export type ShellPluginServices = {
  logger: Logger;
  track: TrackFunction;
  dataService: DataService;
  preferences: PreferencesAccess;
  connectionInfo: ConnectionInfoRef;
  workspaces: WorkspacesService;
};

export type ShellPluginExtraArgs = ShellPluginServices & {
  historyStorage: HistoryStorage;
  deviceId: string;
};

export function onActivated(
  initialProps: ShellPluginProps,
  services: ShellPluginServices,
  { addCleanup, cleanup }: ActivateHelpers
) {
  const { preferences, workspaces } = services;
  const deviceId = preferences.getPreferences().telemetryDeviceId ?? 'unknown';

  const store = createStore(
    reducer,
    {
      ...initialShellState,
      runtimeId: initialProps.runtimeId ?? null,
      input: initialProps.initialInput ?? '',
    },
    applyMiddleware(
      thunk.withExtraArgument({
        ...services,
        historyStorage: new HistoryStorage(),
        deviceId,
      })
    )
  );

  setTimeout(() => {
    void store.dispatch(loadHistory());
  });

  addCleanup(
    preferences.onPreferenceValueChanged('enableShell', (enabled) => {
      if (!enabled) {
        store.dispatch(destroyCurrentRuntime());
      }
    })
  );

  function destroyRuntime() {
    store.dispatch(destroyCurrentRuntime());
  }

  addCleanup(
    workspaces.onTabClose?.(() => {
      const { input, isOperationInProgress } = store.getState();
      return !input && !isOperationInProgress;
    })
  );
  addCleanup(workspaces.onTabReplace?.(() => false));
  addCleanup(destroyRuntime);

  // A canceled beforeunload must leave the runtime usable.
  window.addEventListener('unload', destroyRuntime);
  addCleanup(() => {
    window.removeEventListener('unload', destroyRuntime);
  });

  return { store, deactivate: cleanup };
}
