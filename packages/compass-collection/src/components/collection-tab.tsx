import React, { useCallback, useEffect } from 'react';
import { connect } from 'react-redux';
import {
  Banner,
  Button,
  css,
  ErrorBoundary,
  TabNavBar,
} from '@mongodb-js/compass-components';
import toNS from '@mongodb-js/mongodb-ns';
import { useLogger } from '@mongodb-js/compass-logging/provider';
import type { CollectionMetadata } from '@mongodb-js/mongodb-collection-model';
import type { CollectionSubtab } from '@mongodb-js/workspace-info';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import {
  useConnectionInfo,
  useConnectionInfoRef,
  useConnectionSupports,
} from '@mongodb-js/compass-connections/provider';
import {
  ReadOnlyWorkspaceContext,
  usePreference,
} from '@mongodb-js/compass-preferences-model/provider';
import { useApplicationMenu } from '@mongodb-js/compass-electron-menu';
import {
  useGlobalAppRegistry,
  useLocalAppRegistry,
} from '@mongodb-js/compass-app-registry';
import { useIsActiveWorkspaceTab } from '@mongodb-js/compass-workspaces/provider';
import { useSyncAssistantGlobalState } from '@mongodb-js/compass-assistant';
import type { CollectionTabOptions } from '../stores/collection-tab';
import {
  type CollectionState,
  collectionMetadataActivationKey,
  selectTab,
} from '../modules/collection-tab';
import { isMockDataGeneratorEligible as isMockDataGeneratorEligiblePredicate } from '../mock-data-generator-eligibility';
import {
  useCollectionQueryBar,
  useCollectionScopedModals,
  useCollectionSubTabs,
} from './collection-tab-provider';
import CollectionHeader from './collection-header';
import { KeptSubtab, useOnSubtabFailed } from './kept-subtab';

type CollectionSubtabTrackingId =
  Lowercase<CollectionSubtab> extends infer U
    ? U extends string
      ? ReplaceSpacesWithUnderscores<U>
      : never
    : never;

// Switching between these two is common, and rebuilding them is slow
const KEPT_SUBTABS: readonly CollectionSubtab[] = ['Documents', 'Aggregations'];

type ReplaceSpacesWithUnderscores<S extends string> =
  S extends `${infer Head} ${infer Tail}`
    ? `${Head}_${ReplaceSpacesWithUnderscores<Tail>}`
    : S;

function trackingIdForTabName(name: string) {
  return name.toLowerCase().replace(/ /g, '_') as CollectionSubtabTrackingId;
}

function useEnabledMockDataGeneratorEligibility(
  collectionMetadata: CollectionMetadata
) {
  const enableGenAIFeatures = usePreference('enableGenAIFeatures');
  const enableGenAIFeaturesAtlasOrg = usePreference(
    'enableGenAIFeaturesAtlasOrg'
  );
  const readOnly = usePreference('readOnly');
  const enableMockDataGenerator = usePreference('enableMockDataGenerator');
  return isMockDataGeneratorEligiblePredicate(collectionMetadata, {
    enableGenAIFeatures,
    enableGenAIFeaturesAtlasOrg,
    readOnly,
    enableMockDataGenerator,
  });
}

const useMockDataGeneratorEligibility =
  process.env.COMPASS_DISABLE_AI === '1'
    ? () => false
    : useEnabledMockDataGeneratorEligibility;

const collectionStyles = css({
  display: 'flex',
  alignItems: 'stretch',
  height: '100%',
  width: '100%',
});

const collectionContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  height: '100%',
  width: '100%',
});

const collectionModalContainerStyles = css({
  zIndex: 100,
});

// Props from redux
type ConnectionTabConnectedProps = {
  collectionMetadata: CollectionMetadata;
  pendingMetadata?: CollectionMetadata;
  onTabClick: (tab: CollectionSubtab) => void;
};

// TODO(COMPASS-7937): Wrong place for these types and type descriptions
// Props definition when using the component
type ConnectionTabExpectedProps = {
  /**
   * Initial query to be set in the query bar
   */
  initialQuery?: unknown;
  /**
   * Run the initial query for the first page, instead of only filling it in
   */
  applyInitialQuery?: boolean;
  /**
   * Initial saved sggregation (stored on disk) to apply to the agg builder
   */
  initialAggregation?: unknown;
  /**
   * Initial aggregation pipeline to set in the agg builder
   */
  initialPipeline?: unknown[];
  /**
   * Initial stringified aggregation pipeline to set in the agg builder
   */
  initialPipelineText?: string;
  /**
   * Name of the tab being edited
   */
  subTab: CollectionSubtab;
};

// All props available to the component
type CollectionTabProps = Omit<CollectionTabOptions, 'tabId'> &
  ConnectionTabConnectedProps &
  ConnectionTabExpectedProps;

