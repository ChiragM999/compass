import React from 'react';
import { registerCompassPlugin } from '@mongodb-js/compass-app-registry';
import { dataServiceLocator } from '@mongodb-js/compass-connections/provider';
import { mongoDBInstanceLocator } from '@mongodb-js/compass-app-stores/provider';
import type { WorkspacePlugin } from '@mongodb-js/workspace-info';
import { PerformanceComponent } from './components';
import CurrentOpStore from './stores/current-op-store';
import ServerStatsStore from './stores/server-stats-graphs-store';
import TopStore from './stores/top-store';
import {
  WorkspaceName,
  ServerStatsPluginTitleComponent,
} from './plugin-tab-title';

type PerformancePluginInitialProps = Record<string, never>;

const WorkspaceTab: WorkspacePlugin<typeof WorkspaceName> = {
  name: WorkspaceName,
  provider: registerCompassPlugin(
    {
      name: WorkspaceName,
      component: function PerformanceProvider({ children }) {
        return React.createElement(React.Fragment, null, children);
      },
      activate(
        _initialProps: PerformancePluginInitialProps,
        { dataService, instance, localAppRegistry },
        { on, cleanup }
      ) {
        // The stores are shared by all performance tabs and only one tab is
        // mounted at a time: point them at the server of the tab that is shown
        // TODO(COMPASS-7416): create the stores per tab instead
        on(localAppRegistry, 'performance-tab-shown', () => {
          CurrentOpStore.onActivated(dataService);
          ServerStatsStore.onActivated(dataService);
          TopStore.onActivated(dataService, instance);
        });

        return { store: {}, deactivate: cleanup };
      },
    },
    {
      dataService: dataServiceLocator,
      instance: mongoDBInstanceLocator,
    }
  ),
  content: PerformanceComponent,
  header: ServerStatsPluginTitleComponent,
};

export { WorkspaceTab };
export { default as d3 } from './d3';
