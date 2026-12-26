import type { CollectionSubtab } from '@mongodb-js/workspace-info';
import type { useStore } from '../stores/context';
import {
  collectionSubtabSelected,
  getActiveTab,
  getLocalAppRegistryForTab,
} from '../stores/workspaces';
import type { Command } from './commands';

type Store = ReturnType<typeof useStore>;
type Registry = ReturnType<typeof getLocalAppRegistryForTab>;

const isMac = navigator.userAgent.includes('Mac');
const viewKeys = ['L', 'J', 'T'];
const directKeys = new Map([
  ['Enter', { code: 'Enter', label: 'Enter', mod: true }],
  ['F', { code: 'KeyL', label: 'L', mod: true }],
  ['E', { code: 'KeyE', label: 'E', mod: true }],
  ['H', { code: 'F5', label: 'F5', mod: false }],
]);

export function getDirectKey(event: KeyboardEvent, mod: boolean) {
  if (event.shiftKey || event.getModifierState('AltGraph')) return;
  const code = event.code === 'NumpadEnter' ? 'Enter' : event.code;
  const unmodified = !event.ctrlKey && !event.metaKey && !event.altKey;
  for (const [key, binding] of directKeys) {
    if (code === binding.code && (binding.mod ? mod : unmodified)) {
      return key;
    }
  }
}

export function getViewKey(event: KeyboardEvent) {
  // Option alone types symbols on macOS. Leave AltGr combinations alone too.
  if (
    !event.altKey ||
    event.metaKey !== isMac ||
    event.ctrlKey ||
    event.shiftKey ||
    event.getModifierState('AltGraph')
  )
    return;
  return viewKeys.find((_, index) => event.code === 'Digit' + (index + 1));
}

function defineCommands<const T extends readonly [string, string, string][]>(
  entries: T
) {
  return entries;
}
const documents = defineCommands([
  ['list', 'List view', 'L'],
  ['json', 'JSON view', 'J'],
  ['table', 'Table view', 'T'],
  ['filter', 'Focus Filter', 'F'],
  ['searchLoaded', 'Search loaded documents', 'Q'],
  ['project', 'Focus Project', 'P'],
  ['sort', 'Focus Sort', 'S'],
  ['collation', 'Focus Collation', 'C'],
  ['skip', 'Focus Skip', 'K'],
  ['limit', 'Focus Limit', 'M'],
  ['options', 'Toggle Options', 'O'],
  ['explain', 'Explain plan', 'E'],
  ['find', 'Find (run query)', 'Enter'],
  ['reset', 'Reset query', 'R'],
  ['refresh', 'Refresh documents', 'H'],
  ['insert', 'Insert document', 'N'],
  ['elsewhere', 'Open query in another connection', 'G'],
]);

const tabs: [CollectionSubtab, string][] = [
  ['Documents', 'D'],
  ['Aggregations', 'A'],
  ['Schema', 'B'],
  ['Indexes', 'X'],
  ['Validation', 'V'],
];

export type DocumentCommands = Partial<
  Record<(typeof documents)[number][0], () => void>
>;

const aggregations = defineCommands([
  ['run', 'Run pipeline', 'Enter'],
  ['explain', 'Explain pipeline', 'E'],
  ['refresh', 'Refresh pipeline results', 'H'],
]);

type AggregationCommands = Partial<
  Record<(typeof aggregations)[number][0], () => void>
>;

function getAggregationCommands(registry: Registry) {
  let handlers: AggregationCommands | undefined;
  registry.emit('get-aggregation-commands', (commands: AggregationCommands) => {
    handlers = commands;
  });
  return handlers;
}

function getDocumentCommands(registry: Registry) {
  let handlers: DocumentCommands | undefined;
  registry.emit('get-document-commands', (commands: DocumentCommands) => {
    handlers = commands;
  });
  return handlers;
}

export function isCollectionWriteBlocked(registry: Registry) {
  let blocked = false;
  registry.emit('get-collection-write-blocked', (value: boolean) => {
    blocked = value;
  });
  return blocked;
}

