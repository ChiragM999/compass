export type ChosenFields = {
  fields: readonly string[];
  only: boolean;
  saveFailed?: boolean;
};

export const MAX_CHOSEN_FIELDS = 50;
const MAX_COLLECTIONS = 300;
const MAX_LENGTH = 20_000;
const PREFIX = 'compass-crud/chosen-fields/v1/';
const DEFAULT_CHOICE: ChosenFields = { fields: ['_id'], only: false };
const choices = new Map<string, ChosenFields>();
const listeners = new Set<() => void>();

function storageKey(namespace: string) {
  return PREFIX + namespace.slice(namespace.indexOf('.') + 1);
}

function parse(raw: string | null) {
  if (!raw || raw.length > MAX_LENGTH) return;
  try {
    const entry: unknown = JSON.parse(raw);
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('version' in entry) ||
      entry.version !== 1 ||
      !('fields' in entry) ||
      !Array.isArray(entry.fields) ||
      entry.fields.length > MAX_CHOSEN_FIELDS ||
      !entry.fields.every(
        (field: unknown): field is string => typeof field === 'string'
      ) ||
      new Set(entry.fields).size !== entry.fields.length ||
      !('only' in entry) ||
      typeof entry.only !== 'boolean' ||
      !('savedAt' in entry) ||
      typeof entry.savedAt !== 'number' ||
      !Number.isFinite(entry.savedAt)
    ) {
      return;
    }
    return { fields: entry.fields, only: entry.only, savedAt: entry.savedAt };
  } catch {
    return;
  }
}

export function getChosenFields(namespace: string): ChosenFields {
  const key = storageKey(namespace);
  const cached = choices.get(key);
  if (cached) return cached;
  let next = DEFAULT_CHOICE;
  try {
    const entry = parse(window.localStorage.getItem(key));
    if (entry) next = { fields: entry.fields, only: entry.only };
  } catch {
    // The in-memory choice still works when storage is blocked.
  }
  choices.set(key, next);
  return next;
}

function notify() {
  for (const listener of listeners) listener();
}

function prune(storage: Storage, savedKey: string) {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(PREFIX) && key !== savedKey) keys.push(key);
  }
  if (keys.length < MAX_COLLECTIONS) return;
  const entries = keys.map((key) => ({
    key,
    savedAt: parse(storage.getItem(key))?.savedAt ?? 0,
  }));
  entries.sort((a, b) => a.savedAt - b.savedAt);
  for (const { key } of entries.slice(0, keys.length - MAX_COLLECTIONS + 1)) {
    storage.removeItem(key);
    choices.delete(key);
  }
}

export function setChosenFields(
  namespace: string,
  next: ChosenFields
): boolean {
  const { fields, only } = next;
  if (
    fields.length > MAX_CHOSEN_FIELDS ||
    new Set(fields).size !== fields.length
  ) {
    return false;
  }
  const key = storageKey(namespace);
  const raw = JSON.stringify({ version: 1, fields, only, savedAt: Date.now() });
  let saveFailed = true;
  try {
    if (raw.length <= MAX_LENGTH) {
      const storage = window.localStorage;
      storage.setItem(key, raw);
      saveFailed = false;
      prune(storage, key);
    }
  } catch {
    // A failed write must not discard the user's current layout.
  }
  choices.set(key, { fields: [...fields], only, saveFailed });
  notify();
  return !saveFailed;
}

export function resetChosenFields(namespace: string): void {
  const key = storageKey(namespace);
  try {
    window.localStorage.removeItem(key);
    choices.set(key, DEFAULT_CHOICE);
  } catch {
    choices.set(key, { ...DEFAULT_CHOICE, saveFailed: true });
  }
  notify();
}

function onStorage(event: StorageEvent) {
  if (event.key === null) choices.clear();
  else if (event.key.startsWith(PREFIX)) choices.delete(event.key);
  else return;
  notify();
}

export function subscribeChosenFields(listener: () => void): () => void {
  if (!listeners.size) window.addEventListener('storage', onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      window.removeEventListener('storage', onStorage);
      for (const [key, choice] of choices) {
        if (!choice.saveFailed) choices.delete(key);
      }
    }
  };
}
