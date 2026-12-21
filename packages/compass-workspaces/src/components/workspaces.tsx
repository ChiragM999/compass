import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  DrawerAnchor,
  DrawerContentProvider,
  ErrorBoundary,
  MongoDBLogoMark,
  WorkspaceTabs,
  css,
  cx,
  spacing,
  useDarkMode,
  type WorkspaceTabCoreProps,
  type WorkspaceTabSplitAction,
} from '@mongodb-js/compass-components';
import toNS from '@mongodb-js/mongodb-ns';
import { useLogger } from '@mongodb-js/compass-logging/provider';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import type {
  WorkspaceTab,
  CollectionTabInfo,
  DatabaseTabInfo,
} from '@mongodb-js/workspace-info';
import {
  type SplitSide,
  visibleSplit,
  type WorkspacesState,
  closeTab,
  reopenClosedTab,
  closeAllOtherTabs,
  getActiveTab,
  moveTab,
  openFallbackWorkspace,
  openTabFromCurrent,
  duplicateTab,
  selectNextTab,
  selectPrevTab,
  selectTab,
  selectSide,
  runSplitAction,
  setSplitRatio,
  swapSides,
  endSplit,
  toggleSplit,
  type OpenWorkspaceOptions,
} from '../stores/workspaces';
import { connect } from '../stores/context';
import { useWorkspacePlugins } from './workspaces-provider';
import { WorkspaceTabContextProvider } from './workspace-tab-context-provider';
import {
  focusSide,
  SplitControls,
  SplitHotkeys,
  WorkspaceTabContent,
  getSplitColumns,
  getTabPosition,
  splitContainerStyles,
} from './split-view';

const emptyWorkspaceStyles = css({
  margin: '0 auto',
  alignSelf: 'center',
  opacity: 0.05,
});

const EmptyWorkspaceContent = () => {
  const darkMode = useDarkMode();
  return (
    <div className={emptyWorkspaceStyles}>
      <MongoDBLogoMark
        height={spacing[7] * 2}
        color={darkMode ? 'white' : 'black'}
      ></MongoDBLogoMark>
    </div>
  );
};

const workspacesContainerStyles = css({
  containerType: 'inline-size',
  containerName: 'workspace-split',
  display: 'grid',
  width: '100%',
  height: '100%',
  gridTemplateColumns: '100%',
  gridTemplateRows: 'auto 1fr',
});

const workspacesContentStyles = css({
  display: 'flex',
  minHeight: 0,
});

const workspacesSectionStyles = css({
  display: 'flex',
  minWidth: '600px',
  width: '100%',
  position: 'relative',
});

// An open tab costs about 10 MB, so this only guards against dozens of them
const MAX_BACKGROUND_TABS = 12;

/**
 * Returns ids of the tabs that should stay mounted: the visible ones and the
 * most recently used collection tabs, so that switching between them is
 * instant. Other tab types poll the server or hold a process, so they always
 * unmount.
 */
function useMountedTabIds(
  tabs: WorkspaceTab[],
  activeTab?: WorkspaceTab | null,
  otherTab?: WorkspaceTab | null
): string[] {
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const backgroundIds = recentIds
    .filter((id) => {
      return (
        id !== activeTab?.id &&
        id !== otherTab?.id &&
        tabs.some((tab) => tab.id === id)
      );
    })
    .slice(0, MAX_BACKGROUND_TABS);
  const nextRecentIds = [...backgroundIds];
  if (otherTab?.type === 'Collection') {
    nextRecentIds.unshift(otherTab.id);
  }
  if (activeTab?.type === 'Collection') {
    nextRecentIds.unshift(activeTab.id);
  }
  if (nextRecentIds.join() !== recentIds.join()) {
    setRecentIds(nextRecentIds);
  }
  if (otherTab) {
    backgroundIds.push(otherTab.id);
  }
  return activeTab ? [activeTab.id, ...backgroundIds] : backgroundIds;
}

function getTabLabel(tab: WorkspaceTab): string {
  if ('namespace' in tab) {
    return toNS(tab.namespace).collection || tab.namespace;
  }
  return tab.type;
}

