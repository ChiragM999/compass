import { useCallback, useSyncExternalStore } from 'react';
import { UUID } from 'bson';
import { globalAppRegistry } from '@mongodb-js/compass-app-registry';

type ProductionProtection = 'off' | 'locked' | number;

const STORAGE_PREFIX = 'COMPASS_PRODUCTION_CONNECTION:';
const UNLOCK_DURATION_MS = 15 * 60 * 1000;

let enabledForWindow = false;
const unlocks = new Map<
  string,
  { marker: string; deadline: number; timeout: ReturnType<typeof setTimeout> }
>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function clearUnlock(id: string): boolean {
  const unlock = unlocks.get(id);
  if (!unlock) {
    return false;
  }
  clearTimeout(unlock.timeout);
  return unlocks.delete(id);
}

function onStorageChange(event: StorageEvent) {
  if (event.storageArea !== window.localStorage) {
    return;
  }
  if (event.key === null) {
    for (const id of unlocks.keys()) {
      clearUnlock(id);
    }
  } else if (event.key.startsWith(STORAGE_PREFIX)) {
    clearUnlock(event.key.slice(STORAGE_PREFIX.length));
  } else {
    return;
  }
  notify();
}

export function configureProductionProtection(enabled: boolean): void {
  if (enabledForWindow === enabled || typeof window === 'undefined') {
    return;
  }
  enabledForWindow = enabled;
  if (enabled) {
    window.addEventListener('storage', onStorageChange);
  } else {
    window.removeEventListener('storage', onStorageChange);
    for (const id of unlocks.keys()) {
      clearUnlock(id);
    }
  }
  notify();
}

function storage(): Storage {
  if (!enabledForWindow) {
    throw new Error('Production protection is unavailable here.');
  }
  return window.localStorage;
}

export function getProductionProtection(
  id: string | undefined
): ProductionProtection {
  if (!enabledForWindow || id === undefined) {
    return 'off';
  }
  let marker: string | null;
  try {
    marker = storage().getItem(STORAGE_PREFIX + id);
  } catch {
    return 'locked';
  }
  if (marker === null) {
    return 'off';
  }
  const unlock = unlocks.get(id);
  return unlock?.marker === marker && unlock.deadline > Date.now()
    ? unlock.deadline
    : 'locked';
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useProductionProtection(
  id: string | undefined
): ProductionProtection {
  return useSyncExternalStore(
    subscribe,
    useCallback(() => getProductionProtection(id), [id]),
    () => 'off'
  );
}

export function setProductionProtection(id: string, enabled: boolean): void {
  try {
    const key = STORAGE_PREFIX + id;
    if (enabled) {
      // A fresh marker invalidates older unlocks even before a storage event arrives.
      storage().setItem(key, new UUID().toString());
    } else {
      storage().removeItem(key);
    }
  } catch (cause) {
    throw new Error(
      'Could not save production protection for this connection.',
      {
        cause,
      }
    );
  }
  clearUnlock(id);
  notify();
  globalAppRegistry.emit('production-protection-changed');
}

function prepareProductionConfirmation(
  id: string,
  apply: (marker: string) => void
): () => void {
  const key = STORAGE_PREFIX + id;
  const marker = storage().getItem(key);
  if (marker === null) {
    throw new Error('This connection is no longer marked as Production.');
  }
  return () => {
    if (storage().getItem(key) !== marker) {
      throw new Error(
        'Production protection changed. Confirm the action again.'
      );
    }
    apply(marker);
  };
}

export function prepareProductionRemoval(id: string): () => void {
  return prepareProductionConfirmation(id, () =>
    setProductionProtection(id, false)
  );
}

export function prepareProductionMarkerUnlock(id: string): () => void {
  return prepareProductionConfirmation(id, (marker) => {
    clearUnlock(id);
    unlocks.set(id, {
      marker,
      deadline: Date.now() + UNLOCK_DURATION_MS,
      timeout: setTimeout(() => lockProduction(id), UNLOCK_DURATION_MS),
    });
    notify();
  });
}

export function lockProduction(id: string): void {
  if (clearUnlock(id)) {
    notify();
  }
}
