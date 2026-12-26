import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  css,
  cx,
  fontFamilies,
  palette,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { Binary, Long, ObjectId, UUID } from 'bson';
import type { WorkspacesServices } from '..';
import { useStore } from '../stores/context';
import { getActiveTab, openWorkspace } from '../stores/workspaces';

type DataService = ReturnType<
  WorkspacesServices['connections']['getDataServiceForConnection']
>;

type Namespace = {
  name: string;
  type: string;
  inferred_from_privileges: boolean;
  oplog?: boolean;
  special?: boolean;
  specialish?: boolean;
};
export type IdSearchScope = {
  tabId: string;
  connectionId: string;
  connectionTitle: string;
  database: string;
  dataService: DataService;
};

type Id = string | ObjectId | UUID | number | Long;
type CollectionResult = {
  name: string;
  matches: Id[];
  limitReached: boolean;
};
type Database = ReturnType<
  WorkspacesServices['instancesManager']['getMongoDBInstanceForConnection']
>['databases'][number];
const ID_INDEX = { _id: 1 };
const RESULT_LIMIT = 2;
const BATCH_SIZE = 50;

const FORM_NAMES = {
  Text: 'text',
  ObjectId: 'ObjectId',
  UUID: 'UUID (subtype 4)',
  Number: 'number',
};

const MAX_LONG = BigInt(Long.MAX_VALUE.toString());

function getForm(id: Id): keyof typeof FORM_NAMES {
  if (typeof id === 'string') return 'Text';
  if (id instanceof ObjectId) return 'ObjectId';
  return id instanceof UUID ? 'UUID' : 'Number';
}

function parseNumber(text: string): number | Long | undefined {
  // Leading zeros are kept in codes, not in numbers
  if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)) return;
  const value = Number(text);
  if (text.includes('.') || Number.isSafeInteger(value)) return value;
  const digits = BigInt(text);
  if (digits <= MAX_LONG && digits >= -MAX_LONG) return Long.fromString(text);
}

/**
 * Removes the spaces and the ObjectId("...") or UUID("...") around a pasted id
 */
