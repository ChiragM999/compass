import React, { useCallback, useMemo, useState } from 'react';
import type { RecentQuery } from '@mongodb-js/my-queries-storage';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import { useConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import { connect } from '../../stores/context';
import {
  deleteRecentQuery,
  saveRecentAsFavorite,
  applyRecentFromHistory,
  openRecentElsewhere,
} from '../../stores/query-bar-reducer';
import type { RootState } from '../../stores/query-bar-store';
import { formatQuery, copyToClipboard, getQueryAttributes } from '../../utils';
import { matchesQuerySearch, type ArchivedRows } from './archived-rows';
import { HistoryRows, MoreButton } from './history-rows';
import { ZeroGraphic } from './zero-graphic';
import {
  QueryItemCard,
  QueryItemContent,
  querySummary,
  CopyActionButton,
  DeleteActionButton,
  FavoriteActionButton,
  OpenBulkUpdateActionButton,
  OpenElsewhereActionButton,
} from './query-item';
import { SaveQueryForm } from './save-query-form';

type RecentActions = {
  onFavorite: (query: RecentQuery, name: string) => Promise<boolean>;
  onDelete: (id: string) => void;
  onApply: (query: RecentQuery) => void;
  onOpenElsewhere: (query: RecentQuery) => void;
  onUpdateRecentChoosen: () => void;
};

const RecentItem = ({
  query,
  isReadonly,
  displayScope,
  connectionLabel,
  locked,
  onFavorite,
  onDelete,
  onApply,
  onOpenElsewhere,
  onUpdateRecentChoosen,
}: RecentActions & {
  query: RecentQuery;
  isReadonly: boolean;
  locked?: boolean;
  connectionLabel?: (id: string) => string;
  displayScope?: { namespace: string; connectionId: string };
}) => {
  const track = useTelemetry();
  const connectionInfoRef = useConnectionInfoRef();
  const readOnlyCompass = usePreference('readOnly');
  const isUpdateQuery = !!query.update && query._connectionId !== undefined;
  const elsewhere =
    displayScope &&
    (query._ns !== displayScope.namespace ||
      (query._connectionId !== undefined &&
        query._connectionId !== displayScope.connectionId));
  const isDisabled = !!(
    locked ||
    elsewhere ||
    (isUpdateQuery && (isReadonly || readOnlyCompass))
  );

  const [isAddingFavorite, setIsAddingFavorite] = useState(false);
  const attributes = useMemo(() => getQueryAttributes(query), [query]);

  const onClickRecent = useCallback(() => {
    if (isDisabled) {
      return;
    }

    if (isUpdateQuery) {
      onUpdateRecentChoosen();
    }

    track(
      'Query History Recent Used',
      {
        isUpdateQuery,
      },
      connectionInfoRef.current
    );
    onApply(query);
  }, [
    isDisabled,
    isUpdateQuery,
    track,
    onApply,
    query,
    onUpdateRecentChoosen,
    connectionInfoRef,
  ]);

  const onSaveQuery = useCallback(
    (name: string) => {
      track(
        'Query History Favorite Added',
        { isUpdateQuery },
        connectionInfoRef.current
      );
      void onFavorite(query, name);
    },
    [track, isUpdateQuery, onFavorite, query, connectionInfoRef]
  );

  if (isAddingFavorite) {
    return (
      <SaveQueryForm
        onSave={onSaveQuery}
        onCancel={() => setIsAddingFavorite(false)}
      />
    );
  }

  const scope =
    displayScope || !query._connectionId
      ? [
          displayScope && query._ns,
          query._connectionId
            ? query._host || connectionLabel?.(query._connectionId)
            : 'Connection unknown',
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;

  return (
    <QueryItemCard
      onUse={isDisabled ? undefined : onClickRecent}
      date={query._lastExecuted}
      title={[
        querySummary(attributes),
        scope,
        elsewhere && `Open ${query._ns} to use this query.`,
      ]
        .filter(Boolean)
        .join('\n')}
      scope={scope}
      data-testid="recent-query-list-item"
      actions={
        <>
          <FavoriteActionButton onClick={() => setIsAddingFavorite(true)} />
          <CopyActionButton
            onClick={() => copyToClipboard(formatQuery(attributes))}
          />
          <DeleteActionButton onClick={() => onDelete(query._id)} />
          {isUpdateQuery && !isDisabled && (
            <OpenBulkUpdateActionButton onClick={onClickRecent} />
          )}
          {elsewhere && !isUpdateQuery && !locked && (
            <OpenElsewhereActionButton onClick={() => onOpenElsewhere(query)} />
          )}
        </>
      }
    >
      <QueryItemContent query={attributes} />
    </QueryItemCard>
  );
};

export const RecentList = ({
  queries,
  search = '',
  queriesEverywhere,
  scope,
  connectionLabel,
  locked,
  onDeleted,
  archived,
  onDelete,
  onFavorite: _onFavorite,
  onApply,
  onOpenElsewhere,
  onSaveFavorite,
  onUpdateRecentChoosen,
  isReadonly,
}: RecentActions & {
  search?: string;
  queriesEverywhere?: RecentQuery[];
  connectionLabel?: (id: string) => string;
  scope?: { namespace: string; connectionId: string };
  locked?: boolean;
  onDeleted?: (id: string) => void;
  archived?: ArchivedRows;
  queries: RecentQuery[];
  onSaveFavorite: () => void;
  isReadonly: boolean;
}) => {
  const onFavorite = useCallback(
    async (query: RecentQuery, name: string) => {
      const saved = await _onFavorite(query, name);
      if (saved) {
        onSaveFavorite();
      }
      return saved;
    },
    [_onFavorite, onSaveFavorite]
  );

  const [pages, setPages] = useState(1);
  const recents = (scope ? (queriesEverywhere ?? []) : queries).filter(
    (query) => matchesQuerySearch(query, search)
  );
  const rows = [
    ...recents.slice(0, pages * 50).map((query) => ({
      id: String(query._id),
      date: query._lastExecuted,
      element: (
        <RecentItem
          query={query}
          onApply={onApply}
          onOpenElsewhere={onOpenElsewhere}
          onFavorite={onFavorite}
          onDelete={(id) => {
            onDelete(id);
            onDeleted?.(id);
          }}
          locked={locked}
          displayScope={scope}
          connectionLabel={connectionLabel}
          onUpdateRecentChoosen={onUpdateRecentChoosen}
          isReadonly={isReadonly}
        />
      ),
    })),
    ...(archived?.rows ?? []),
  ];
  const moreRecents = recents.length > pages * 50;
  return (
    <>
      <HistoryRows rows={rows} />
      {archived?.error && <p role="alert">Could not access query history.</p>}
      {archived?.loading && <p role="status">Loading history…</p>}
      {rows.length === 0 && !archived?.loading && !archived?.error && (
        <ZeroGraphic
          text={
            search.trim()
              ? 'No query found.'
              : 'Your recent queries will appear here.'
          }
        />
      )}
      {archived?.onShowOlder && (
        <MoreButton onClick={archived.onShowOlder}>Show older</MoreButton>
      )}
      {(moreRecents || archived?.onShowMore) && (
        <MoreButton
          onClick={() => {
            if (moreRecents) setPages((value) => value + 1);
            archived?.onShowMore?.();
          }}
        >
          Show 50 more
        </MoreButton>
      )}
    </>
  );
};

export default connect(
  ({ queryBar: { recentQueries, isReadonlyConnection } }: RootState) => ({
    queries: recentQueries,
    isReadonly: isReadonlyConnection,
  }),
  {
    onDelete: deleteRecentQuery,
    onFavorite: saveRecentAsFavorite,
    onApply: applyRecentFromHistory,
    onOpenElsewhere: openRecentElsewhere,
  }
)(RecentList);