function WithErrorBoundary({
  children,
  name,
  type,
}: {
  children: React.ReactNode;
  name: string;
  type: 'content' | 'header' | 'drawer';
}) {
  const { log, mongoLogId } = useLogger('COMPASS-COLLECTION-TAB-UI');
  const onSubtabFailed = useOnSubtabFailed();
  return (
    <ErrorBoundary
      key={name}
      onError={(error: Error, errorInfo: unknown) => {
        log.error(
          mongoLogId(1001000107),
          'Collection Workspace',
          'Rendering collection tab failed',
          { name, type, error: error.stack, errorInfo }
        );
        onSubtabFailed();
      }}
    >
      {children}
    </ErrorBoundary>
  );
}

const globalWritesFieldsStyles = css({ display: 'contents' });

function useCollectionTabs(
  props: CollectionMetadata,
  isPendingReadonly: boolean
) {
  const pluginTabs = useCollectionSubTabs();
  const connectionInfo = useConnectionInfo();
  const isGlobalWritesEnabled = usePreference('enableGlobalWrites');
  const isGlobalWritesSupported =
    useConnectionSupports(connectionInfo.id, 'globalWrites') &&
    !props.isReadonly &&
    !toNS(props.namespace).specialish;
  return pluginTabs
    .filter((x) => {
      if (
        x.name === 'GlobalWrites' &&
        (!isGlobalWritesEnabled || !isGlobalWritesSupported)
      ) {
        return false;
      }
      return true;
    })
    .map(
      ({
        name,
        content: Content,
        provider: Provider,
        header: Header,
        drawer: Drawer,
      }) => {
        // `pluginTabs` never change in runtime so it's safe to call the hook here
        // eslint-disable-next-line react-hooks/rules-of-hooks
        Provider.useActivate?.(props);
        const keepMounted = KEPT_SUBTABS.includes(name);
        const pluginContent = (
          <WithErrorBoundary name={name} type="content">
            <Provider {...props}>
              <Content {...props} />
            </Provider>
          </WithErrorBoundary>
        );
        const content =
          name === 'GlobalWrites' ? (
            <fieldset
              className={globalWritesFieldsStyles}
              disabled={isPendingReadonly}
            >
              {pluginContent}
            </fieldset>
          ) : (
            pluginContent
          );
        return {
          name,
          keepMounted,
          content: keepMounted ? <KeptSubtab>{content}</KeptSubtab> : content,
          title: (
            <Provider {...props}>
              <Header />
            </Provider>
          ),
          drawer: Drawer ? (
            <WithErrorBoundary name={name} type="drawer">
              <Provider {...props}>
                <Drawer {...props} />
              </Provider>
            </WithErrorBoundary>
          ) : null,
        };
      }
    );
}

const CollectionTabWithMetadata: React.FunctionComponent<
  CollectionTabProps
> = ({
  namespace,
  initialAggregation,
  initialPipeline,
  initialPipelineText,
  initialQuery,
  applyInitialQuery,
  editViewName,
  collectionMetadata,
  pendingMetadata,
  subTab: currentTab,
  onTabClick,
}) => {
  const track = useTelemetry();
  const connectionInfoRef = useConnectionInfoRef();
  useEffect(() => {
    const activeSubTabName = currentTab
      ? trackingIdForTabName(currentTab)
      : null;

    if (activeSubTabName) {
      track(
        'Screen',
        {
          name: activeSubTabName,
        },
        connectionInfoRef.current
      );
    }
  }, [currentTab, track, connectionInfoRef]);
  const pluginModals = useCollectionScopedModals();
  const localAppRegistry = useLocalAppRegistry();
  const markInteracted = useCallback(() => {
    localAppRegistry.emit('collection-tab-interacted');
  }, [localAppRegistry]);

  const compact = usePreference('compactDocuments');
  const isMockDataGeneratorEligible =
    useMockDataGeneratorEligibility(collectionMetadata);

  const pluginProps = {
    ...collectionMetadata,
    namespace: namespace,
    aggregation: initialAggregation,
    pipeline: initialPipeline,
    pipelineText: initialPipelineText,
    query: initialQuery,
    applyQuery: applyInitialQuery,
    editViewName: editViewName,
    subTab: currentTab,
    isMockDataGeneratorEligible,
  };

  const tabs = useCollectionTabs(
    pluginProps,
    pendingMetadata?.isReadonly === true
  );
  const activeTabIndex = tabs.findIndex((tab) => tab.name === currentTab);

  useSyncAssistantGlobalState('activeCollectionMetadata', collectionMetadata);
  useSyncAssistantGlobalState('activeCollectionSubTab', currentTab);

  return (
    // Capture before an editor handles the event or a pending metadata reply
    // can rebuild its store.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className={collectionStyles}
      data-testid="collection"
      onClickCapture={markInteracted}
      onInputCapture={markInteracted}
      onKeyDownCapture={markInteracted}
      onPointerDownCapture={markInteracted}
    >
      <div className={collectionContainerStyles}>
        {pendingMetadata && (
          <Banner variant="warning">
            {pendingMetadata.isReadonly
              ? 'This collection is now read-only.'
              : 'The collection type changed.'}{' '}
            <Button
              size="small"
              onClick={() =>
                localAppRegistry.emit('reload-changed-collection-tab')
              }
            >
              Reload tab
            </Button>
          </Banner>
        )}
        <CollectionHeader
          compact={compact}
          editViewName={editViewName}
          {...collectionMetadata}
        ></CollectionHeader>
        <TabNavBar
          compact={compact}
          data-testid="collection-tabs"
          aria-label="Collection Tabs"
          activeTabIndex={activeTabIndex}
          onTabClicked={(id) => {
            onTabClick(tabs[id].name);
          }}
          tabs={tabs}
        />
      </div>
      <div className={collectionModalContainerStyles}>
        {pluginModals.map((ModalPlugin, idx) => {
          return <ModalPlugin key={idx} {...pluginProps}></ModalPlugin>;
        })}
      </div>
      {tabs.map(({ name, drawer }) => (
        <React.Fragment key={name}>{drawer}</React.Fragment>
      ))}
    </div>
  );
};