export function unwrapId(input: string): string {
  const text = input.trim();
  const [, , id] =
    /^(?:new\s+)?(?:ObjectId|UUID)\(\s*(["'])([\da-f-]+)\1\s*\)$/i.exec(text) ??
    [];
  return id && (ObjectId.isValid(id) || UUID.isValid(id)) ? id : text;
}

/**
 * Every _id the text can mean. A text has at most RESULT_LIMIT of them: no text
 * is an ObjectId, a UUID and a number at the same time.
 */
export function getIdForms(text: string): Id[] {
  const forms: Id[] = [text];
  if (/^[\da-f]{24}$/i.test(text)) forms.push(new ObjectId(text));
  else if (UUID.isValid(text)) forms.push(new UUID(text));
  else {
    const number = parseNumber(text);
    if (number !== undefined) forms.push(number);
  }
  return forms;
}

function isMatch(candidate: Id, _id: unknown): boolean {
  if (typeof candidate === 'string') return candidate === _id;
  if (candidate instanceof ObjectId)
    return _id instanceof ObjectId && candidate.equals(_id);
  if (candidate instanceof UUID) {
    return (
      _id instanceof Binary &&
      _id.sub_type === Binary.SUBTYPE_UUID &&
      candidate.toString('hex') === _id.toString('hex')
    );
  }
  // The server compared the value, whatever the number type of the _id is
  return (
    typeof _id === 'number' ||
    (typeof _id === 'object' &&
      _id !== null &&
      '_bsontype' in _id &&
      ['Int32', 'Double', 'Long', 'Decimal128'].includes(String(_id._bsontype)))
  );
}

export function getIdSearchDatabase(tab: ReturnType<typeof getActiveTab>) {
  const database =
    tab?.type === 'Collection'
      ? tab.namespace.split('.', 1)[0]
      : tab?.type === 'Collections'
        ? tab.namespace
        : undefined;
  return database === 'local' ? undefined : database;
}

export function getCachedSearchDatabase(
  instancesManager: WorkspacesServices['instancesManager'],
  connectionId: string,
  database: string
) {
  return instancesManager
    .listMongoDBInstances()
    .get(connectionId)
    ?.databases.get(database);
}

export function waitForCollectionNames(
  database: Pick<Database, 'collectionsStatus' | 'on' | 'off'>,
  maxTimeMS: number,
  signal: AbortSignal
) {
  return new Promise<void>((resolve) => {
    function checkStatus() {
      if (
        database.collectionsStatus === 'ready' ||
        database.collectionsStatus === 'error'
      ) {
        finish();
      }
    }
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      database.off('change:collectionsStatus', checkStatus);
      resolve();
    }
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(finish, maxTimeMS);
    signal.addEventListener('abort', finish, { once: true });
    database.on('change:collectionsStatus', checkStatus);
    checkStatus();
  });
}

export function getSearchableCollections(namespaces: readonly Namespace[]) {
  return namespaces
    .filter(
      (item) =>
        !item.oplog &&
        !item.special &&
        !item.specialish &&
        item.type === 'collection' &&
        !item.inferred_from_privileges &&
        !item.name.startsWith('system.')
    )
    .map(({ name }) => name)
    .sort();
}

export async function searchIdBatch({
  dataService,
  database,
  names,
  id,
  maxTimeMS,
  signal,
  onResult,
}: {
  dataService: Pick<DataService, 'find'>;
  database: string;
  names: string[];
  id: string;
  maxTimeMS: number;
  signal: AbortSignal;
  onResult: (result: CollectionResult | null) => void;
}) {
  const ids = getIdForms(id);
  const filter = Object.fromEntries([['_id', { $in: ids }]]);
  let next = 0;

  async function worker() {
    while (!signal.aborted && next < names.length) {
      const name = names[next++];
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(abort, maxTimeMS);
      let result: CollectionResult | null = null;
      try {
        const documents = await dataService.find(
          `${database}.${name}`,
          filter,
          {
            projection: { _id: 1 },
            limit: RESULT_LIMIT,
            hint: ID_INDEX,
            maxTimeMS,
          },
          { abortSignal: controller.signal }
        );
        if (!controller.signal.aborted) {
          const matches = ids.filter((candidate) =>
            documents.some(({ _id }) => isMatch(candidate, _id))
          );
          result = {
            name,
            matches,
            limitReached:
              documents.length === RESULT_LIMIT && matches.length < ids.length,
          };
        }
      } catch {
        // A failed read leaves this collection unchecked.
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
      }
      if (!signal.aborted) onResult(result);
    }
  }

  await Promise.all([worker(), worker(), worker()]);
}

const searchStyles = css({
  display: 'grid',
  gap: 8,
  outline: 'none',
  overflowWrap: 'anywhere',
  '& small': { margin: 0 },
});
const idStyles = css({ fontFamily: fontFamilies.code });
const secondaryLightStyles = css({ color: palette.gray.dark1 });
const secondaryDarkStyles = css({ color: palette.gray.light1 });
const resultsStyles = css({
  maxHeight: 'min(45vh, 340px)',
  overflowY: 'auto',
});
const rowStyles = css({
  alignItems: 'center',
  backgroundColor: 'transparent',
  border: 0,
  borderRadius: 4,
  color: 'inherit',
  cursor: 'pointer',
  display: 'grid',
  font: 'inherit',
  gap: 8,
  gridTemplateColumns: 'minmax(0, 1fr) auto',
  minHeight: 32,
  padding: '4px 8px',
  textAlign: 'left',
  width: '100%',
  '&:disabled': { cursor: 'default' },
});
const lightRows = css({
  '& button:enabled:hover, & button[data-selected=true]': {
    backgroundColor: palette.blue.light3,
  },
});
const darkRows = css({
  '& button:enabled:hover, & button[data-selected=true]': {
    backgroundColor: palette.blue.dark2,
  },
});
const footerStyles = css({ marginTop: 8 });

export function GoToIdSearch({
  id,
  scope,
  onClose,
}: {
  id: string;
  scope: IdSearchScope;
  onClose: () => void;
}) {
  const store = useStore();
  const { connections, preferences, instancesManager } = store.dispatch(
    (_dispatch, _getState, services) => services
  );
  const [metadata, setMetadata] = useState<{
    names: string[];
    skipped: number;
    incomplete: boolean;
  }>();
  const controller = useRef<AbortController>();
  const darkMode = useDarkMode();
  const content = useRef<HTMLDivElement>(null);
  const resultList = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<string>();
  const offset = useRef(0);
  const [running, setRunning] = useState(true);
  const [stopped, setStopped] = useState(false);
  const [progress, setProgress] = useState<{
    checked: number;
    failed: number;
    results: CollectionResult[];
  }>({
    checked: 0,
    failed: 0,
    results: [],
  });

  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    function stop() {
      current.abort();
      setStopped(true);
      setRunning(false);
    }
    function checkScope() {
      const tab = getActiveTab(store.getState());
      if (
        tab?.id !== scope.tabId ||
        getIdSearchDatabase(tab) !== scope.database ||
        connections.getConnectionById(scope.connectionId)?.status !==
          'connected'
      ) {
        stop();
      }
    }
    const unsubscribe = store.subscribe(checkScope);
    function onDisconnect(connectionId: string) {
      if (connectionId === scope.connectionId) stop();
    }
    connections.on('disconnected', onDisconnect);
    scope.dataService.on('close', stop);
    checkScope();
    content.current?.focus();
    return () => {
      current.abort();
      unsubscribe();
      connections.off('disconnected', onDisconnect);
      scope.dataService.off('close', stop);
    };
  }, [connections, scope, store]);

  const [timeLimit] = useState(() => {
    const { maxTimeMS, maxTimeMSEnvLimit } = preferences.getPreferences();
    return Math.min(
      2000,
      ...[maxTimeMS, maxTimeMSEnvLimit].filter(
        (value): value is number => typeof value === 'number' && value > 0
      )
    );
  });
  useEffect(() => {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted) return;
    const waitSignal = signal;
    const database = getCachedSearchDatabase(
      instancesManager,
      scope.connectionId,
      scope.database
    );
    async function readMetadata() {
      if (database)
        await waitForCollectionNames(database, timeLimit, waitSignal);
      if (waitSignal.aborted) return;
      const collections = database?.collections ?? [];
      const names = getSearchableCollections(collections);
      setMetadata({
        names,
        skipped: collections.length - names.length,
        incomplete:
          database?.collectionsStatus !== 'ready' ||
          database.inferred_from_privileges ||
          collections.some((collection) => collection.inferred_from_privileges),
      });
    }
    void readMetadata();
  }, [instancesManager, scope, timeLimit]);

  useEffect(() => {
    if (
      !running ||
      !metadata ||
      !controller.current ||
      controller.current.signal.aborted
    )
      return;
    const { signal } = controller.current;
    const start = offset.current;
    const names = metadata.names.slice(start, start + BATCH_SIZE);
    offset.current += names.length;
    let checked = 0;
    let failed = 0;
    let results: CollectionResult[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    function publish() {
      clearTimeout(timer);
      timer = undefined;
      const delta = { checked, failed, results };
      checked = 0;
      failed = 0;
      results = [];
      if (!signal.aborted) {
        setProgress((previous) => ({
          checked: previous.checked + delta.checked,
          failed: previous.failed + delta.failed,
          results: [...previous.results, ...delta.results],
        }));
      }
    }
    void Promise.resolve()
      .then(() =>
        searchIdBatch({
          dataService: scope.dataService,
          database: scope.database,
          names,
          id,
          maxTimeMS: timeLimit,
          signal,
          onResult(result) {
            if (result) {
              checked++;
              if (result.matches.length || result.limitReached)
                results.push(result);
            } else {
              failed++;
            }
            timer ??= setTimeout(publish, 200);
          },
        })
      )
      .then(() => {
        publish();
        if (!signal.aborted) setRunning(false);
      });
    return () => {
      clearTimeout(timer);
      if (signal.aborted) offset.current = start;
    };
  }, [id, metadata, running, scope, timeLimit]);

  function open(name: string, id: Id) {
    if (controller.current?.signal.aborted) return;
    controller.current?.abort();
    store.dispatch(
      openWorkspace(
        {
          type: 'Collection',
          initialSubtab: 'Documents',
          connectionId: scope.connectionId,
          namespace: `${scope.database}.${name}`,
          initialQuery: {
            filter: { _id: id },
          },
          applyInitialQuery: true,
        },
        { newTab: true }
      )
    );
    onClose();
  }

  const { checked, failed, results } = progress;
  const found = results.filter(({ matches }) => matches.length > 0);
  const hasMatches = found.length > 0;
  useEffect(() => {
    if (hasMatches && content.current === document.activeElement) {
      resultList.current?.querySelector('button')?.focus();
    }
  }, [hasMatches]);

  function moveFocus(event: React.KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = Array.from(
      resultList.current?.querySelectorAll('button') ?? []
    );
    if (!rows.length) return;
    const index = rows.findIndex((row) => row === event.currentTarget);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next =
      index < 0
        ? step === 1
          ? 0
          : rows.length - 1
        : (index + step + rows.length) % rows.length;
    event.preventDefault();
    rows[next].focus();
  }

  const remaining = (metadata?.names.length ?? 0) - checked - failed;
  const total = (metadata?.names.length ?? 0) + (metadata?.skipped ?? 0);
  const secondaryStyles = darkMode ? secondaryDarkStyles : secondaryLightStyles;
  const first = found[0];
  const firstKey =
    first && JSON.stringify([first.name, getForm(first.matches[0])]);
  const searchedAs = getIdForms(id)
    .map((form) => FORM_NAMES[getForm(form)])
    .join(' and ');
  return (
    <div className={searchStyles} ref={content} tabIndex={-1}>
      <small className={secondaryStyles}>
        Searching{' '}
        <code className={idStyles} title={id}>
          {id.length > 8 ? `${id.slice(0, 8)}…` : id}
        </code>{' '}
        in {scope.connectionTitle} / {scope.database}
      </small>
      <small role="status">
        {metadata
          ? running || stopped
            ? `Checked ${checked} of ${total} collections`
            : `Found in ${found.length} of ${total} collections`
          : stopped
            ? 'Search stopped'
            : 'Waiting for collection names…'}
        {metadata && stopped ? '. Search stopped' : ''}
        {metadata?.skipped ? `. Skipped ${metadata.skipped}` : ''}
        {failed ? `. Failed ${failed}` : ''}
        {metadata && !running ? `. Searched as ${searchedAs}` : ''}
      </small>
      {metadata?.incomplete && (
        <small className={secondaryStyles}>
          Collection names may be incomplete due to permissions or missing
          metadata.
        </small>
      )}
      {results.length > 0 && (
        <div
          ref={resultList}
          className={cx(resultsStyles, darkMode ? darkRows : lightRows)}
          aria-label="Matching collections"
          role="group"
        >
          {results.map(({ name, matches, limitReached }) => (
            <div key={name}>
              {matches.map((id) => {
                const key = JSON.stringify([name, getForm(id)]);
                const selected = key === (selection ?? firstKey) && !stopped;
                return (
                  <button
                    key={key}
                    className={rowStyles}
                    type="button"
                    disabled={stopped}
                    data-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onFocus={() => setSelection(key)}
                    onKeyDown={moveFocus}
                    onClick={() => open(name, id)}
                  >
                    <span>{name}</span>
                    <span className={secondaryStyles}>{getForm(id)}</span>
                  </button>
                );
              })}
              {limitReached && (
                <small className={secondaryStyles}>
                  {name}:{' '}
                  {matches.length
                    ? 'Other form not checked'
                    : 'Result limit reached'}
                </small>
              )}
            </div>
          ))}
        </div>
      )}
      {!running && !stopped && remaining > 0 && (
        <div className={footerStyles}>
          <Button
            type="button"
            size="small"
            onClick={() => {
              const selected =
                resultList.current?.querySelector<HTMLButtonElement>(
                  'button[data-selected=true]'
                );
              (selected ?? content.current)?.focus();
              setRunning(true);
            }}
          >
            Check the next {Math.min(BATCH_SIZE, remaining)}
          </Button>
        </div>
      )}
    </div>
  );
}
