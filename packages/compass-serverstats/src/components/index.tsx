import './index.less';

import React, { useEffect, useSyncExternalStore } from 'react';
import {
  Banner,
  LeafyGreenProvider,
  css,
  cx,
  spacing,
  palette,
  useScrollbars,
  useInitialValue,
} from '@mongodb-js/compass-components';

import {
  useTrackOnChange,
  type TrackFunction,
} from '@mongodb-js/compass-telemetry/provider';
import { useConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import { useLocalAppRegistry } from '@mongodb-js/compass-app-registry';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { realTimeDispatcher } from '../d3';
import DBErrorStore from '../stores/dberror-store';
import ServerStatsStore from '../stores/server-stats-graphs-store';
import TopStore from '../stores/top-store';
import { subscribeToWarnings } from '../stores/warning-changes';
import Actions from '../actions';
import GraphsComponent from './server-stats-graphs-component';
import ListsComponent from './server-stats-lists-component';
import { DBErrorComponent } from './dberror-component';
import { ServerStatsToolbar } from './server-stats-toolbar';
import type { TimeScrubEventDispatcher } from './server-stats-toolbar';

const REFRESH_STATS_INTERVAL_MS = 1000;

const workspaceContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  overflow: 'auto',
});

const workspaceBackgroundStyles = css({
  background: palette.black,
  overflow: 'hidden',
});

const workspaceStyles = css({
  padding: spacing[600],
  marginBottom: spacing[1600],
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-around',
  flexGrow: 1,
  overflow: 'auto',
  minHeight: 0,
  height: '100%',
});

const mongosWarningStyles = css({
  margin: spacing[200],
  marginBottom: 0,
});

function PerformancePanel({
  eventDispatcher,
}: {
  eventDispatcher: TimeScrubEventDispatcher;
}) {
  const pollInBackground = usePreference('pollPerformanceInBackground');

  return (
    <div>
      <DBErrorComponent store={DBErrorStore} />
      <div className={workspaceBackgroundStyles}>
        <div className={workspaceStyles}>
          <section className="rt__graphs-out">
            <GraphsComponent
              eventDispatcher={eventDispatcher}
              interval={REFRESH_STATS_INTERVAL_MS}
              pollInBackground={pollInBackground}
            />
          </section>
          <section className="rt__lists-out">
            <ListsComponent
              interval={REFRESH_STATS_INTERVAL_MS}
              pollInBackground={pollInBackground}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

const getIsMongos = () => Boolean(ServerStatsStore.isMongos);
const getIncompleteData = () => TopStore.topUnableToRetrieveSomeCollections;

function PerformancePanelMsgs() {
  const isMongos = useSyncExternalStore(subscribeToWarnings, getIsMongos);
  const incompleteData = useSyncExternalStore(
    subscribeToWarnings,
    getIncompleteData
  );

  return (
    <div>
      {isMongos && (
        <Banner className={mongosWarningStyles} variant="warning">
          Top command is not available for mongos, some charts may not show any
          data.
        </Banner>
      )}
      {incompleteData && (
        <Banner className={mongosWarningStyles} variant="warning">
          Top command is unable to retrieve information about certain
          collections, resulting in incomplete data being displayed on the
          charts.
        </Banner>
      )}
    </div>
  );
}

/**
 * Renders the entire performance tab, including charts and lists.
 */
function PerformanceComponent() {
  const eventDispatcher = useInitialValue(realTimeDispatcher());
  const connectionInfoRef = useConnectionInfoRef();

  useTrackOnChange(
    (track: TrackFunction) => {
      track('Screen', { name: 'performance' }, connectionInfoRef.current);
    },
    [connectionInfoRef]
  );

  const localAppRegistry = useLocalAppRegistry();

  useEffect(() => {
    localAppRegistry.emit('performance-tab-shown');
    Actions.serverStats();
    Actions.top();
    Actions.currentOp();
    return () => {
      // Reset the store on unmount so that when this is remounted
      // the errors and previous state are reset.
      Actions.restart();
    };
  }, [localAppRegistry]);

  const { className: scrollbarStyles } = useScrollbars();

  return (
    <section className="rt-perf">
      <ServerStatsToolbar eventDispatcher={eventDispatcher} />
      <LeafyGreenProvider darkMode>
        <div className={cx(workspaceContainerStyles, scrollbarStyles)}>
          <PerformancePanelMsgs />
          <PerformancePanel eventDispatcher={eventDispatcher} />
        </div>
      </LeafyGreenProvider>
    </section>
  );
}

export { PerformanceComponent };
