import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ConfirmationModal,
  css,
  cx,
  palette,
  spacing,
  thinScrollbarStyles,
  useCurrentValueRef,
  useDarkMode,
} from '@mongodb-js/compass-components';

import {
  useTrackOnChange,
  type TrackFunction,
} from '@mongodb-js/compass-telemetry/provider';
import {
  useConnectionInfo,
  useConnectionInfoRef,
  useConnectionsListRef,
} from '@mongodb-js/compass-connections/provider';
import { usePreferencesContext } from '@mongodb-js/compass-preferences-model/provider';
import {
  createQueryHistory,
  useFavoriteQueryStorageAccess,
  useRecentQueryStorageAccess,
} from '@mongodb-js/my-queries-storage/provider';
import type {
  RecentQuery,
  FavoriteQuery,
} from '@mongodb-js/my-queries-storage';
import {
  applyFromHistory,
  dismissQueryTooLarge,
  fetchRecents,
  openHistoryQueryElsewhere,
} from '../../stores/query-bar-reducer';
import type { BaseQuery } from '../../constants/query-properties';
import { connect } from '../../stores/context';
import type { RootState } from '../../stores/query-bar-store';
import { useArchivedRows } from './archived-rows';
import RecentList from './recent-list';
import FavoriteList from './favorite-list';

const containerStyle = css({
  display: 'flex',
  flexDirection: 'column',
  boxSizing: 'border-box',
  width: 'min(480px, calc(100vw - 32px))',
  maxWidth: '100%',
  maxHeight: '100%',
  padding: spacing[200],
  fontSize: 13,
});

const searchStyles = css({
  boxSizing: 'border-box',
  flexShrink: 0,
  width: '100%',
  height: 32,
  padding: '0 10px',
  border: '1px solid',
  borderRadius: 7,
  color: 'inherit',
  font: 'inherit',
  '&:focus': { outline: 0, borderColor: palette.blue.light1 },
});
const lightSearchStyles = css({
  background: palette.white,
  borderColor: palette.gray.light2,
  '&::placeholder': { color: palette.gray.dark1 },
});
const darkSearchStyles = css({
  background: palette.black,
  borderColor: 'transparent',
  '&::placeholder': { color: palette.gray.light1 },
});

const contentStyles = css({
  overflowY: 'auto',
  minHeight: 72,
  '& > p': { margin: spacing[200] },
});

const footerStyles = css({
  display: 'flex',
  flexWrap: 'wrap',
  flexShrink: 0,
  marginTop: spacing[100],
  paddingTop: 6,
  borderTop: `1px solid ${palette.gray.light2}`,
});
const darkFooterStyles = css({ borderColor: palette.gray.dark2 });

const switchStyles = css({
  padding: '4px 9px',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: palette.gray.dark1,
  font: 'inherit',
  cursor: 'pointer',
  '&:hover': { background: palette.gray.light2 },
  '&:focus-visible': { outline: `2px solid ${palette.blue.light1}` },
  '&[aria-pressed="true"]': { color: palette.green.dark2, fontWeight: 500 },
});
const darkSwitchStyles = css({
  color: palette.gray.light1,
  '&:hover': { background: palette.gray.dark2 },
  '&[aria-pressed="true"]': { color: palette.green.light1 },
});
const clearStyles = css({ marginInlineStart: 'auto' });

type QueryHistoryProps = {
  namespace: string;
  host?: string;
  locked: boolean;
  recentQueries: RootState['queryBar']['recentQueries'];
  favoriteQueries: RootState['queryBar']['favoriteQueries'];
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
  reloadRecents: () => void;
  tooLargeToKeep: boolean;
  onDismissTooLarge: () => void;
  onUpdateFavoriteChoosen: () => void;
  onUpdateRecentChoosen: () => void;
};

