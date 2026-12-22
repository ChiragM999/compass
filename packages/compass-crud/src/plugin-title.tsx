import React, { useMemo } from 'react';
import {
  css,
  CollectionStatsBadge,
  spacing,
  compactBytes,
  compactNumber,
} from '@mongodb-js/compass-components';
import { useIsVisibleWorkspaceTab } from '@mongodb-js/compass-workspaces/provider';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import type { CrudStore } from './stores/crud-store';

const containerStyles = css({
  display: 'flex',
  gap: spacing[200],
});

const INVALID = 'N/A';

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

export const CrudTabTitle = ({
  collectionStats,
}: Partial<Pick<CrudStore['state'], 'collectionStats'>>) => {
  const { documentCount, storageSize, avgDocumentSize } = useMemo(() => {
    const {
      document_count = NaN,
      storage_size,
      free_storage_size,
      avg_document_size = NaN,
    } = collectionStats ?? {};
    return {
      documentCount: format(document_count, 'number'),
      // Undefined when the server did not report the sizes, which is not the
      // same as reporting zero — see CollectionStats in data-service.
      storageSize:
        storage_size === undefined
          ? undefined
          : format(storage_size - (free_storage_size ?? 0), 'bytes'),
      avgDocumentSize: format(avg_document_size, 'bytes'),
    };
  }, [collectionStats]);
  const enableDbAndCollStats = usePreference('enableDbAndCollStats');
  const isVisible = useIsVisibleWorkspaceTab();
  const status = collectionStats?.status;
  const loading =
    isVisible &&
    documentCount === INVALID &&
    (status === 'fetching' || status === 'refreshing');

  const details = [
    `Documents: ${documentCount}`,
    // Omitted rather than shown as "N/A": the storage size of a disaggregated
    // storage cluster is not something we can report at all.
    ...(storageSize === undefined ? [] : [`Storage Size: ${storageSize}`]),
    `Avg. Size: ${avgDocumentSize}`,
  ];

  return (
    <div data-testid="documents-tab-title" className={containerStyles}>
      Documents
      {enableDbAndCollStats && (
        <CollectionStatsBadge
          text={documentCount}
          details={details}
          loading={loading}
          loadingLabel="Loading document statistics"
        />
      )}
    </div>
  );
};
