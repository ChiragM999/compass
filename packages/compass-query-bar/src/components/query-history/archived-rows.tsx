import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ArchivedQuery,
  createQueryHistory,
} from '@mongodb-js/my-queries-storage/provider';
import type {
  FavoriteQuery,
  RecentQuery,
} from '@mongodb-js/my-queries-storage';
import type { BaseQuery } from '../../constants/query-properties';
import { formatQuery, getQueryAttributes, isQueryEqual } from '../../utils';
import type { HistoryRow } from './history-rows';
import {
  DeleteActionButton,
  OpenElsewhereActionButton,
  QueryItemCard,
  QueryItemContent,
  querySummary,
} from './query-item';

type History = ReturnType<typeof createQueryHistory>;

function document(value: unknown) {
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
    ? value
    : undefined;
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function toDraft(query: ArchivedQuery['query']): BaseQuery | undefined {
  const filter = document(query.filter);
  const sort = Array.isArray(query.sort) ? query.sort : document(query.sort);
  const project = document(query.project);
  const collation = document(query.collation);
  const hint =
    typeof query.hint === 'string' ? query.hint : document(query.hint);
  if (
    (hasValue(query.filter) && !filter) ||
    (hasValue(query.sort) && !sort) ||
    (hasValue(query.project) && !project) ||
    (hasValue(query.collation) && !collation) ||
    (hasValue(query.hint) && hint === undefined)
  )
    return;
  return {
    ...(filter && { filter }),
    ...(sort && { sort }),
    ...(project && { project }),
    ...(collation && { collation }),
    ...(hint && { hint }),
    ...(query.skip !== undefined && { skip: query.skip }),
    ...(query.limit !== undefined && { limit: query.limit }),
    ...(query.maxTimeMS !== undefined && { maxTimeMS: query.maxTimeMS }),
  };
}

const searchText = new WeakMap<RecentQuery | FavoriteQuery, string>();

export function matchesQuerySearch(
  query: RecentQuery | FavoriteQuery,
  search: string
) {
  if (!search.trim()) return true;
  let text = searchText.get(query);
  if (text === undefined) {
    text = [
      query._ns,
      query._host ?? 'unknown host',
      '_name' in query ? query._name : '',
      formatQuery(getQueryAttributes(query)),
    ]
      .join(' ')
      .slice(0, 20_000)
      .toLowerCase();
    searchText.set(query, text);
  }
  return search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

type ArchivedRowsOptions = {
  enabled: boolean;
  history: History;
  search: string;
  everywhere: boolean;
  namespace: string;
  connectionId: string;
  locked: boolean;
  recentQueries?: RecentQuery[];
  favoriteQueries: FavoriteQuery[];
  connectionLabel: (id: string | undefined) => string;
  onApply: (
    query: BaseQuery,
    retain: [],
    canUse: () => Promise<boolean>
  ) => void;
  onOpenElsewhere: (
    namespace: string,
    query: BaseQuery,
    canUse: () => Promise<boolean>
  ) => void;
};

export type ArchivedRows = {
  rows: HistoryRow[];
  loading: boolean;
  error: boolean;
  onShowOlder?: () => void;
  onShowMore?: () => void;
};

const firstPage = { older: false, pages: 1 };

export function useArchivedRows({
  enabled,
  history,
  search,
  everywhere,
  namespace,
  connectionId,
  locked,
  recentQueries,
  favoriteQueries,
  connectionLabel,
  onApply,
  onOpenElsewhere,
}: ArchivedRowsOptions): ArchivedRows {
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    key: string;
    scope: string;
    entries: ArchivedQuery[];
    more: boolean;
  }>();
  const changeInProgress = useRef(false);
  useEffect(
    () => history.watchChanges(() => setRevision((value) => value + 1)),
    [history]
  );

  const view = JSON.stringify([search, everywhere]);
  const [paging, setPaging] = useState({ view, ...firstPage });
  const { older, pages } = paging.view === view ? paging : firstPage;
  const active = older || everywhere || !!search.trim();
  const scope = JSON.stringify([
    namespace,
    connectionId,
    everywhere,
    active,
    revision,
  ]);
  const key = JSON.stringify([scope, search, pages]);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const timer = setTimeout(() => {
      void (async () => {
        // Recents are capped at 30. Leave room for them before checking for older entries.
        const limit = active ? pages * 50 : 31;
        const entries = await history.search(search, {
          ...(everywhere ? {} : { namespace, connectionId }),
          connectionLabel,
          distinct: true,
          limit: limit + 1,
        });
        if (current) {
          setError(false);
          setResult({
            key,
            scope,
            entries: entries.slice(0, limit),
            more: entries.length > limit,
          });
        }
      })().catch(() => {
        if (current) setError(true);
      });
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [
    enabled,
    active,
    history,
    search,
    everywhere,
    namespace,
    connectionId,
    connectionLabel,
    scope,
    key,
    pages,
  ]);

  // The last result stays while the next search runs, so typing does not flicker.
  const shown = enabled && result?.scope === scope ? result : undefined;
  const entries = useMemo(() => {
    const visibleRecents = (recentQueries ?? [])
      .filter((query) => matchesQuerySearch(query, search))
      .map((recent) => ({ recent, attributes: getQueryAttributes(recent) }));
    const favorites = favoriteQueries.map((favorite) => ({
      _ns: favorite._ns,
      attributes: getQueryAttributes(favorite),
    }));
    return (shown?.entries ?? []).flatMap((entry) => {
      const { query, redacted, displayOnly } = entry;
      const draft =
        redacted || displayOnly || query.update !== undefined
          ? undefined
          : toDraft(query);
      const attributes = draft && getQueryAttributes(draft);
      if (
        attributes &&
        visibleRecents.some(
          ({ recent, attributes: recentAttributes }) =>
            recent._ns === query._ns &&
            (recent._connectionId ?? connectionId) === query._connectionId &&
            isQueryEqual(recentAttributes, attributes)
        )
      )
        return [];
      const favorite =
        !!attributes &&
        favorites.some(
          ({ _ns, attributes: favoriteAttributes }) =>
            _ns === query._ns && isQueryEqual(favoriteAttributes, attributes)
        );
      return [{ ...entry, draft, favorite }];
    });
  }, [shown, recentQueries, favoriteQueries, search, connectionId]);

  const remove = async (query: ArchivedQuery['query']) => {
    if (changeInProgress.current) return;
    changeInProgress.current = true;
    setBusy(true);
    try {
      await history.remove(query);
      setError(false);
      setRevision((value) => value + 1);
    } catch {
      setError(true);
    } finally {
      changeInProgress.current = false;
      setBusy(false);
    }
  };

  const rows = entries.map(
    ({
      query,
      redacted,
      displayOnly,
      draft,
      display,
      favorite,
    }): HistoryRow => {
      const { _id, _ns, _lastExecuted, _connectionId, ...values } = query;
      const sameScope = _ns === namespace && _connectionId === connectionId;
      const scopeText = [
        everywhere && `${_ns} · ${connectionLabel(_connectionId)}`,
        redacted && 'Values omitted',
        displayOnly && 'Display only',
      ]
        .filter(Boolean)
        .join(' · ');
      const canUse = () => history.canUse(query);
      return {
        id: `archive ${_id}`,
        date: _lastExecuted,
        element: (
          <QueryItemCard
            data-testid="archived-query-list-item"
            title={[
              querySummary(values, display),
              scopeText,
              displayOnly && 'Compass cannot store this query exactly.',
              draft && !sameScope && `Open ${_ns} to use this query.`,
            ]
              .filter(Boolean)
              .join('\n')}
            scope={scopeText}
            date={_lastExecuted}
            favorite={favorite}
            onUse={
              draft && sameScope && !locked
                ? () => onApply(draft, [], canUse)
                : undefined
            }
            actions={
              <>
                <DeleteActionButton
                  label="Delete history entry"
                  disabled={busy}
                  onClick={() => void remove(query)}
                />
                {draft && !sameScope && !locked && (
                  <OpenElsewhereActionButton
                    onClick={() => onOpenElsewhere(_ns, draft, canUse)}
                  />
                )}
              </>
            }
          >
            <QueryItemContent query={values} display={display} />
          </QueryItemCard>
        ),
      };
    }
  );

  return {
    rows: active ? rows : [],
    loading: enabled && active && !error && !shown,
    error: enabled && error,
    onShowOlder:
      !active && rows.length > 0
        ? () => setPaging({ view, older: true, pages: 1 })
        : undefined,
    onShowMore:
      active && shown?.more
        ? () => setPaging({ view, older, pages: pages + 1 })
        : undefined,
  };
}
