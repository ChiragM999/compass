import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model/provider';
import type { ConnectionsService } from '@mongodb-js/compass-connections/provider';
import type { TrackFunction } from '@mongodb-js/compass-telemetry/provider';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import type { MongoDBInstancesManager } from '@mongodb-js/compass-app-stores/provider';
import { applyMiddleware, createStore } from 'redux';
import thunk from 'redux-thunk';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import {
  type applyLayout,
  openToast as _openToast,
} from '@mongodb-js/compass-components';
import type { WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import type { DataModelStorageService } from '../provider';
import type { DataModelingExtraArgs } from './reducer';
import reducer from './reducer';
import { selectIsAnalysisInProgress } from './analysis-process';
import { selectIsSaveFailed } from './diagram';

export type DataModelingStoreOptions = {
  openToast?: typeof _openToast;
};

export type DataModelingStoreServices = {
  preferences: PreferencesAccess;
  connections: ConnectionsService;
  instanceManager: MongoDBInstancesManager;
  dataModelStorage: DataModelStorageService;
  track: TrackFunction;
  logger: Logger;
  workspaces: Pick<WorkspacesService, 'onTabClose' | 'onTabReplace'>;
  layout?: typeof applyLayout;
};

export function activateDataModelingStore(
  { openToast = _openToast }: DataModelingStoreOptions,
  services: DataModelingStoreServices,
  { cleanup, addCleanup }: ActivateHelpers
) {
  const activeAnalysisRef: DataModelingExtraArgs['activeAnalysisRef'] = {
    current: null,
  };
  const cancelExportControllerRef: DataModelingExtraArgs['cancelExportControllerRef'] =
    { current: null };
  const store = createStore(
    reducer,
    applyMiddleware(
      thunk.withExtraArgument<DataModelingExtraArgs>({
        ...services,
        activeAnalysisRef,
        cancelExportControllerRef,
        openToast,
      })
    )
  );

  const unsubscribe = store.subscribe(() => {
    const run = activeAnalysisRef.current;
    if (run && run.log.id !== store.getState().analysisProgress.log?.id) {
      run.controller.abort();
      run.stopUpdates();
      activeAnalysisRef.current = null;
    }
  });

  const canDestroyTab = () => {
    const state = store.getState();
    return !selectIsAnalysisInProgress(state) && !selectIsSaveFailed(state);
  };
  addCleanup(services.workspaces.onTabClose?.(canDestroyTab));
  addCleanup(services.workspaces.onTabReplace?.(canDestroyTab));

  addCleanup(() => {
    unsubscribe();
    // Abort any ongoing analysis and exporting when deactivated.
    activeAnalysisRef.current?.controller.abort();
    activeAnalysisRef.current?.stopUpdates();
    activeAnalysisRef.current = null;
    cancelExportControllerRef.current?.abort();
  });

  return { store, deactivate: cleanup };
}