type CompassWorkspacesProps = {
  tabs: WorkspacesState['tabs'];
  activeTab?: WorkspaceTab | null;
  split: ReturnType<typeof visibleSplit>;
  collectionInfo: Record<string, CollectionTabInfo>;
  databaseInfo: Record<string, DatabaseTabInfo>;
  openOnEmptyWorkspace?: OpenWorkspaceOptions | null;

  onSelectTab(at: number): void;
  onSelectNextTab(): void;
  onSelectPrevTab(): void;
  onMoveTab(from: number, to: number): void;
  onCreateTab(defaultTab?: OpenWorkspaceOptions | null): void;
  onDuplicateTab(at: number): void;
  onCloseTab(at: number): void;
  onReopenTab(): void;
  onCloseAllOtherTabs(at: number): void;
  onNamespaceNotFound(
    tab: Extract<WorkspaceTab, { namespace: string }>,
    fallbackNamespace: string | null
  ): void;
  onSplitAction(action: WorkspaceTabSplitAction, at: number): void;
  onToggleSplit(): void;
  onSelectSide(side: SplitSide): void;
  onSetSplitRatio(ratio: number): void;
  onSwapSides(): void;
  onEndSplit(): void;
};

const CompassWorkspaces: React.FunctionComponent<CompassWorkspacesProps> = ({
  tabs,
  activeTab,
  split,
  collectionInfo,
  databaseInfo,
  openOnEmptyWorkspace,
  onSelectTab,
  onSelectNextTab,
  onSelectPrevTab,
  onMoveTab,
  onCreateTab,
  onDuplicateTab,
  onCloseTab,
  onReopenTab,
  onCloseAllOtherTabs,
  onNamespaceNotFound,
  onSplitAction,
  onToggleSplit,
  onSelectSide,
  onSetSplitRatio,
  onSwapSides,
  onEndSplit,
}) => {
  const { log, mongoLogId } = useLogger('COMPASS-WORKSPACES');
  const { getWorkspacePluginByName } = useWorkspacePlugins();

  const activeTabIndex = tabs.findIndex((tab) => tab === activeTab);

  const onCreateNewTab = useCallback(() => {
    onCreateTab(openOnEmptyWorkspace);
  }, [onCreateTab, openOnEmptyWorkspace]);

  const workspaceTabs = useMemo(() => {
    return tabs.map(
      (
        tab
      ): React.ComponentProps<typeof WorkspaceTabs>['tabs'][number] & {
        content: React.ReactNode;
        isCollection: boolean;
      } => {
        const plugin = getWorkspacePluginByName(tab.type);
        if (!plugin) {
          throw new Error(
            `Content component for workspace "${tab.type}" is missing in context. Did you forget to set up WorkspacesProvider?`
          );
        }
        const { content: WorkspaceTabContent, header: WorkspaceTabTitle } =
          plugin;

        let inferredFromPrivileges: boolean | undefined;
        if (tab.type === 'Collections') {
          // TODO(COMPASS-9456): Move this logic and `inferredFromPrivileges` setting to the plugin.
          const database = tab.namespace;
          const namespaceId = `${tab.connectionId}.${database}`;
          const { inferredFromPrivileges: databaseDoesNotExist } =
            databaseInfo[namespaceId] ?? {};
          inferredFromPrivileges = databaseDoesNotExist;
        } else if (tab.type === 'Collection') {
          // TODO(COMPASS-9456): Move this logic and `inferredFromPrivileges` setting to the plugin.
          const { ns } = toNS(tab.namespace);
          const namespaceId = `${tab.connectionId}.${ns}`;
          const { inferredFromPrivileges: collectionDoesNotExist } =
            collectionInfo[namespaceId] ?? {};
          inferredFromPrivileges = collectionDoesNotExist;
        }

        return {
          id: tab.id,
          isCollection: tab.type === 'Collection',
          label: getTabLabel(tab),
          subtitle: 'namespace' in tab ? tab.namespace : tab.type,
          glyph:
            tab.type === 'Shell'
              ? 'Shell'
              : tab.type === 'Collection'
              ? 'Folder'
              : 'Database',
          renderTab: (workspaceTabCoreProps: WorkspaceTabCoreProps) => (
            <ErrorBoundary
              displayName={tab.type}
              onError={(error, errorInfo) => {
                log.error(
                  mongoLogId(1_001_000_360),
                  'Workspace',
                  'Rendering workspace tab header failed',
                  { name: tab.type, error: error.message, errorInfo }
                );
              }}
            >
              <WorkspaceTabContextProvider tab={tab} sectionType="tab-title">
                <WorkspaceTabTitle
                  {...workspaceTabCoreProps}
                  {...(inferredFromPrivileges
                    ? { inferredFromPrivileges }
                    : {})}
                />
              </WorkspaceTabContextProvider>
            </ErrorBoundary>
          ),
          content: (
            <ErrorBoundary
              displayName={tab.type}
              onError={(error, errorInfo) => {
                log.error(
                  mongoLogId(1_001_000_277),
                  'Workspace',
                  'Rendering workspace tab content failed',
                  { name: tab.type, error: error.message, errorInfo }
                );
              }}
            >
              <WorkspaceTabContextProvider
                tab={tab}
                sectionType="tab-content"
                onNamespaceNotFound={onNamespaceNotFound}
              >
                <WorkspaceTabContent />
              </WorkspaceTabContextProvider>
            </ErrorBoundary>
          ),
        };
      }
    );
  }, [
    getWorkspacePluginByName,
    tabs,
    log,
    collectionInfo,
    databaseInfo,
    mongoLogId,
    onNamespaceNotFound,
  ]);

  const otherTab = split && tabs.find((tab) => tab.id === split.otherTabId);
  const isCompact = usePreference('compactDocuments');
  const hasIndexes = usePreference('enableAtlasSearchIndexes');
  const mountedTabIds = useMountedTabIds(tabs, activeTab, otherTab);

  const onActivateTab = useCallback(
    (tabId: string) => {
      onSelectTab(tabs.findIndex((tab) => tab.id === tabId));
    },
    [onSelectTab, tabs]
  );

  const sectionRef = useRef<HTMLDivElement>(null);

  return (
    <div
      className={workspacesContainerStyles}
      data-testid="workspace-tabs-container"
    >
      <div
        data-workspace-strips=""
        style={{
          display: 'grid',
          gridTemplateColumns: split ? getSplitColumns(split.ratio) : '100%',
        }}
      >
        {[0, 1]
          .filter((group) => split || group === 0)
          .map((group) => {
            const side = group === 0 ? 'left' : 'right';
            const focused = !split || side === split.activeSide;
            const indices = tabs.flatMap((tab, i) =>
              tab.group === group ? [i] : []
            );
            const selected = focused
              ? activeTabIndex
              : tabs.findIndex((tab) => tab.id === otherTab?.id);
            return (
              <div
                key={group}
                data-strip-side={side}
                data-focused={focused}
                className={css({
                  minWidth: 0,
                  '&[data-focused="false"] [role=tab][aria-selected=true]': {
                    opacity: 0.72,
                  },
                  '@container workspace-split (max-width: 959px)': {
                    gridColumn: '1/-1',
                    '&[data-focused="false"]': { display: 'none' },
                  },
                })}
              >
                <WorkspaceTabs
                  aria-label={split ? 'Group ' + (group + 1) : 'Workspace Tabs'}
                  focused={focused}
                  onSelectTab={(i) => onSelectTab(indices[i])}
                  onPreviewSelect={(i) => {
                    onSelectTab(indices[i]);
                    requestAnimationFrame(() =>
                      focusSide(sectionRef.current, split ? side : 'full')
                    );
                  }}
                  onSelectNextTab={onSelectNextTab}
                  onSelectPrevTab={onSelectPrevTab}
                  onMoveTab={(a, b) => onMoveTab(indices[a], indices[b])}
                  onCreateNewTab={() => {
                    if (!focused) onSelectSide(side);
                    onCreateNewTab();
                  }}
                  onDuplicateTab={(i) => {
                    if (!focused) onSelectSide(side);
                    onDuplicateTab(indices[i]);
                  }}
                  onCloseTab={(i) =>
                    indices.length ? onCloseTab(indices[i]) : onEndSplit()
                  }
                  onToggleSplit={onToggleSplit}
                  onReopenTab={onReopenTab}
                  onCloseAllOtherTabs={(i) => onCloseAllOtherTabs(indices[i])}
                  tabs={indices.map((i) => workspaceTabs[i])}
                  selectedTabIndex={indices.indexOf(selected)}
                  split={split ? { ...split, activeSide: side } : null}
                  onSplitAction={(action, i) =>
                    onSplitAction(action, indices[i])
                  }
                  splitContainerRef={sectionRef}
                />
              </div>
            );
          })}
      </div>
      <SplitHotkeys
        containerRef={sectionRef}
        isSplit={!!split}
        onMove={(side) =>
          onSplitAction(
            side === 'left' ? 'split-left' : 'split-right',
            activeTabIndex
          )
        }
        onToggleSplit={onToggleSplit}
        onSelectSide={onSelectSide}
      ></SplitHotkeys>

      <div className={workspacesContentStyles}>
        <DrawerAnchor>
          <div
            ref={sectionRef}
            className={cx(
              workspacesSectionStyles,
              split && splitContainerStyles
            )}
            style={{
              gridTemplateColumns: split
                ? getSplitColumns(split.ratio)
                : undefined,
            }}
          >
            {workspaceTabs
              .filter(({ id }) => mountedTabIds.includes(id))
              // Not in the order of the strip: an element that is moved in the
              // document loses its scroll position
              .sort((a, b) => (a.id < b.id ? -1 : 1))
              .map(({ id, content, isCollection }) => (
                <WorkspaceTabContent
                  key={id}
                  tabId={id}
                  position={getTabPosition(id, activeTab?.id, split)}
                  isActive={id === activeTab?.id}
                  onActivate={onActivateTab}
                >
                  {isCollection ? (
                    <DrawerContentProvider>
                      <DrawerAnchor
                        hideToolbarWhenClosed={isCompact}
                        reserveToolbar={!isCompact && hasIndexes}
                      >
                        <div
                          className={css({
                            display: 'flex',
                            width: '100%',
                            position: 'relative',
                            minWidth: 0,
                          })}
                        >
                          {content}
                        </div>
                      </DrawerAnchor>
                    </DrawerContentProvider>
                  ) : (
                    content
                  )}
                </WorkspaceTabContent>
              ))}
            {split?.emptyGroup !== undefined && (
              <WorkspaceTabContent
                tabId="empty"
                position={split.emptyGroup === 0 ? 'left' : 'right'}
                isActive={!activeTab}
                onActivate={() =>
                  onSelectSide(split.emptyGroup === 0 ? 'left' : 'right')
                }
              >
                <div
                  className={css({
                    display: 'grid',
                    placeItems: 'center',
                    width: '100%',
                  })}
                >
                  Open a collection from the sidebar, or Ctrl+T
                </div>
              </WorkspaceTabContent>
            )}
            {split && (
              <SplitControls
                split={split}
                otherTabLabel={otherTab ? getTabLabel(otherTab) : 'Empty group'}
                onRatioChange={onSetSplitRatio}
                onSelectSide={onSelectSide}
                onSwapSides={onSwapSides}
                onEndSplit={onEndSplit}
              />
            )}
            {!split && !activeTab && (
              <EmptyWorkspaceContent></EmptyWorkspaceContent>
            )}
          </div>
        </DrawerAnchor>
      </div>
    </div>
  );
};

export default connect(
  (state: WorkspacesState) => {
    const activeTab = getActiveTab(state);
    return {
      tabs: state.tabs,
      activeTab: activeTab,
      split: visibleSplit(state),
      collectionInfo: state.collectionInfo,
      databaseInfo: state.databaseInfo,
    };
  },
  {
    onSelectTab: selectTab,
    onSelectNextTab: selectNextTab,
    onSelectPrevTab: selectPrevTab,
    onMoveTab: moveTab,
    onCreateTab: openTabFromCurrent,
    onDuplicateTab: duplicateTab,
    onCloseTab: closeTab,
    onReopenTab: reopenClosedTab,
    onCloseAllOtherTabs: closeAllOtherTabs,
    onNamespaceNotFound: openFallbackWorkspace,
    onSplitAction: runSplitAction,
    onToggleSplit: toggleSplit,
    onSelectSide: selectSide,
    onSetSplitRatio: setSplitRatio,
    onSwapSides: swapSides,
    onEndSplit: endSplit,
  }
)(CompassWorkspaces);
