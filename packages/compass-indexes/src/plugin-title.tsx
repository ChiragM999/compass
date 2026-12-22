import React, { useMemo } from 'react';
import { connect } from 'react-redux';
import {
  css,
  CollectionStatsBadge,
  spacing,
  compactBytes,
  compactNumber,
} from '@mongodb-js/compass-components';
import { useIsVisibleWorkspaceTab } from '@mongodb-js/compass-workspaces/provider';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import type { RootState } from './modules';

const containerStyles = css({
  display: 'flex',
  gap: spacing[200],
});

const INVALID = 'N/A';

const avg = (size: number, count: number) => {
  if (count <= 0) {
    return 0;
  }
  return size / count;
};

const isNumber = (val: unknown): val is number => {
  return typeof val === 'number' && !isNaN(val);
};

const format = (value: unknown, formatType: 'number' | 'bytes' = 'number') => {
  if (!isNumber(value)) {
    return INVALID;
  }
  const decimals = value <= 1000 ? 0 : 1;
  return formatType === 'bytes'
    ? compactBytes(value, true, decimals)
    : compactNumber(value);
};

const TabTitle = ({
  collectionStats,
}: {
  collectionStats: RootState['collectionStats'];
}) => {
  const { indexCount, totalIndexSize, avgIndexSize } = useMemo(() => {
    const { index_count = NaN, index_size = NaN } = collectionStats ?? {};
    return {
      indexCount: format(index_count, 'number'),
      totalIndexSize: format(index_size, 'bytes'),
      avgIndexSize: format(avg(index_size, index_count), 'bytes'),
    };
  }, [collectionStats]);

  const enableDbAndCollStats = usePreference('enableDbAndCollStats');
  const isVisible = useIsVisibleWorkspaceTab();
  const status = collectionStats?.status;
  const loading =
    isVisible &&
    indexCount === INVALID &&
    (status === 'fetching' || status === 'refreshing');

  const details = [
    `Indexes: ${indexCount}`,
    `Total Size: ${totalIndexSize}`,
    `Avg. Size: ${avgIndexSize}`,
  ];

  return (
    <div data-testid="indexes-tab-title" className={containerStyles}>
      Indexes
      {enableDbAndCollStats && (
        <CollectionStatsBadge
          text={indexCount}
          details={details}
          loading={loading}
          loadingLabel="Loading index statistics"
        />
      )}
    </div>
  );
};

export const IndexesTabTitle = connect(({ collectionStats }: RootState) => ({
  collectionStats,
}))(TabTitle);
