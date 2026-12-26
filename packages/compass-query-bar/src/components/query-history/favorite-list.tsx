import React, { useCallback, useMemo, useState } from 'react';
import { css } from '@mongodb-js/compass-components';
import type { FavoriteQuery } from '@mongodb-js/my-queries-storage';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import { useConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import { connect } from '../../stores/context';
import {
  applyFromHistory,
  deleteFavoriteQuery,
  openHistoryQueryElsewhere,
} from '../../stores/query-bar-reducer';
import { formatQuery, copyToClipboard, getQueryAttributes } from '../../utils';
import type { BaseQuery } from '../../constants/query-properties';
import type { RootState } from '../../stores/query-bar-store';
import {
  QueryItemCard,
  QueryItemContent,
  querySummary,
  CopyActionButton,
  DeleteActionButton,
  OpenBulkUpdateActionButton,
  OpenElsewhereActionButton,
} from './query-item';
import { matchesQuerySearch } from './archived-rows';
import { HistoryRows, MoreButton } from './history-rows';
import { ZeroGraphic } from './zero-graphic';

const nameStyles = css({ fontSize: 13, marginInlineEnd: 10 });

export type FavoriteActions = {
  onApply: (query: BaseQuery) => void;
  onOpenElsewhere: (namespace: string, query: FavoriteQuery) => void;
  onDelete: (id: string) => void;
  onUpdateFavoriteChoosen: () => void;
};

const FavoriteItem = ({
  query,
  isReadonly,
  displayScope,
  locked,
  onApply,
  onOpenElsewhere,
  onDelete,
  onUpdateFavoriteChoosen,
}: FavoriteActions & {
  query: FavoriteQuery;
  isReadonly: boolean;
  locked?: boolean;
  displayScope?: { namespace: string; host?: string };
}) => {
  const track = useTelemetry();
  const connectionInfoRef = useConnectionInfoRef();
  const readOnlyCompass = usePreference('readOnly');
  const isUpdateQuery = !!query.update;
  const elsewhere =
    displayScope &&
    (query._ns !== displayScope.namespace ||
      (query._host && query._host !== displayScope.host));
  const isDisabled = !!(
    locked ||
    elsewhere ||
    (isUpdateQuery && (isReadonly || readOnlyCompass))
  );
  const attributes = useMemo(() => getQueryAttributes(query), [query]);

  const onCardClick = useCallback(() => {
    track(
      'Query History Favorite Used',
      {
        id: query._id,
        screen: 'documents',
        isUpdateQuery,
      },
      connectionInfoRef.current
    );

    if (isDisabled) {
      return;
    }

    if (isUpdateQuery) {
      onUpdateFavoriteChoosen();
    }

    onApply(attributes);
  }, [
    track,
    query._id,
    isUpdateQuery,
    isDisabled,
    onApply,
    attributes,
    onUpdateFavoriteChoosen,
    connectionInfoRef,
  ]);

  const onDeleteClick = useCallback(() => {
    track(
      'Query History Favorite Removed',
      {
        id: query._id,
        screen: 'documents',
        isUpdateQuery,
      },
      connectionInfoRef.current
    );
    onDelete(query._id);
  }, [track, query._id, isUpdateQuery, onDelete, connectionInfoRef]);

  const scope = displayScope
    ? `${query._ns} · ${query._host || 'unknown host'}`
    : undefined;

  return (
    <QueryItemCard
      favorite
      onUse={isDisabled ? undefined : onCardClick}
      date={query._lastExecuted}
      title={[
        query._name,
        querySummary(attributes),
        scope,
        elsewhere && `Open ${query._ns} to use this query.`,
      ]
        .filter(Boolean)
        .join('\n')}
      scope={scope}
      data-testid="favorite-query-list-item"
      actions={
        <>
          <CopyActionButton
            onClick={() => copyToClipboard(formatQuery(attributes))}
          />
          <DeleteActionButton onClick={onDeleteClick} />
          {isUpdateQuery && !isDisabled && (
            <OpenBulkUpdateActionButton onClick={onCardClick} />
          )}
          {elsewhere && !isUpdateQuery && !locked && (
            <OpenElsewhereActionButton
              onClick={() => onOpenElsewhere(query._ns, query)}
            />
          )}
        </>
      }
    >
      <span data-testid="query-history-query-title" className={nameStyles}>
        {query._name}
      </span>
      <QueryItemContent query={attributes} />
    </QueryItemCard>
  );
};

export const FavoriteList = ({
  queries,
  search = '',
  queriesEverywhere,
  scope,
  locked,
  onDeleted,
  isReadonly,
  onApply,
  onOpenElsewhere,
  onDelete,
  onUpdateFavoriteChoosen,
}: FavoriteActions & {
  search?: string;
  queriesEverywhere?: FavoriteQuery[];
  scope?: { namespace: string; host?: string };
  locked?: boolean;
  onDeleted?: (id: string) => void;
  queries: FavoriteQuery[];
  isReadonly: boolean;
}) => {
  const [pages, setPages] = useState(1);
  const favorites = (scope ? (queriesEverywhere ?? []) : queries).filter(
    (query) => matchesQuerySearch(query, search)
  );
  if (favorites.length === 0) {
    return (
      <ZeroGraphic
        text={
          search.trim()
            ? 'No query found.'
            : 'Your favorite queries will appear here.'
        }
      />
    );
  }
  const rows = favorites.slice(0, pages * 50).map((query) => ({
    id: String(query._id),
    date: query._lastExecuted,
    element: (
      <FavoriteItem
        query={query}
        isReadonly={isReadonly}
        onApply={onApply}
        onOpenElsewhere={onOpenElsewhere}
        onDelete={(id) => {
          onDelete(id);
          onDeleted?.(id);
        }}
        locked={locked}
        displayScope={scope}
        onUpdateFavoriteChoosen={onUpdateFavoriteChoosen}
      />
    ),
  }));
  return (
    <>
      <HistoryRows rows={rows} />
      {favorites.length > rows.length && (
        <MoreButton onClick={() => setPages((value) => value + 1)}>
          Show 50 more
        </MoreButton>
      )}
    </>
  );
};

export default connect(
  ({ queryBar: { favoriteQueries, isReadonlyConnection } }: RootState) => ({
    queries: favoriteQueries,
    isReadonly: isReadonlyConnection,
  }),
  {
    onApply: applyFromHistory,
    onOpenElsewhere: openHistoryQueryElsewhere,
    onDelete: deleteFavoriteQuery,
  }
)(FavoriteList);