// Sets up the Electron application menu for the collection tab. A component of
// its own, so that activating the tab doesn't render all of it
function CollectionTabApplicationMenu({
  collectionMetadata,
}: {
  collectionMetadata: CollectionMetadata | null;
}) {
  // Several collection tabs can be mounted, but there is only one menu
  const isActiveTab = useIsActiveWorkspaceTab();
  const localAppRegistry = useLocalAppRegistry();
  const globalAppRegistry = useGlobalAppRegistry();
  const connectionInfoRef = useConnectionInfoRef();
  const preferencesReadOnly = usePreference('readOnly');

  const shareSchemaClick = useCallback(() => {
    localAppRegistry.emit('menu-share-schema-json');
  }, [localAppRegistry]);

  const importClick = useCallback(() => {
    if (!collectionMetadata) return;
    globalAppRegistry.emit(
      'open-import',
      {
        namespace: collectionMetadata.namespace,
        origin: 'menu',
      },
      {
        connectionId: connectionInfoRef.current.id,
      },
      {}
    );
  }, [collectionMetadata, globalAppRegistry, connectionInfoRef]);

  const exportClick = useCallback(() => {
    if (!collectionMetadata) return;
    globalAppRegistry.emit(
      'open-export',
      {
        exportFullCollection: true,
        namespace: collectionMetadata.namespace,
        origin: 'menu',
      },
      {
        connectionId: connectionInfoRef.current.id,
      }
    );
  }, [collectionMetadata, globalAppRegistry, connectionInfoRef]);

  useApplicationMenu({
    menu:
      isActiveTab && collectionMetadata
        ? {
            label: '&Collection',
            submenu: [
              {
                label: '&Share Schema as JSON (Legacy)',
                accelerator: 'Alt+CmdOrCtrl+S',
                click: shareSchemaClick,
              },
              {
                type: 'separator',
              },
              ...(preferencesReadOnly || collectionMetadata?.isReadonly
                ? []
                : [
                    {
                      label: '&Import Data',
                      click: importClick,
                    },
                  ]),
              {
                label: '&Export Collection',
                click: exportClick,
              },
            ],
          }
        : undefined,
  });

  return null;
}

const CollectionTab = ({
  collectionMetadata,
  ...props
}: Omit<CollectionTabProps, 'collectionMetadata'> & {
  collectionMetadata: CollectionMetadata | null;
}) => {
  const QueryBarPlugin = useCollectionQueryBar();

  if (!collectionMetadata) {
    return null;
  }

  const pluginProps = {
    ...collectionMetadata,
    namespace: props.namespace,
    aggregation: props.initialAggregation,
    pipeline: props.initialPipeline,
    pipelineText: props.initialPipelineText,
    query: props.initialQuery,
    applyQuery: props.applyInitialQuery,
    editViewName: props.editViewName,
  };

  return (
    // This component is not created in render, just accessed from context
    // eslint-disable-next-line react-hooks/static-components
    <ReadOnlyWorkspaceContext.Provider
      value={props.pendingMetadata?.isReadonly === true}
    >
      <QueryBarPlugin
        key={collectionMetadataActivationKey(collectionMetadata)}
        {...pluginProps}
      >
        <CollectionTabApplicationMenu collectionMetadata={collectionMetadata} />
        <CollectionTabWithMetadata
          collectionMetadata={collectionMetadata}
          {...props}
        ></CollectionTabWithMetadata>
      </QueryBarPlugin>
    </ReadOnlyWorkspaceContext.Provider>
  );
};

const ConnectedCollectionTab = connect(
  (state: CollectionState) => {
    return {
      namespace: state.namespace,
      collectionMetadata: state.metadata,
      pendingMetadata: state.pendingMetadata,
    };
  },
  {
    onTabClick: selectTab,
  }
)(CollectionTab) as React.FunctionComponent<
  CollectionTabOptions & ConnectionTabExpectedProps
>;

export default ConnectedCollectionTab;