const QueryHistory = ({
  namespace,
  host,
  locked,
  recentQueries,
  favoriteQueries,
  onApply,
  onOpenElsewhere: _onOpenElsewhere,
  reloadRecents,
  tooLargeToKeep,
  onDismissTooLarge,
  onUpdateFavoriteChoosen,
  onUpdateRecentChoosen,
}: QueryHistoryProps) => {
  const [tab, setTab] = useState<'recent' | 'favorite'>('recent');
  const [search, setSearch] = useState('');
  const [everywhere, setEverywhere] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState(false);
  const darkMode = useDarkMode();
  const container = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    searchInput.current?.focus();
  }, []);
  const dismissTooLarge = useCurrentValueRef(() => {
    if (tooLargeToKeep) onDismissTooLarge();
  });
  useEffect(() => () => dismissTooLarge.current(), [dismissTooLarge]);
  const preferences = usePreferencesContext();
  const history = useMemo(
    () =>
      createQueryHistory(preferences.queryHistory, () =>
        preferences.getPreferences()
      ),
    [preferences]
  );
  const recentAccess = useRecentQueryStorageAccess();
  const favoriteAccess = useFavoriteQueryStorageAccess();
  const [allRecents, setAllRecents] = useState<RecentQuery[]>();
  const [allFavorites, setAllFavorites] = useState<FavoriteQuery[]>();
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      history.watchChanges(() => {
        setAllRecents(undefined);
        reloadRecents();
      }),
    [history, reloadRecents]
  );

  useEffect(() => {
    if (!everywhere || (tab === 'recent' ? allRecents : allFavorites)) return;
    let current = true;
    void (
      tab === 'recent'
        ? recentAccess
            ?.getStorage()
            .loadAll()
            .then((queries) => {
              if (current) setAllRecents(queries);
            })
        : favoriteAccess
            ?.getStorage()
            .loadAll()
            .then((queries) => {
              if (current) setAllFavorites(queries);
            })
    )?.catch(() => {
      if (current) setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [tab, everywhere, recentAccess, favoriteAccess, allRecents, allFavorites]);
  const displayedRecents = everywhere ? allRecents : recentQueries;
  const connectionInfoRef = useConnectionInfoRef();
  const connections = useConnectionsListRef();
  const { id: currentConnectionId } = useConnectionInfo();
  const connectionLabel = useCallback(
    (id: string | undefined) =>
      (id === currentConnectionId && host) ||
      (id && connections.getConnectionById(id)?.title) ||
      'unknown host',
    [connections, currentConnectionId, host]
  );

  useTrackOnChange(
    (track: TrackFunction) => {
      const connectionInfo = connectionInfoRef.current;
      if (tab === 'favorite') {
        track('Query History Favorites', {}, connectionInfo);
      } else {
        track('Query History Recent', {}, connectionInfo);
      }
    },
    [tab, connectionInfoRef],
    undefined
  );

  const onOpenElsewhere: typeof _onOpenElsewhere = (...args) => {
    _onOpenElsewhere(...args);
    onUpdateRecentChoosen();
  };
  const archived = useArchivedRows({
    enabled: tab === 'recent' && !!preferences.queryHistory,
    history,
    search,
    everywhere,
    namespace,
    connectionId: currentConnectionId,
    connectionLabel,
    locked,
    recentQueries: displayedRecents,
    favoriteQueries,
    onApply,
    onOpenElsewhere,
  });

  const switchClass = cx(switchStyles, darkMode && darkSwitchStyles);
  return (
    // The keys move between the buttons and the search field inside.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      data-testid="query-history"
      className={containerStyle}
      ref={container}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const { target } = event;
        if (!(target instanceof Node)) return;
        const lines = Array.from(
          container.current?.querySelectorAll<HTMLElement>(
            '[data-history-result]'
          ) ?? []
        );
        const index = lines.findIndex((line) =>
          line.parentElement?.contains(target)
        );
        if (index === -1 && target !== searchInput.current) return;
        event.preventDefault();
        if (event.key === 'ArrowDown') {
          lines[Math.min(index + 1, lines.length - 1)]?.focus();
        } else {
          (lines[index - 1] ?? searchInput.current)?.focus();
        }
      }}
    >
      <input
        type="text"
        aria-label="Search your queries"
        placeholder="Search your queries"
        className={cx(
          searchStyles,
          darkMode ? darkSearchStyles : lightSearchStyles
        )}
        value={search}
        ref={searchInput}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && search) {
            event.stopPropagation();
            setSearch('');
          }
        }}
      />
      <div className={cx(contentStyles, thinScrollbarStyles)}>
        {tab === 'recent' && tooLargeToKeep && (
          <p role="status">
            The last query is too large to keep in the history.
          </p>
        )}
        {clearError && <p role="alert">Could not clear query history.</p>}
        {failed && <p role="alert">Could not load saved queries.</p>}
        {tab === 'recent' && (
          <RecentList
            search={search}
            scope={
              everywhere
                ? { namespace, connectionId: currentConnectionId }
                : undefined
            }
            queriesEverywhere={allRecents}
            connectionLabel={connectionLabel}
            locked={locked}
            onDeleted={(id) =>
              setAllRecents((rows) => rows?.filter((row) => row._id !== id))
            }
            archived={archived}
            onUpdateRecentChoosen={onUpdateRecentChoosen}
            onSaveFavorite={() => setTab('favorite')}
          />
        )}
        {tab === 'favorite' && (!everywhere || allFavorites) && (
          <FavoriteList
            search={search}
            scope={everywhere ? { namespace, host } : undefined}
            queriesEverywhere={allFavorites}
            locked={locked}
            onDeleted={(id) =>
              setAllFavorites((rows) => rows?.filter((row) => row._id !== id))
            }
            onUpdateFavoriteChoosen={onUpdateFavoriteChoosen}
          />
        )}
      </div>
      <div className={cx(footerStyles, darkMode && darkFooterStyles)}>
        <button
          type="button"
          className={switchClass}
          data-testid="past-queries-this-collection"
          aria-pressed={!everywhere}
          onClick={() => {
            setFailed(false);
            setEverywhere(false);
          }}
        >
          This collection
        </button>
        {preferences.queryHistory && (
          <button
            type="button"
            className={switchClass}
            data-testid="past-queries-everywhere"
            aria-pressed={everywhere}
            onClick={() => {
              setFailed(false);
              setEverywhere(true);
            }}
          >
            Everywhere
          </button>
        )}
        <button
          type="button"
          className={switchClass}
          data-testid="past-queries-favorites"
          aria-pressed={tab === 'favorite'}
          onClick={() => {
            setFailed(false);
            setTab(tab === 'favorite' ? 'recent' : 'favorite');
          }}
        >
          Favorites
        </button>
        {preferences.queryHistory && (
          <button
            type="button"
            className={cx(switchClass, clearStyles)}
            data-testid="past-queries-clear"
            disabled={clearing}
            onClick={() => setConfirmClear(true)}
          >
            Clear…
          </button>
        )}
      </div>
      {confirmClear && (
        <ConfirmationModal
          open
          title="Clear query history?"
          variant="danger"
          cancelButtonProps={{ onClick: () => setConfirmClear(false) }}
          confirmButtonProps={{
            children: 'Delete',
            onClick: () => {
              setConfirmClear(false);
              setClearing(true);
              void history
                .clear()
                .then(
                  () => setClearError(false),
                  () => setClearError(true)
                )
                .finally(() => setClearing(false));
            },
          }}
        >
          Delete automatic query history and recents for all collections?
          Favorites stay.
        </ConfirmationModal>
      )}
    </div>
  );
};

export default connect(
  ({
    queryBar: {
      namespace,
      host,
      conditions,
      recentQueries,
      favoriteQueries,
      queryTooLargeToKeep,
    },
  }: RootState) => ({
    namespace,
    host,
    locked: !!conditions,
    recentQueries,
    favoriteQueries,
    tooLargeToKeep: !!queryTooLargeToKeep,
  }),
  {
    onApply: applyFromHistory,
    reloadRecents: () => fetchRecents(true),
    onDismissTooLarge: dismissQueryTooLarge,
    onOpenElsewhere: openHistoryQueryElsewhere,
  }
)(QueryHistory);
