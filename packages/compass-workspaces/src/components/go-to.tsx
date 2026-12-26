import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Button,
  Modal,
  openToast,
  css,
  palette,
  useDarkMode,
} from '@mongodb-js/compass-components';
import {
  useConnectionActions,
  useConnectionsListRef,
  useConnectable,
} from '@mongodb-js/compass-connections/provider';
import { useStore } from '../stores/context';
import {
  duplicateTab,
  getActiveTab,
  openWorkspace,
  selectTab,
} from '../stores/workspaces';
import {
  getCollectionPinConnectionId,
  getCollectionPinLocation,
  getCollectionPins,
  getRecentCollections,
  sameCollection,
  toggleCollectionPin,
} from '../stores/collection-navigation';
import {
  getIdSearchDatabase,
  GoToIdSearch,
  type IdSearchScope,
  unwrapId,
} from './go-to-id-search';
import { getCommands } from './commands';
import {
  indexCommands,
  indexDestinations,
  indexHistory,
  matchDestinations,
  type Destination,
} from './go-to-index';

type IdSearchAction = Omit<Destination, 'target' | 'name' | 'search'> & {
  target: { kind: 'Find ID' };
};

const dialogStyles = css({
  width: 660,
  border: 0,
  '& form': { padding: 16 },
  '& h2': { margin: '0 36px 12px 0', fontSize: 18 },
  '& input': {
    width: '100%',
    font: 'inherit',
    color: 'inherit',
    background: 'transparent',
    border: '1px solid currentColor',
    borderRadius: 6,
    padding: '8px 12px',
  },
  '& [role=listbox]': {
    minHeight: 40,
    maxHeight: 'min(55vh, 390px)',
    margin: '8px 0',
    overflowY: 'auto',
  },
  '& [role=option]': {
    display: 'grid',
    gridTemplateColumns: '92px minmax(0, 3fr) minmax(0, 1fr)',
    gap: 8,
    alignItems: 'center',
    minHeight: 32,
    padding: '4px 8px',
    borderRadius: 4,
    cursor: 'pointer',
  },
  '& [data-commands=true] [role=option]': {
    gridTemplateColumns: '92px minmax(0, 1fr) auto',
  },
  '& [role=option] > span': {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  '& small': { display: 'block', marginTop: 6 },
});
const lightStyles = css({
  '& [aria-selected=true]': { background: palette.blue.light3 },
});
const darkStyles = css({
  '& [aria-selected=true]': { background: palette.blue.dark2 },
});

function preventOptionFocus(event: React.MouseEvent) {
  event.preventDefault();
}

export default function GoTo({
  initialQuery,
  onClose,
  previousFocus,
}: {
  initialQuery: string;
  previousFocus?: Element | null;
  onClose(this: void): void;
}) {
  const store = useStore();
  const connections = useConnectionsListRef();
  const actions = useConnectionActions();
  const canConnect = useConnectable();
  const { instancesManager: manager, connections: connectionService } =
    store.dispatch((_dispatch, _getState, services) => services);
  const darkMode = useDarkMode();
  const titleId = useId();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const selectedRow = useRef<HTMLDivElement>(null);
  const [connectionSnapshot] = useState(() => connections.current);
  const [cliConnectionGeneration] = useState(() =>
    getCollectionPinConnectionId('autoconnection')
  );
  function isCurrentConnection(connectionId: string) {
    return (
      connectionId !== 'autoconnection' ||
      cliConnectionGeneration === getCollectionPinConnectionId(connectionId)
    );
  }
  const [activeTab] = useState(() => getActiveTab(store.getState()));
  const [idSearch, setIdSearch] = useState<{
    id: string;
    scope: IdSearchScope;
  }>();
  const scopeConnection =
    activeTab?.type === 'Collection' || activeTab?.type === 'Collections'
      ? connectionSnapshot.find(
          ({ info, status }) =>
            status === 'connected' && info.id === activeTab.connectionId
        )
      : undefined;
  const scopeDatabase = getIdSearchDatabase(activeTab);
  const [query, setQuery] = useState(initialQuery);
  const [pins, setPins] = useState(getCollectionPins);
  const [selection, setSelection] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  const [index, setIndex] = useState(() =>
    indexDestinations(
      store.getState().tabs,
      connectionSnapshot,
      manager.listMongoDBInstances(),
      canConnect
    )
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const instances = manager.listMongoDBInstances();
    const connected = connectionSnapshot.filter(
      ({ status }) => status === 'connected'
    );
    async function load() {
      let failed = false;
      let changed = false;
      for (const { info } of connected) {
        if (signal.aborted) {
          return;
        }
        const instance = instances.get(info.id);
        if (!instance) {
          failed = true;
          continue;
        }
        try {
          const dataService = connectionService.getDataServiceForConnection(
            info.id
          );
          if (instance.databasesStatus !== 'ready') {
            changed = true;
            await instance.fetchDatabases({ dataService });
          }
          const databases = instance.databases.filter(
            (db) => db.collectionsStatus !== 'ready'
          );
          changed ||= databases.length > 0;
          let next = 0;
          const fetchCollections = async () => {
            while (!signal.aborted && next < databases.length) {
              const database = databases[next++];
              try {
                await database.fetchCollections({ dataService });
              } catch {
                failed = true;
              }
            }
          };
          await Promise.all([fetchCollections(), fetchCollections()]);
        } catch {
          failed = true;
        }
      }
      if (!signal.aborted) {
        if (changed) {
          setIndex(
            indexDestinations(
              store.getState().tabs,
              connections.current,
              manager.listMongoDBInstances(),
              canConnect
            )
          );
        }
        setIncomplete(failed);
        setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [
    canConnect,
    connections,
    connectionService,
    connectionSnapshot,
    manager,
    store,
  ]);

  const history = useMemo(
    () => indexHistory(pins, getRecentCollections(), connectionSnapshot),
    [pins, connectionSnapshot]
  );
  // Same as in code editors: ">" in front switches to commands
  const isCommand = query.startsWith('>');
  const commands = useMemo(
    () =>
      isCommand
        ? indexCommands(getCommands(store, actions, previousFocus))
        : [],
    [isCommand, store, actions, previousFocus]
  );
  const [showAllCommands, setShowAllCommands] = useState(false);
  const text = isCommand ? query.slice(1) : query;
  const id = unwrapId(text);
  const matches = useMemo(() => {
    const destinations = isCommand
      ? matchDestinations(commands, text, commands.length)
      : !query.trim() && history.length > 0
        ? history
        : matchDestinations(index, query);
    if (!id || !scopeConnection || !scopeDatabase) return destinations;

    const search: IdSearchAction = {
      label: 'Find ID in this database',
      detail: `${scopeConnection.title} / ${scopeDatabase}`,
      key: 'find-id-in-database',
      target: { kind: 'Find ID' },
    };
    return [...destinations, search];
  }, [
    commands,
    history,
    id,
    index,
    isCommand,
    query,
    scopeConnection,
    scopeDatabase,
    text,
  ]);
  const selectedIndex = selection
    ? matches.findIndex((item) => item.key === selection)
    : -1;
  const current = matches.length > 0 ? Math.max(0, selectedIndex) : -1;
  // The listbox fits at most 13 rows. Keep the full command index for
  // filtering and wraparound without mounting offscreen rows on open.
  const rows =
    isCommand && !showAllCommands && current < 13
      ? matches.slice(0, 15)
      : matches;
  const selected = matches[current];
  const selectedCollection =
    selected?.collection && getCollectionPinLocation(selected.collection);
  const isPinned = selectedCollection
    ? pins.some((pin) => sameCollection(pin, selectedCollection))
    : false;

  function togglePin() {
    if (
      !selectedCollection ||
      (selected?.collection &&
        !isCurrentConnection(selected.collection.connectionId))
    ) {
      return;
    }
    try {
      setPins(toggleCollectionPin(selectedCollection));
    } catch {
      openToast('collection-pin', {
        title: 'Could not save collection pins',
        variant: 'warning',
      });
    }
    input.current?.focus();
  }

  useEffect(() => {
    selectedRow.current?.scrollIntoView({ block: 'nearest' });
  }, [current, matches]);

  function activate(item: Destination | IdSearchAction, newTab: boolean) {
    const { target } = item;
    if (target.kind === 'Find ID') {
      const tab = getActiveTab(store.getState());
      if (
        activeTab &&
        scopeConnection &&
        scopeDatabase &&
        tab?.id === activeTab.id &&
        getIdSearchDatabase(tab) === scopeDatabase &&
        isCurrentConnection(scopeConnection.info.id) &&
        connections.getConnectionById(scopeConnection.info.id)?.status ===
          'connected'
      ) {
        try {
          setIdSearch({
            id,
            scope: {
              tabId: activeTab.id,
              database: scopeDatabase,
              connectionId: scopeConnection.info.id,
              connectionTitle: scopeConnection.title,
              dataService: connectionService.getDataServiceForConnection(
                scopeConnection.info.id
              ),
            },
          });
        } catch {
          openToast('find-id', {
            title: 'Connection is unavailable',
            variant: 'warning',
          });
        }
      }
      return;
    }
    if (target.kind === 'Command') {
      onClose();
      // After the focus went back, so that a dialog can take it
      requestAnimationFrame(target.run);
      return;
    }
    if (target.kind === 'Open tab') {
      const tabIndex = store
        .getState()
        .tabs.findIndex((tab) => tab.id === target.tabId);
      if (tabIndex >= 0) {
        store.dispatch(newTab ? duplicateTab(tabIndex) : selectTab(tabIndex));
      }
    } else if (target.kind === 'Connect') {
      const connection = connections.getConnectionById(target.connectionId);
      if (connection && canConnect(target.connectionId)) {
        void actions.connect(connection.info);
      }
    } else if (
      isCurrentConnection(target.connectionId) &&
      connections.getConnectionById(target.connectionId)?.status === 'connected'
    ) {
      store.dispatch(
        openWorkspace(
          {
            type: target.kind === 'Database' ? 'Collections' : 'Collection',
            connectionId: target.connectionId,
            namespace: target.namespace,
          },
          { newTab }
        )
      );
    }
    onClose();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) {
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (matches.length > 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setSelection(
          matches[(current + step + matches.length) % matches.length].key
        );
      }
    } else if (event.shiftKey && event.key === 'F10' && selectedCollection) {
      event.preventDefault();
      togglePin();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat && current >= 0) {
        activate(
          matches[current],
          event.shiftKey || event.ctrlKey || event.metaKey
        );
      }
    }
  }

  function onResultClick(event: React.MouseEvent<HTMLDivElement>) {
    const position = Number(event.currentTarget.dataset.index);
    const item = matches[position];
    if (item) {
      activate(item, event.shiftKey || event.ctrlKey || event.metaKey);
    }
  }

  const modalProps = {
    open: true,
    setOpen: onClose,
    'aria-labelledby': titleId,
    className: `${dialogStyles} ${darkMode ? darkStyles : lightStyles}`,
  };
  if (idSearch) {
    // LeafyGreen closes an open dialog when initialFocus changes
    return (
      <Modal {...modalProps} initialFocus={input}>
        <form onSubmit={(event) => event.preventDefault()}>
          <h2 id={titleId}>Find an ID anywhere</h2>
          <GoToIdSearch {...idSearch} onClose={onClose} />
        </form>
      </Modal>
    );
  }
  return (
    <Modal {...modalProps} initialFocus={input}>
      <form onSubmit={(event) => event.preventDefault()}>
        <h2 id={titleId}>{isCommand ? 'Commands' : 'Go to'}</h2>
        <input
          ref={input}
          role="combobox"
          aria-label="Search tabs, databases and collections"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded="true"
          aria-activedescendant={
            current >= 0 ? `${listId}-${current}` : undefined
          }
          placeholder="Search tabs, databases and collections"
          value={query}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setSelection(null);
          }}
        />
        <div
          id={listId}
          role="listbox"
          data-commands={isCommand}
          aria-label="Destinations"
          onScroll={
            rows !== matches ? () => setShowAllCommands(true) : undefined
          }
        >
          {rows.map((item, at) => (
            <div
              key={item.key}
              id={`${listId}-${at}`}
              data-index={at}
              role="option"
              tabIndex={-1}
              onKeyDown={onKeyDown}
              aria-selected={current === at}
              ref={current === at ? selectedRow : undefined}
              onMouseDown={preventOptionFocus}
              onClick={onResultClick}
            >
              <span>{item.category ?? item.target.kind}</span>
              <span title={item.label}>{item.label}</span>
              <span title={item.detail}>{item.detail}</span>
            </div>
          ))}
        </div>
        {loading && !isCommand ? (
          <small role="status">Loading collection names…</small>
        ) : incomplete && !isCommand ? (
          <small role="status">Some names could not be loaded.</small>
        ) : matches.length === 0 ? (
          <small role="status">No matches</small>
        ) : null}
        {!isCommand && (
          <Button
            type="button"
            size="xsmall"
            disabled={!selectedCollection}
            onClick={togglePin}
            aria-keyshortcuts="Shift+F10"
          >
            {isPinned ? 'Unpin collection' : 'Pin collection'}
          </Button>
        )}
        <small>
          {isCommand
            ? 'Up/Down to select · Enter to run · Esc to close'
            : 'Up/Down to select · Enter to open · Shift+Enter for a new tab · > for commands · Esc to close'}
        </small>
      </form>
    </Modal>
  );
}
