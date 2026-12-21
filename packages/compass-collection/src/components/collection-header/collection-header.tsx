import {
  css,
  palette,
  spacing,
  cx,
  SignalPopover,
  PerformanceSignals,
  useDarkMode,
  Breadcrumbs,
} from '@mongodb-js/compass-components';
import type { BreadcrumbItem, Signal } from '@mongodb-js/compass-components';
import React, { useMemo, useState } from 'react';
import { connect } from 'react-redux';
import toNS from '@mongodb-js/mongodb-ns';
import { useOpenWorkspace } from '@mongodb-js/compass-workspaces/provider';
import { useConnectionInfo } from '@mongodb-js/compass-connections/provider';
import { getConnectionTitle } from '@mongodb-js/connection-info';
import CollectionHeaderActions from '../collection-header-actions';
import type LazyMockDataGeneratorModal from '../mock-data-generator-modal/mock-data-generator-modal';
import type { CollectionState } from '../../modules/collection-tab';
import { CollectionBadge } from './badges';

const MockDataGeneratorModal = React.lazy<typeof LazyMockDataGeneratorModal>(
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  () => import('../mock-data-generator-modal/mock-data-generator-modal')
);

// Stays mounted after the first time, so that it can close with an animation
const DeferredMockDataGeneratorModal = connect((state: CollectionState) => ({
  isOpen: state.mockDataGenerator.isModalOpen,
}))(function DeferredMockDataGeneratorModal({ isOpen }: { isOpen: boolean }) {
  const [requested, setRequested] = useState(false);
  if (isOpen && !requested) {
    setRequested(true);
  }
  return requested ? (
    <React.Suspense fallback={null}>
      <MockDataGeneratorModal />
    </React.Suspense>
  ) : null;
});

const collectionHeaderStyles = css({
  padding: spacing[400],
  paddingTop: spacing[200],
  paddingBottom: 0,
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: spacing[200],
});

const compactHeaderStyles = css({
  minWidth: 0,
  minHeight: 28,
  paddingBlock: `${spacing[200]}px 0`,
});

const compactBreadcrumbStyles = css({ paddingBlock: 0 });

const breadcrumbStyles = css({
  paddingTop: spacing[200],
  paddingBottom: spacing[200],
});

const collectionHeaderLightStyles = css({
  background: palette.white,
});

const collectionHeaderDarkStyles = css({
  backgroundColor: palette.black,
});

const actionsStyles = css({
  flexShrink: 0,
  marginLeft: 'auto',
});

type CollectionHeaderProps = {
  namespace: string;
  compact?: boolean;
  isReadonly: boolean;
  isTimeSeries: boolean;
  isClustered: boolean;
  isFLE: boolean;
  isAtlas: boolean;
  sourceName?: string;
  editViewName?: string;
  sourcePipeline?: unknown[];
};

const getInsightsForPipeline = (pipeline: any[], isAtlas: boolean) => {
  const insights = new Set<Signal>();
  for (const stage of pipeline) {
    if ('$match' in stage) {
      const stringifiedStageValue = JSON.stringify(stage);
      if (/\$(text|regex)\b/.test(stringifiedStageValue)) {
        insights.add(
          isAtlas
            ? PerformanceSignals.get('atlas-text-regex-usage-in-view')
            : PerformanceSignals.get('non-atlas-text-regex-usage-in-view')
        );
      }
    }

    if ('$lookup' in stage) {
      insights.add(PerformanceSignals.get('lookup-in-view'));
    }
  }

  return Array.from(insights);
};

const CollectionHeader: React.FunctionComponent<CollectionHeaderProps> = ({
  namespace,
  compact = false,
  isReadonly,
  isTimeSeries,
  isClustered,
  isFLE,
  isAtlas,
  sourceName,
  editViewName,
  sourcePipeline,
}) => {
  const darkMode = useDarkMode();
  const {
    openCollectionWorkspace,
    openCollectionsWorkspace,
    openDatabasesWorkspace,
  } = useOpenWorkspace();
  const connectionInfo = useConnectionInfo();
  const connectionId = connectionInfo.id;
  const connectionName = getConnectionTitle(connectionInfo);

  const breadcrumbItems = useMemo(() => {
    return [
      {
        name: connectionName,
        onClick: () => openDatabasesWorkspace(connectionId),
      },
      {
        name: toNS(namespace).database,
        onClick: () =>
          openCollectionsWorkspace(connectionId, toNS(namespace).database),
      },
      // When viewing a view, show the source namespace first
      sourceName && {
        name: toNS(sourceName).collection,
        onClick: () => openCollectionWorkspace(connectionId, sourceName),
      },
      // Show the current namespace
      {
        name: toNS(namespace).collection,
        onClick: () => openCollectionWorkspace(connectionId, namespace),
      },
      // When editing a view, show the view namespace last
      editViewName && {
        name: toNS(editViewName).collection,
        onClick: () => openCollectionWorkspace(connectionId, editViewName),
      },
    ].filter(Boolean) as BreadcrumbItem[];
  }, [
    connectionId,
    connectionName,
    namespace,
    sourceName,
    editViewName,
    openCollectionsWorkspace,
    openCollectionWorkspace,
    openDatabasesWorkspace,
  ]);

  const insights =
    process.env.COMPASS_DISABLE_INSIGHTS !== '1' && sourcePipeline?.length
      ? getInsightsForPipeline(sourcePipeline, isAtlas)
      : [];
  return (
    <div
      className={cx(
        collectionHeaderStyles,
        compact && compactHeaderStyles,
        darkMode ? collectionHeaderDarkStyles : collectionHeaderLightStyles
      )}
      data-testid="collection-header"
    >
      <Breadcrumbs
        className={cx(breadcrumbStyles, compact && compactBreadcrumbStyles)}
        items={breadcrumbItems}
      />
      {isReadonly && <CollectionBadge type="readonly" />}
      {isTimeSeries && <CollectionBadge type="timeseries" />}
      {isClustered && <CollectionBadge type="clustered" />}
      {isFLE && <CollectionBadge type="fle" />}
      {isReadonly && sourceName && <CollectionBadge type="view" />}
      {!!insights.length && <SignalPopover signals={insights} />}
      <div className={actionsStyles}>
        <CollectionHeaderActions
          editViewName={editViewName}
          isReadonly={isReadonly}
          namespace={namespace}
          sourceName={sourceName}
          sourcePipeline={sourcePipeline}
        />
      </div>
      {process.env.COMPASS_DISABLE_AI !== '1' && (
        <DeferredMockDataGeneratorModal />
      )}
    </div>
  );
};

export default CollectionHeader;
