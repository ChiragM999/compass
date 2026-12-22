import type AppRegistry from '@mongodb-js/compass-app-registry';
import type {
  DataService,
  connectionInfoRefLocator,
} from '@mongodb-js/compass-connections/provider';
import { createStore, applyMiddleware } from 'redux';
import { shallowEqual } from 'react-redux';
import {
  closeToast,
  openToast,
  showConfirmation,
} from '@mongodb-js/compass-components';

import thunk from 'redux-thunk';

import type { Collection } from '@mongodb-js/compass-app-stores/provider';
import type {
  ActivateHelpers,
  CompassPlugin,
} from '@mongodb-js/compass-app-registry';
import type { workspacesServiceLocator } from '@mongodb-js/compass-workspaces/provider';
import type {
  ExperimentationServices,
  TrackFunction,
} from '@mongodb-js/compass-telemetry/provider';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import type { AtlasAiService } from '@mongodb-js/compass-generative-ai/provider';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model/provider';
import { ExperimentTestNames } from '@mongodb-js/compass-telemetry/provider';
import { isMockDataGeneratorEligible } from '../mock-data-generator-eligibility';
import { DEFAULT_DOCUMENT_COUNT } from '../components/mock-data-generator-modal/constants';
import { MockDataGeneratorSteps } from '../components/mock-data-generator-modal/types';
import reducer, {
  selectTab,
  collectionMetadataActivationKey,
  collectionMetadataFetched,
  cancelSchemaAnalysis,
  openMockDataGeneratorModal,
  mockDataGeneratorModalClosed,
} from '../modules/collection-tab';
import {
  SCHEMA_ANALYSIS_STATE_INITIAL,
  SCHEMA_ANALYSIS_STATE_ERROR,
  SCHEMA_ANALYSIS_STATE_COMPLETE,
} from '../schema-analysis-types';
import type { CollectionState } from '../modules/collection-tab';

/**
 * Determines if collection has valid schema analysis data.
 * Returns true when analysis is complete and has processed schema data.
 */
export function selectHasSchemaAnalysisData(state: CollectionState): boolean {
  return !!(
    state.schemaAnalysis &&
    state.schemaAnalysis.status === SCHEMA_ANALYSIS_STATE_COMPLETE &&
    Object.keys(state.schemaAnalysis.processedSchema).length > 0
  );
}

/**
 * Determines if schema analysis error is of 'unsupportedState' type.
 * Used for showing specific error messages and disabling certain features.
 */
export function selectHasUnsupportedStateError(
  state: CollectionState
): boolean {
  return (
    state.schemaAnalysis?.status === SCHEMA_ANALYSIS_STATE_ERROR &&
    state.schemaAnalysis?.error?.errorType === 'unsupportedState'
  );
}

/**
 * Determines if collection appears empty (no schema data and not analyzing).
 * Used for UI states and button enabling/disabling.
 */
export function selectIsCollectionEmpty(state: CollectionState): boolean {
  return (
    state.schemaAnalysis?.status === SCHEMA_ANALYSIS_STATE_ERROR &&
    state.schemaAnalysis?.error?.errorType === 'empty'
  );
}

export type CollectionTabOptions = {
  /**
   * Workspace Tab ID
   */
  tabId: string;
  /**
   * Collection namespace
   */
  namespace: string;
  /**
   * View namespace that can be passed when editing view pipeline in the source
   * collection
   */
  editViewName?: string;
};

export type CollectionTabServices = {
  dataService: DataService;
  collection: Collection;
  localAppRegistry: AppRegistry;
  atlasAiService: AtlasAiService;
  workspaces: ReturnType<typeof workspacesServiceLocator>;
  experimentationServices: ExperimentationServices;
  connectionInfoRef: ReturnType<typeof connectionInfoRefLocator>;
  logger: Logger;
  preferences: PreferencesAccess;
  track: TrackFunction;
};

