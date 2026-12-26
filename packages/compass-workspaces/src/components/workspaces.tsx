import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
import { ProductionWorkspaceIndicator } from './production-workspace-indicator';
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
export function useMountedTabIds(
  tabs: WorkspaceTab[],
  isSplit: boolean,
  activeTab?: WorkspaceTab | null,
  otherTab?: WorkspaceTab | null
): string[] {
  const activeId = activeTab?.id;
  const [mounted, setMounted] = useState<{
    recentIds: string[];
    activeId?: string;
    count: number;
    pending: boolean;
  }>({ recentIds: [], activeId, count: tabs.length, pending: false });
  const { recentIds } = mounted;
  // Closing an active tab can expose an evicted collection for just one
  // frame. Keep the strip current, but let the next close cancel its mount.
  const pending =
    !isSplit &&
    activeTab?.type === 'Collection' &&
    (mounted.activeId === activeId
      ? mounted.pending
      : !!mounted.activeId &&
        tabs.length < mounted.count &&
        !recentIds.includes(activeTab.id) &&
        !tabs.some((tab) => tab.id === mounted.activeId));
  const pendingId = pending ? activeId : undefined;
  useLayoutEffect(() => {
    if (!pendingId) return;
    const mount = () => {
      // Not a transition: scrolling or hovering the sidebar would restart it
      // and leave the pane blank for seconds.
      setMounted((current) => ({
        ...current,
        activeId: pendingId,
        pending: false,
      }));
    };
    // Let the strip paint before waiting for idle. A busy renderer must
    // still start the mount even when no idle deadline is available.
    let idle: number | undefined;
    let frame = requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback !== 'function') {
        mount();
        return;
      }
      idle = window.requestIdleCallback(
        () => {
          frame = requestAnimationFrame(mount);
        },
        { timeout: 16 }
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, [pendingId]);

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
  if (!pending && activeTab?.type === 'Collection') {
    nextRecentIds.unshift(activeTab.id);
  }
  if (
    mounted.count !== tabs.length ||
    mounted.activeId !== activeId ||
    mounted.pending !== pending ||
    nextRecentIds.join() !== recentIds.join()
  ) {
    setMounted({
      recentIds: nextRecentIds,
      activeId,
      count: tabs.length,
      pending,
    });
  }
  if (otherTab) {
    backgroundIds.push(otherTab.id);
  }
  return activeTab && !pending
    ? [activeTab.id, ...backgroundIds]
    : backgroundIds;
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

const TabHeader = React.memo(function TabHeader({
  tab,
  inferredFromPrivileges,
  ...workspaceTabCoreProps
}: WorkspaceTabCoreProps & {
  tab: WorkspaceTab;
  inferredFromPrivileges?: boolean;
}) {
  const { log, mongoLogId } = useLogger('COMPASS-WORKSPACES');
  const { getWorkspacePluginByName } = useWorkspacePlugins();
  const { header: WorkspaceTabTitle } = getWorkspacePluginByName(tab.type);
  return (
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
          {...(inferredFromPrivileges ? { inferredFromPrivileges } : {})}
        />
      </WorkspaceTabContextProvider>
    </ErrorBoundary>
  );
});

const TabBody = React.memo(function TabBody({
  tab,
  isCompact,
  hasIndexes,
  onNamespaceNotFound,
}: {
  tab: WorkspaceTab;
  isCompact: boolean;
  hasIndexes: boolean;
  onNamespaceNotFound: CompassWorkspacesProps['onNamespaceNotFound'];
}) {
  const { log, mongoLogId } = useLogger('COMPASS-WORKSPACES');
  const { getWorkspacePluginByName } = useWorkspacePlugins();
  const { content: WorkspaceTabContent } = getWorkspacePluginByName(tab.type);
  const content = (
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
  );
  if (tab.type !== 'Collection') return content;
  return (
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
  );
});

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
  const activeTabIndex = tabs.findIndex((tab) => tab === activeTab);

  const onCreateNewTab = useCallback(() => {
    onCreateTab(openOnEmptyWorkspace);
  }, [onCreateTab, openOnEmptyWorkspace]);

  const workspaceTabs = useMemo(() => {
    return tabs.map(
      (tab): React.ComponentProps<typeof WorkspaceTabs>['tabs'][number] => {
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
          label: getTabLabel(tab),
          subtitle: 'namespace' in tab ? tab.namespace : tab.type,
          glyph:
            tab.type === 'Shell'
              ? 'Shell'
              : tab.type === 'Collection'
                ? 'Folder'
                : 'Database',
          renderTab: (workspaceTabCoreProps: WorkspaceTabCoreProps) => (
            <TabHeader
              tab={tab}
              inferredFromPrivileges={inferredFromPrivileges}
              {...workspaceTabCoreProps}
            />
          ),
        };
      }
    );
  }, [tabs, collectionInfo, databaseInfo]);

  const otherTab = split && tabs.find((tab) => tab.id === split.otherTabId);
  const isCompact = usePreference('compactDocuments');
  const hasIndexes = usePreference('enableAtlasSearchIndexes');
  const mountedTabIds = useMountedTabIds(tabs, !!split, activeTab, otherTab);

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
            // Without a split, strip indices already match the store. Pass
            // stable handlers so unchanged headers can skip the render.
            const indices = tabs.flatMap((tab, i) =>
              tab.group === group ? [i] : []
            );
            const selected = focused
              ? activeTabIndex
              : tabs.findIndex((tab) => tab.id === otherTab?.id);
            const selectedTab = tabs[selected];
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
                  onSelectTab={
                    !split ? onSelectTab : (i) => onSelectTab(indices[i])
                  }
                  onPreviewSelect={(i) => {
                    onSelectTab(indices[i]);
                    requestAnimationFrame(() =>
                      focusSide(sectionRef.current, split ? side : 'full')
                    );
                  }}
                  onSelectNextTab={onSelectNextTab}
                  onSelectPrevTab={onSelectPrevTab}
                  onMoveTab={
                    !split
                      ? onMoveTab
                      : (a, b) => onMoveTab(indices[a], indices[b])
                  }
                  onCreateNewTab={() => {
                    if (!focused) onSelectSide(side);
                    onCreateNewTab();
                  }}
                  onDuplicateTab={
                    !split
                      ? onDuplicateTab
                      : (i) => {
                          if (!focused) onSelectSide(side);
                          onDuplicateTab(indices[i]);
                        }
                  }
                  onCloseTab={
                    !split && indices.length
                      ? onCloseTab
                      : (i) =>
                          indices.length ? onCloseTab(indices[i]) : onEndSplit()
                  }
                  onToggleSplit={onToggleSplit}
                  onReopenTab={onReopenTab}
                  onCloseAllOtherTabs={
                    !split
                      ? onCloseAllOtherTabs
                      : (i) => onCloseAllOtherTabs(indices[i])
                  }
                  tabs={indices.map((i) => workspaceTabs[i])}
                  selectedTabIndex={indices.indexOf(selected)}
                  split={split ? { ...split, activeSide: side } : null}
                  onSplitAction={
                    !split
                      ? onSplitAction
                      : (action, i) => onSplitAction(action, indices[i])
                  }
                  splitContainerRef={sectionRef}
                />
                {selectedTab && 'connectionId' in selectedTab && (
                  <ProductionWorkspaceIndicator
                    connectionId={selectedTab.connectionId}
                  />
                )}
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
            {tabs
              .filter(({ id }) => mountedTabIds.includes(id))
              // Not in the order of the strip: an element that is moved in the
              // document loses its scroll position
              .sort((a, b) => (a.id < b.id ? -1 : 1))
              .map((tab) => (
                <WorkspaceTabContent
                  key={tab.id}
                  tabId={tab.id}
                  position={getTabPosition(tab.id, activeTab?.id, split)}
                  isActive={tab.id === activeTab?.id}
                  onActivate={onActivateTab}
                >
                  <TabBody
                    tab={tab}
                    isCompact={isCompact}
                    hasIndexes={hasIndexes}
                    onNamespaceNotFound={onNamespaceNotFound}
                  />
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