function runDocumentCommand(
  store: Store,
  tabId: string,
  name: keyof DocumentCommands
) {
  const tab = getActiveTab(store.getState());
  if (tab?.type !== 'Collection' || tab.id !== tabId) return;
  const registry = getLocalAppRegistryForTab(tabId);
  if (name === 'insert' && isCollectionWriteBlocked(registry)) return;
  if (tab.subTab === 'Documents') {
    getDocumentCommands(registry)?.[name]?.();
    return;
  }

  // Only the selected sub-tab mounts its toolbar. Cancel on navigation
  // so a later visit cannot replay an old command.
  function cleanup() {
    unsubscribe();
    registry.removeListener('document-commands-ready', ready);
  }
  function ready() {
    cleanup();
    getDocumentCommands(registry)?.[name]?.();
  }
  const unsubscribe = store.subscribe(() => {
    const current = getActiveTab(store.getState());
    if (
      current?.type !== 'Collection' ||
      current.id !== tabId ||
      current.subTab !== 'Documents'
    )
      cleanup();
  });
  registry.once('document-commands-ready', ready);
  store.dispatch(collectionSubtabSelected(tabId, 'Documents'));
}

export type CollectionCommand = Command & { key: string };
export function getCollectionCommands(store: Store): CollectionCommand[] {
  const state = store.getState();
  const tab = getActiveTab(state);
  if (tab?.type !== 'Collection') return [];
  const { globalAppRegistry, preferences } = store.dispatch(
    (_dispatch, _getState, services) => services
  );
  const { readOnly, enableImportExport, enableExplainPlan } =
    preferences.getPreferences();
  const { connectionId, namespace, id } = tab;
  const info = state.collectionInfo[`${connectionId}.${namespace}`];
  const registry = getLocalAppRegistryForTab(id);
  const writable =
    !readOnly &&
    info &&
    !info.isReadonly &&
    !isCollectionWriteBlocked(registry);
  const commands: CollectionCommand[] = [];
  const prefix = isMac ? 'Cmd' : 'Ctrl';
  function add(group: string, label: string, key: string, run: Command['run']) {
    const digit = viewKeys.indexOf(key) + 1;
    const binding = directKeys.get(key);
    const direct = digit
      ? `${isMac ? 'Cmd+Option' : 'Alt'}+${digit}`
      : binding && `${binding.mod ? prefix + '+' : ''}${binding.label}`;
    commands.push({
      group,
      label,
      key,
      run,
      shortcut: [direct, `${prefix}+K ${key}`].filter(Boolean).join(' / '),
    });
  }
  const handlers =
    tab.subTab === 'Documents' ? getDocumentCommands(registry) : undefined;
  if (tab.subTab === 'Aggregations') {
    const handlers = getAggregationCommands(registry);
    for (const [name, label, key] of aggregations) {
      const run = handlers?.[name];
      if (run) add('Aggregations', label, key, run);
    }
  }
  for (const [name, label, key] of documents) {
    if (
      (tab.subTab === 'Aggregations' &&
        aggregations.some(([, , binding]) => binding === key)) ||
      (handlers && !handlers[name]) ||
      (name === 'searchLoaded' && !handlers?.searchLoaded) ||
      (name === 'explain' && !enableExplainPlan) ||
      (name === 'insert' && !writable)
    )
      continue;
    add('Documents', label, key, () => runDocumentCommand(store, id, name));
  }
  for (const [view, key] of tabs) {
    if (view !== tab.subTab)
      add('Collection', `Show ${view}`, key, () =>
        store.dispatch(collectionSubtabSelected(id, view))
      );
  }
  if (enableImportExport) {
    if (writable && (!handlers || handlers.insert)) {
      add('Collection', 'Import data', 'I', () => {
        if (isCollectionWriteBlocked(registry)) return;
        globalAppRegistry.emit(
          'open-import',
          { namespace, origin: 'menu' },
          { connectionId },
          {}
        );
      });
    }
    add('Collection', 'Export collection', 'U', () =>
      globalAppRegistry.emit(
        'open-export',
        { exportFullCollection: true, namespace, origin: 'menu' },
        { connectionId }
      )
    );
  }
  return commands;
}
