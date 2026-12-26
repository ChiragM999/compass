import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { css } from '@leafygreen-ui/emotion';
import type { Element, Document } from '@mongodb-js/hadron-document';

export type CollectionLink = {
  from: string;
  field: string;
  to: string;
  toField: string;
  guess: boolean;
};

export type CollectionLinkSource = CollectionLink & { databases?: string[] };

export type CollectionLinkChoice = Pick<
  CollectionLink,
  'from' | 'field' | 'to'
>;

type CatalogData = {
  remembered: CollectionLinkChoice[];
  files: CollectionLinkSource[];
  diagrams: CollectionLinkSource[];
};

const arrayPosition = /^\d+$/;

function isFieldKey(key: string): boolean {
  return !arrayPosition.test(key);
}

export function normalizeLinkPath(path: string): string {
  if (!path.includes('.')) return isFieldKey(path) ? path : '';
  return path.split('.').filter(isFieldKey).join('.');
}

export function isLinkQueryPath(path: string): boolean {
  return path
    .split('.')
    .every(
      (key) => key && key !== '*' && !key.startsWith('$') && !key.includes('\0')
    );
}

type PatternNode = {
  children: Map<string, PatternNode>;
  links?: CollectionLink[];
};

function collectMatches(
  node: PatternNode,
  path: string[],
  depth: number,
  matches: CollectionLink[]
) {
  if (depth === path.length) {
    if (node.links) matches.push(...node.links);
    return;
  }
  const exact = node.children.get(path[depth]);
  const wildcard = node.children.get('*');
  if (exact) collectMatches(exact, path, depth + 1, matches);
  if (wildcard && wildcard !== exact)
    collectMatches(wildcard, path, depth + 1, matches);
}

const NO_LINKS: readonly CollectionLink[] = [];

/** The links that one source has for a collection */
class SourceFields {
  readonly fields = new Map<string, CollectionLink[]>();
  private patterns?: PatternNode;

  add(link: CollectionLink) {
    let targets = this.fields.get(link.field);
    if (!targets) {
      targets = [];
      this.fields.set(link.field, targets);
      const path = link.field.split('.');
      if (path.includes('*')) this.addPattern(path, targets);
    }
    if (!hasTarget(targets, link)) targets.push(link);
  }

  private addPattern(path: string[], targets: CollectionLink[]) {
    let parent: PatternNode = (this.patterns ??= { children: new Map() });
    for (const key of path) {
      let child = parent.children.get(key);
      if (!child) {
        child = { children: new Map() };
        parent.children.set(key, child);
      }
      parent = child;
    }
    parent.links = targets;
  }

  find(field: string): readonly CollectionLink[] {
    const exact = this.fields.get(field) ?? NO_LINKS;
    if (!this.patterns) return exact;
    const matches: CollectionLink[] = [];
    collectMatches(this.patterns, field.split('.'), 0, matches);
    const results = [...exact];
    for (const match of matches) {
      if (!hasTarget(results, match)) results.push(match);
    }
    return results;
  }
}

type LinkFilter = (link: CollectionLink) => boolean;
const everyLink: LinkFilter = () => true;

class CollectionFields {
  // The remembered choices, the files and the diagrams, in that order
  private readonly sources: SourceFields[] = [];

  add(priority: number, link: CollectionLink) {
    (this.sources[priority] ??= new SourceFields()).add(link);
  }

  /**
   * The links of the first source that has a valid one: a target that this
   * database does not have must not hide the right one of another source
   */
  private resolve(
    isValid: LinkFilter,
    read: (source: SourceFields) => readonly CollectionLink[] | undefined
  ): readonly CollectionLink[] {
    for (const source of this.sources) {
      // A collection does not have to be in every source
      const links = source && read(source)?.filter(isValid);
      if (links?.length) return links;
    }
    return NO_LINKS;
  }

  find(field: string, isValid = everyLink): readonly CollectionLink[] {
    return this.resolve(isValid, (source) => source.find(field));
  }

  all(isValid = everyLink): CollectionLink[] {
    const names = new Set(
      this.sources.flatMap(({ fields }) => [...fields.keys()])
    );
    return [...names].flatMap((name) =>
      this.resolve(isValid, ({ fields }) => fields.get(name))
    );
  }
}

function hasTarget(targets: readonly CollectionLink[], link: CollectionLink) {
  for (const { to, toField } of targets) {
    if (to === link.to && toField === link.toField) return true;
  }
  return false;
}

export class CollectionLinkCatalog {
  private readonly byDatabase = new Map<
    string,
    Map<string, CollectionFields>
  >();

  private readonly data: CatalogData;

  constructor(data: CatalogData) {
    this.data = data;
  }