export function activatePlugin(
  { namespace, editViewName, tabId }: CollectionTabOptions,
  services: CollectionTabServices & { globalAppRegistry: AppRegistry },
  { on, cleanup, addCleanup, signal }: ActivateHelpers
): {
  store: ReturnType<typeof createStore>;
  deactivate: () => void;
} {
  const {
    dataService,
    collection: collectionModel,
    localAppRegistry,
    globalAppRegistry,
    atlasAiService,
    workspaces,
    experimentationServices,
    connectionInfoRef,
    logger,
    preferences,
    track,
  } = services;

  if (!collectionModel) {
    throw new Error(
      "Can't activate collection tab plugin without collection model"
    );
  }

  const fakerSchemaGenerationAbortControllerRef = {
    current: undefined,
  };
  const schemaAnalysisAbortControllerRef = {
    current: undefined,
  };
  let isActive = true;
  const store = createStore(
    reducer,
    {
      workspaceTabId: tabId,
      namespace,
      metadata: null,
      editViewName,
      schemaAnalysis: {
        status: SCHEMA_ANALYSIS_STATE_INITIAL,
      },
      mockDataGenerator: {
        isModalOpen: false,
        currentStep: MockDataGeneratorSteps.SCHEMA_CONFIRMATION,
        documentCount: DEFAULT_DOCUMENT_COUNT.toString(),
      },
      fakerSchemaGeneration: {
        status: 'idle',
      },
    },
    applyMiddleware(
      thunk.withExtraArgument({
        dataService,
        collection: collectionModel,
        atlasAiService,
        workspaces,
        localAppRegistry,
        globalAppRegistry,
        experimentationServices,
        connectionInfoRef,
        logger,
        preferences,
        track,
        fakerSchemaGenerationAbortControllerRef,
        schemaAnalysisAbortControllerRef,
      })
    )
  );

  on(localAppRegistry, 'open-create-index-modal', () => {
    store.dispatch(selectTab('Indexes'));
  });

  on(localAppRegistry, 'open-create-search-index-modal', () => {
    store.dispatch(selectTab('Indexes'));
  });

  on(localAppRegistry, 'generate-aggregation-from-query', () => {
    store.dispatch(selectTab('Aggregations'));
  });

  on(localAppRegistry, 'menu-share-schema-json', () => {
    store.dispatch(selectTab('Schema'));
  });

  if (process.env.COMPASS_DISABLE_AI !== '1') {
    on(localAppRegistry, 'open-mock-data-generator-modal', () => {
      void store.dispatch(openMockDataGeneratorModal());
    });

    const handleSchemaAnalysisInvalidated = () => {
      if (
        !isMockDataGeneratorEligible(
          store.getState().metadata,
          preferences.getPreferences()
        )
      ) {
        store.dispatch(cancelSchemaAnalysis());
        store.dispatch(mockDataGeneratorModalClosed());
      }
    };

    for (const preference of [
      'enableGenAIFeatures',
      'enableGenAIFeaturesAtlasOrg',
      'readOnly',
      'enableMockDataGenerator',
    ] as const) {
      addCleanup(
        preferences.onPreferenceValueChanged(
          preference,
          handleSchemaAnalysisInvalidated
        )
      );
    }
  }

  let hasInteracted = false;
  const metadataToastId = `collection-type-changed-${tabId}`;
  const markInteracted = () => {
    hasInteracted = true;
  };
  localAppRegistry.once('collection-tab-interacted', markInteracted);
  const stopTrackingInteraction = () => {
    localAppRegistry.removeListener(
      'collection-tab-interacted',
      markInteracted
    );
  };
  addCleanup(stopTrackingInteraction);

  on(
    localAppRegistry,
    'get-collection-write-blocked',
    (respond: (blocked: boolean) => void) => {
      const { metadata, pendingMetadata } = store.getState();
      respond(!!(metadata?.isReadonly || pendingMetadata?.isReadonly));
    }
  );

  let pluginsBeforeOpen: Set<CompassPlugin> | undefined;
  void collectionModel
    .fetchMetadata({
      dataService,
      onCachedMetadata: editViewName
        ? undefined
        : (metadata) => {
            pluginsBeforeOpen = new Set(
              Object.values(localAppRegistry.plugins)
            );
            store.dispatch(collectionMetadataFetched(metadata));
          },
    })
    .then((metadata) => {
      stopTrackingInteraction();
      if (!isActive) return;
      const previous = store.getState().metadata;
      if (shallowEqual(previous, metadata)) return;

      if (
        pluginsBeforeOpen &&
        previous &&
        collectionMetadataActivationKey(previous) !==
          collectionMetadataActivationKey(metadata)
      ) {
        const existingPlugins = pluginsBeforeOpen;
        const reload = () => {
          // The child stores capture these flags at activation.
          for (const [name, plugin] of Object.entries(
            localAppRegistry.plugins
          )) {
            if (plugin.store === store || existingPlugins.has(plugin)) {
              continue;
            }
            plugin.deactivate?.();
            localAppRegistry.deregisterPlugin(name);
          }
          store.dispatch(collectionMetadataFetched(metadata));
        };
        if (hasInteracted) {
          store.dispatch(collectionMetadataFetched(metadata, true));
          let confirming = false;
          on(localAppRegistry, 'reload-changed-collection-tab', () => {
            if (confirming || store.getState().pendingMetadata !== metadata)
              return;
            confirming = true;
            void showConfirmation({
              title: 'Reload this collection tab?',
              description: 'Unsaved changes in this tab will be lost.',
              buttonText: 'Reload tab',
              variant: 'danger',
              signal,
            })
              .then((confirmed) => {
                if (
                  confirmed &&
                  isActive &&
                  store.getState().pendingMetadata === metadata
                ) {
                  closeToast(metadataToastId);
                  reload();
                }
              })
              .catch((error) => {
                if (isActive) {
                  logger.debug('Failed to reload collection tab', {
                    namespace,
                    error,
                  });
                }
              })
              .finally(() => {
                confirming = false;
              });
          });
          openToast(metadataToastId, {
            title: 'Collection changed',
            variant: 'warning',
            description: 'Reload the tab to use the updated collection type.',
          });
          return;
        }
        reload();
        openToast(metadataToastId, {
          title: 'Collection changed. This tab was reset.',
          variant: 'warning',
          timeout: 5_000,
        });
        return;
      }
      store.dispatch(collectionMetadataFetched(metadata));
    })
    .catch((error) => {
      stopTrackingInteraction();
      logger.debug('Failed to fetch collection metadata', { namespace, error });
    });

  // Assign experiment for Search Activation Program P2
  // Only assign when we're connected to Atlas
  if (connectionInfoRef.current?.atlasMetadata?.clusterName) {
    void experimentationServices
      .assignExperiment(ExperimentTestNames.searchActivationProgramP2, {
        team: 'Search Web Platform',
      })
      .catch((error) => {
        logger.debug(
          'Search Activation Program P2 experiment assignment failed',
          {
            experiment: ExperimentTestNames.searchActivationProgramP2,
            namespace: namespace,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      });
  }

  addCleanup(() => {
    isActive = false;
    closeToast(metadataToastId);
    store.dispatch(cancelSchemaAnalysis());
    store.dispatch(mockDataGeneratorModalClosed());
  });

  return {
    store,
    deactivate: cleanup,
  };
}
