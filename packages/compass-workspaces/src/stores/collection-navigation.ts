import type { WorkspaceTab } from '@mongodb-js/workspace-info';

export type CollectionLocation = { connectionId: string; namespace: string };

const PIN_STORAGE_KEY = 'compass:collection-pins';
const RECENT_LIMIT = 30;
const recents: CollectionLocation[] = [];
const CLI_CONNECTION_ID = 'autoconnection';
const CLI_PIN_PREFIX = `${CLI_CONNECTION_ID}:`;
let cliGeneration = 0;
let cliPins: CollectionLocation[] = [];

export function sameCollection(a: CollectionLocation, b: CollectionLocation) {
  return a.connectionId === b.connectionId && a.namespace === b.namespace;
}

export function collectionLocation(tab: WorkspaceTab | null) {
  if (tab?.type === 'Collection') {
    return {
      connectionId: tab.connectionId,
      namespace: tab.editViewName ?? tab.namespace,
    };
  }
}

export function rememberCollection(tab: WorkspaceTab | null) {
  if (tab?.type !== 'Collection') {
    return;
  }
  const namespace = tab.editViewName ?? tab.namespace;
  const connectionId = getCollectionPinConnectionId(tab.connectionId);
  if (
    recents[0]?.connectionId === connectionId &&
    recents[0].namespace === namespace
  ) {
    return;
  }

  const previous = recents.findIndex(
    (location) =>
      location.connectionId === connectionId && location.namespace === namespace
  );
  if (previous !== -1) {
    recents.splice(previous, 1);
  }
  recents.unshift({ connectionId, namespace });
  if (recents.length > RECENT_LIMIT) {
    recents.pop();
  }
}

export function getRecentCollections(): readonly CollectionLocation[] {
  return recents;
}

function isCollectionLocation(value: unknown): value is CollectionLocation {
  return (
    typeof value === 'object' &&
    value !== null &&
    'connectionId' in value &&
    typeof value.connectionId === 'string' &&
    'namespace' in value &&
    typeof value.namespace === 'string'
  );
}

export function getCollectionPinConnectionId(connectionId: string) {
  return connectionId === CLI_CONNECTION_ID
    ? `${CLI_PIN_PREFIX}${cliGeneration}`
    : connectionId;
}

export function getCollectionPinLocation({
  connectionId,
  namespace,
}: CollectionLocation): CollectionLocation {
  return {
    connectionId: getCollectionPinConnectionId(connectionId),
    namespace,
  };
}

export function clearDisconnectedCollectionHistory(connectionId: string) {
  if (connectionId !== CLI_CONNECTION_ID) {
    return;
  }
  const pinId = getCollectionPinConnectionId(connectionId);
  for (let i = recents.length - 1; i >= 0; i--) {
    if (recents[i].connectionId === pinId) recents.splice(i, 1);
  }
  cliGeneration++;
  cliPins = [];
}

function isCliPinId(connectionId: string) {
  return (
    connectionId === CLI_CONNECTION_ID ||
    connectionId.startsWith(CLI_PIN_PREFIX)
  );
}

function getSavedCollectionPins(): CollectionLocation[] {
  try {
    const pins: unknown = JSON.parse(
      localStorage.getItem(PIN_STORAGE_KEY) ?? '[]'
    );
    return Array.isArray(pins)
      ? pins
          .filter(isCollectionLocation)
          .filter(({ connectionId }) => !isCliPinId(connectionId))
      : [];
  } catch {
    return [];
  }
}

export function getCollectionPins(): CollectionLocation[] {
  return [...cliPins, ...getSavedCollectionPins()];
}

export function toggleCollectionPin(location: CollectionLocation) {
  const isCli = isCliPinId(location.connectionId);
  if (
    isCli &&
    location.connectionId !== getCollectionPinConnectionId(CLI_CONNECTION_ID)
  ) {
    return getCollectionPins();
  }
  const pins = isCli ? [...cliPins] : getSavedCollectionPins();
  const previous = pins.findIndex((pin) => sameCollection(pin, location));
  if (previous === -1) {
    pins.unshift(location);
  } else {
    pins.splice(previous, 1);
  }
  if (isCli) {
    cliPins = pins;
  } else {
    localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify(pins));
  }
  return getCollectionPins();
}