  private collections(database: string) {
    const existing = this.byDatabase.get(database);
    if (existing) return existing;

    const sources: CollectionLinkSource[][] = [
      this.data.remembered.map((choice) => ({
        ...choice,
        toField: '_id',
        guess: false,
      })),
      this.data.files,
      this.data.diagrams,
    ];
    const collections = new Map<string, CollectionFields>();
    for (const [priority, source] of sources.entries()) {
      for (const { from, to, toField, guess, ...link } of source) {
        if (link.databases && !link.databases.includes(database)) continue;
        const field = normalizeLinkPath(link.field);
        if (!field || !isLinkQueryPath(toField)) continue;
        const fields = collections.get(from) ?? new CollectionFields();
        collections.set(from, fields);
        fields.add(priority, { from, field, to, toField, guess });
      }
    }
    this.byDatabase.set(database, collections);
    return collections;
  }

  fields(database: string, collection: string): CollectionFields | undefined {
    return this.collections(database).get(collection);
  }

  outgoing(
    database: string,
    collection: string,
    isValid?: LinkFilter
  ): CollectionLink[] {
    return this.fields(database, collection)?.all(isValid) ?? [];
  }

  incoming(
    database: string,
    collection: string,
    isValid?: LinkFilter
  ): CollectionLink[] {
    return [...this.collections(database).values()]
      .flatMap((fields) => fields.all(isValid))
      .filter(({ to }) => to === collection);
  }

  choices(): readonly CollectionLinkChoice[] {
    return this.data.remembered;
  }

  choice(collection: string, field: string): CollectionLinkChoice | undefined {
    return this.data.remembered.find(
      (choice) =>
        choice.from === collection && normalizeLinkPath(choice.field) === field
    );
  }
}

export class CollectionLinkService {
  private catalog: CollectionLinkCatalog | undefined;
  private loading: Promise<void> | undefined;
  private writes = Promise.resolve();
  private version = 0;
  private readonly listeners = new Set<() => void>();

  private readonly read: () => Promise<CatalogData>;
  private readonly write: (choices: CollectionLinkChoice[]) => Promise<boolean>;

  constructor(
    read: () => Promise<CatalogData>,
    write: (choices: CollectionLinkChoice[]) => Promise<boolean>
  ) {
    this.read = read;
    this.write = write;
  }

  getSnapshot = () => this.catalog;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  load = () => this.loading ?? this.reload();

  reload = async () => {
    const version = ++this.version;
    const loading = this.read().then((data) => {
      if (version !== this.version) return;
      this.catalog = new CollectionLinkCatalog(data);
      for (const listener of this.listeners) listener();
    });
    this.loading = loading;
    try {
      await loading;
    } catch (error) {
      if (this.loading === loading) this.loading = undefined;
      throw error;
    }
    if (this.loading !== loading) await this.loading;
  };

  choose = (from: string, field: string, to?: string): Promise<void> => {
    const change = this.writes.then(async () => {
      // Another window may have saved a choice since the last read
      await this.reload();
      const catalog = this.catalog;
      if (!catalog) throw new Error('Collection links are unavailable');
      const normalizedField = normalizeLinkPath(field);
      const choices = catalog
        .choices()
        .filter(
          (choice) =>
            choice.from !== from ||
            normalizeLinkPath(choice.field) !== normalizedField
        );
      if (to) choices.push({ from, field: normalizedField, to });
      if (!(await this.write(choices)))
        throw new Error('Could not save the collection link');
      await this.reload();
    });
    this.writes = change.catch(() => undefined);
    return change;
  };
}

const ServiceContext = createContext<CollectionLinkService | null>(null);
export const CollectionLinkProvider = ServiceContext.Provider;
export const useCollectionLinkService = () => useContext(ServiceContext);
const emptySnapshot = () => undefined;
const emptySubscribe = () => () => undefined;

export function useCollectionLinkCatalog() {
  const service = useCollectionLinkService();
  return useSyncExternalStore(
    service?.subscribe ?? emptySubscribe,
    service?.getSnapshot ?? emptySnapshot
  );
}

export type CollectionLinkFields = {
  value: (element: Element) => string | undefined;
  listValue?: (element: Element) =>
    | {
        address: string;
        population?: {
          expanded: boolean;
          label: string;
          content?: ReactNode;
        };
      }
    | undefined;
};

export const CollectionLinkFieldsContext = createContext<
  CollectionLinkFields | undefined
>(undefined);

export function getLinkElementPath(element: Element) {
  const parent = element.parent;
  if (parent?.isRoot()) {
    const key = String(element.currentKey);
    return { uuid: parent.uuid, path: [key], field: normalizeLinkPath(key) };
  }
  const path: (string | number)[] = [];
  const fields: string[] = [];
  let root: Element | Document = element;
  while ('parent' in root && root.parent) {
    const parent: Element | Document = root.parent;
    if (parent.currentType === 'Array') {
      path.unshift(Number(root.currentKey));
    } else {
      const key = String(root.currentKey);
      path.unshift(key);
      fields.unshift(key);
    }
    root = parent;
  }
  return { uuid: root.uuid, path, field: normalizeLinkPath(fields.join('.')) };
}

export const collectionLinkValueStyles = css({
  textDecoration: 'underline dotted',
  textUnderlineOffset: '3px',
  cursor: 'pointer',
});
