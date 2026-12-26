import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { BSONRegExp, EJSON } from 'bson';
import HadronDocument from '@mongodb-js/hadron-document';
import toNS from '@mongodb-js/mongodb-ns';
import type { Element } from '@mongodb-js/hadron-document';
import {
  createContextMenuRef,
  CollectionLinkFieldsContext,
  type CollectionLinkFields,
  type CollectionLinkCatalog,
  type CollectionLink,
  css,
  cx,
  DocumentList,
  fontFamilies,
  getLinkElementPath,
  isLinkQueryPath,
  palette,
  spacing,
  Icon,
  useDarkMode,
} from '@mongodb-js/compass-components';
import {
  checkLinkIndexes,
  createTargetLookup,
  elementLinkValue,
  findVisibleElement,
  readLinkAddress,
  isLinkValue,
  linkAlternatives,
  linkValueKey,
  previewLink,
  type LinkDataService,
} from './collection-link-actions';

export type PopulationSource = {
  address: string;
  value: unknown;
  parent?: HadronDocument;
};

type Ancestor = { namespace: string; document: HadronDocument };
const exactKey = (value: unknown) => EJSON.stringify(value, { relaxed: false });

type Status =
  | { kind: 'loading' | 'empty' | 'cutoff' | 'cycle' }
  | { kind: 'error' | 'missing' | 'unknown' | 'paused'; run: () => void }
  | {
      kind: 'ready';
      document: HadronDocument;
      id?: { value: unknown };
      children: LinkPopulation;
    };

type Entry = {
  target: CollectionLink;
  source: PopulationSource;
  status: Status;
};

export function pageLinkSources(
  docs: Iterable<HadronDocument>,
  field: string
): PopulationSource[] {
  const sources: PopulationSource[] = [];
  const keys = field.split('.');
  function visit(element: Element, depth: number, parent: HadronDocument) {
    if (element.isRemoved() || element.isValueDecrypted()) return;
    if (element.currentType === 'Array' && element.elements) {
      for (const child of element.elements) visit(child, depth, parent);
    } else if (depth < keys.length) {
      const child = element.get(keys[depth]);
      if (child) visit(child, depth + 1, parent);
    } else {
      const value = elementLinkValue(element);
      if (value === undefined) return;
      const { uuid, path } = getLinkElementPath(element);
      sources.push({ address: JSON.stringify([uuid, path]), value, parent });
    }
  }
  for (const doc of docs) {
    if (doc.editing) continue;
    const element = doc.get(keys[0]);
    if (element) visit(element, 1, doc);
  }
  return sources;
}

const MAX_POPULATION_DOCUMENTS = 1000;

function* valuesAt(
  value: unknown,
  path: readonly string[],
  depth = 0
): Generator<unknown> {
  if (Array.isArray(value)) {
    for (const item of value) yield* valuesAt(item, path, depth);
  } else if (depth === path.length) {
    if (isLinkValue(value)) yield value;
  } else if (value && typeof value === 'object') {
    const key = path[depth];
    if (Object.hasOwn(value, key)) {
      yield* valuesAt(Reflect.get(value, key), path, depth + 1);
    }
  }
}

function buildEntries(sources: PopulationSource[], targets: CollectionLink[]) {
  let count = 0;
  const entries: Entry[] = [];
  for (const target of targets) {
    const ids = new Set<string>();
    for (const source of sources) {
      const additions = linkAlternatives(source.value)
        .map(linkValueKey)
        .filter((key) => !ids.has(key));
      if (count + additions.length > MAX_POPULATION_DOCUMENTS) {
        entries.push({ target, source, status: { kind: 'cutoff' } });
        continue;
      }
      count += additions.length;
      for (const key of additions) ids.add(key);
      entries.push({ target, source, status: { kind: 'loading' } });
    }
  }
  return entries;
}

function buildFilter(entries: Entry[]) {
  const fields = new Map<string, Map<string, unknown>>();
  for (const {
    target: { toField },
    source,
  } of entries) {
    const values = fields.get(toField) ?? new Map<string, unknown>();
    for (const value of linkAlternatives(source.value)) {
      values.set(linkValueKey(value), value);
    }
    fields.set(toField, values);
  }
  const clauses: Record<string, unknown>[] = [];
  for (const [field, values] of fields) {
    const inValues: unknown[] = [];
    for (const value of values.values()) {
      if (value instanceof RegExp || value instanceof BSONRegExp) {
        clauses.push({ [field]: { $eq: value } });
      } else {
        inValues.push(value);
      }
    }
    if (inValues.length) clauses.push({ [field]: { $in: inValues } });
  }
  return clauses.length === 1 ? clauses[0] : { $or: clauses };
}

export class LinkPopulation {
  private active = false;
  private readonly requests = new Map<
    AbortController,
    { entries: Entry[]; retry: () => void }
  >();
  private readonly rows = new Map<string, Entry[]>();
  private snapshot: ReadonlyMap<string, readonly Entry[]> = new Map();
  private readonly listeners = new Set<() => void>();

  private readonly namespace: string;
  private readonly dataService: LinkDataService;
  private readonly ancestors: readonly Ancestor[];

  constructor(
    namespace: string,
    dataService: LinkDataService,
    ancestors: readonly Ancestor[] = []
  ) {
    this.namespace = namespace;
    this.dataService = dataService;
    this.ancestors = ancestors;
  }

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish() {
    this.snapshot = new Map(
      Array.from(this.rows, ([address, entries]) => [
        address,
        entries.map((entry) => ({ ...entry })),
      ])
    );
    for (const listener of this.listeners) listener();
  }

  private isOpen = (entry: Entry) =>
    this.rows.get(entry.source.address)?.includes(entry) ?? false;

  private abortClosedRequests() {
    for (const [controller, { entries }] of this.requests) {
      if (
        !entries.some(
          (entry) => this.isOpen(entry) && entry.status.kind === 'loading'
        )
      ) {
        controller.abort();
      }
    }
  }

  close(address: string, target?: CollectionLink) {
    const row = this.rows.get(address);
    if (!row) return;
    const remaining = row.filter((entry) => {
      if (target && entry.target !== target) return true;
      if (entry.status.kind === 'ready') entry.status.children.abort();
      return false;
    });
    if (remaining.length) this.rows.set(address, remaining);
    else this.rows.delete(address);
    this.abortClosedRequests();
    this.publish();
  }

  private chain(source: PopulationSource) {
    return source.parent
      ? [
          ...this.ancestors,
          { namespace: this.namespace, document: source.parent },
        ]
      : this.ancestors;
  }

  private alreadyOpen(entry: Entry, namespace: string) {
    if (entry.target.toField !== '_id') return false;
    const { source } = entry;
    const key = exactKey(source.value);
    return this.chain(source).some((ancestor) => {
      if (ancestor.namespace !== namespace) return false;
      const id = ancestor.document.get('_id');
      return !!id && exactKey(id.generateObject()) === key;
    });
  }

  private ready(
    entry: Entry,
    namespace: string,
    raw: Record<string, unknown>
  ): Status {
    const chain = this.chain(entry.source);
    const hasId = Object.hasOwn(raw, '_id');
    if (
      hasId &&
      chain.some((ancestor) => {
        if (ancestor.namespace !== namespace) return false;
        const id = ancestor.document.get('_id');
        return !!id && exactKey(id.generateObject()) === exactKey(raw._id);
      })
    )
      return { kind: 'cycle' };
    const document = new HadronDocument(raw);
    document.setMaxVisibleElementsCount(25);
    const children = new LinkPopulation(namespace, this.dataService, chain);
    children.activate();
    return {
      kind: 'ready',
      document,
      id: hasId ? { value: raw._id } : undefined,
      children,
    };
  }

  activate() {
    this.active = true;
    for (const row of this.rows.values()) {
      for (const { status } of row) {
        if (status.kind === 'ready') status.children.activate();
      }
    }
  }

  abort(retry = false) {
    this.active = false;
    let changed = false;
    for (const [request, pending] of this.requests) {
      request.abort();
      if (!retry) continue;
      for (const entry of pending.entries) {
        if (!this.isOpen(entry) || entry.status.kind !== 'loading') continue;
        entry.status = { kind: 'paused', run: pending.retry };
        changed = true;
      }
    }
    this.requests.clear();
    for (const row of this.rows.values()) {
      for (const { status } of row) {
        if (status.kind === 'ready') status.children.abort(retry);
      }
    }
    if (changed) this.publish();
  }

  private put(entries: Entry[]) {
    for (const entry of entries) {
      const address = entry.source.address;
      const row = this.rows.get(address) ?? [];
      const index = row.findIndex(
        ({ target }) =>
          target.to === entry.target.to &&
          target.toField === entry.target.toField
      );
      if (index === -1) row.push(entry);
      else {
        const previous = row[index].status;
        if (previous.kind === 'ready') previous.children.abort();
        row[index] = entry;
      }
      this.rows.set(address, row);
    }
  }

  start(
    sources: PopulationSource[],
    targets: readonly CollectionLink[],
    options: {
      hasIdIndex?: (collection: string) => boolean;
      page: boolean;
    }
  ) {
    if (!this.active) return;
    const { database } = toNS(this.namespace);
    const { dataService } = this;
    const groups = new Map<string, CollectionLink[]>();
    for (const target of targets) {
      if (!isLinkQueryPath(target.toField)) continue;
      const key = options.page
        ? target.to
        : JSON.stringify([target.to, target.toField]);
      const group = groups.get(key) ?? [];
      group.push(target);
      groups.set(key, group);
    }
    for (const group of groups.values()) {
      const batch = buildEntries(sources, group);
      if (!batch.length) continue;
      const namespace = `${database}.${group[0].to}`;
      for (const entry of batch) {
        if (
          entry.status.kind === 'loading' &&
          this.alreadyOpen(entry, namespace)
        ) {
          entry.status = { kind: 'cycle' };
        }
      }
      this.put(batch);
      this.abortClosedRequests();
      const entries = batch.filter(({ status }) => status.kind === 'loading');
      this.publish();
      const { hasIdIndex, page } = options;
      let confirmed = false;
      const run = async (checkIndexes: boolean) => {
        if (!this.active) return;
        const current = entries.filter(
          (entry) =>
            this.isOpen(entry) &&
            entry.status.kind !== 'ready' &&
            entry.status.kind !== 'cycle'
        );
        if (!current.length) return;
        const controller = new AbortController();
        this.requests.set(controller, {
          entries: current,
          retry: () => void run(!confirmed),
        });
        const { signal } = controller;
        const setStatus = (resolve: (entry: Entry) => Status) => {
          if (signal.aborted) return;
          for (const entry of current) {
            const row = this.rows.get(entry.source.address);
            if (
              row?.includes(entry) &&
              entry.status.kind !== 'ready' &&
              entry.status.kind !== 'cycle'
            )
              entry.status = resolve(entry);
          }
          this.publish();
        };
        setStatus(() => ({ kind: 'loading' }));
        try {
          if (checkIndexes) {
            const fields = new Map<string, boolean>();
            for (const { source, target } of current) {
              if (target.toField === '_id' && (hasIdIndex?.(target.to) ?? true))
                continue;
              fields.set(
                target.toField,
                !!fields.get(target.toField) ||
                  linkAlternatives(source.value).some(
                    (value) => typeof value === 'string'
                  )
              );
            }
            if (fields.size) {
              const kind = await checkLinkIndexes(
                dataService,
                namespace,
                fields,
                signal
              );
              if (signal.aborted) return;
              if (kind !== 'indexed') {
                setStatus(() => ({
                  kind,
                  run: () => {
                    confirmed = true;
                    void run(false);
                  },
                }));
                return;
              }
            }
          }

          const stillOpen = current.filter(this.isOpen);
          if (!stillOpen.length || signal.aborted) return;
          if (!page) {
            const entry = stillOpen[0];
            const { document } = await previewLink(
              dataService,
              database,
              entry.target,
              entry.source.value,
              signal
            );
            setStatus(() =>
              document
                ? this.ready(entry, namespace, document)
                : { kind: 'empty' }
            );
            return;
          }
          const pending = new Map<string, Set<Entry>>();
          const fields = new Map<string, string[]>();
          for (const entry of stillOpen) {
            const {
              target: { toField },
              source,
            } = entry;
            fields.set(toField, toField.split('.'));
            for (const value of linkAlternatives(source.value)) {
              const key = JSON.stringify([toField, linkValueKey(value)]);
              const matching = pending.get(key) ?? new Set<Entry>();
              matching.add(entry);
              pending.set(key, matching);
            }
          }

          const filter = buildFilter(stillOpen);
          const options = {
            limit: MAX_POPULATION_DOCUMENTS,
            maxTimeMS: 5000,
            promoteValues: false,
          };
          const cursorOptions = {
            ...options,
            batchSize: 32,
            prefetch: false,
            signal,
          };
          const singles = dataService.findCursor?.bind(dataService);
          const batches = dataService.findCursorBatches
            ? dataService.findCursorBatches(namespace, filter, cursorOptions)
            : singles
              ? (async function* () {
                  for await (const raw of singles(
                    namespace,
                    filter,
                    cursorOptions
                  ))
                    yield [raw];
                })()
              : [
                  await dataService.find(namespace, filter, options, {
                    abortSignal: signal,
                  }),
                ];
          const fallback = new Map<Entry, Record<string, unknown>>();
          const exactKeys = new Map(
            stillOpen.map((entry) => [entry, exactKey(entry.source.value)])
          );
          const unresolved = new Set(stillOpen);
          let scanned = 0;
          for await (const documents of batches) {
            if (signal.aborted) return;
            let matched = false;
            for (const raw of documents) {
              scanned++;
              for (const [field, path] of fields) {
                for (const value of valuesAt(raw, path)) {
                  const key = JSON.stringify([field, linkValueKey(value)]);
                  const entries = pending.get(key);
                  if (!entries) continue;
                  for (const entry of entries) {
                    if (!unresolved.has(entry) || !this.isOpen(entry)) continue;
                    if (exactKey(value) !== exactKeys.get(entry)) {
                      if (!fallback.has(entry)) fallback.set(entry, raw);
                      continue;
                    }
                    entry.status = this.ready(entry, namespace, raw);
                    unresolved.delete(entry);
                    matched = true;
                  }
                }
              }
              if (scanned >= MAX_POPULATION_DOCUMENTS || !unresolved.size)
                break;
            }
            if (
              matched &&
              unresolved.size &&
              scanned < MAX_POPULATION_DOCUMENTS
            )
              this.publish();
            if (
              scanned >= MAX_POPULATION_DOCUMENTS ||
              ![...unresolved].some(this.isOpen)
            )
              break;
          }
          setStatus((entry) => {
            if (scanned >= MAX_POPULATION_DOCUMENTS) return { kind: 'cutoff' };
            const raw = fallback.get(entry);
            return raw ? this.ready(entry, namespace, raw) : { kind: 'empty' };
          });
        } catch {
          setStatus(() => ({ kind: 'error', run: () => void run(!confirmed) }));
        } finally {
          this.requests.delete(controller);
        }
      };
      void run(true);
    }
  }
}

const cardStyles = css({
  boxSizing: 'border-box',
  width: 'max-content',
  minWidth: 'min(430px, 100%)',
  maxWidth: '100%',
  marginBlock: '5px 8px',
  padding: '6px 12px 8px 26px',
  borderRadius: 9,
  overflow: 'clip',
  '--linked-panel-base': palette.white,
  '--linked-panel-tint': palette.gray.light2,
  '--linked-panel-depth': '32%',
  backgroundColor:
    'color-mix(in srgb, var(--linked-panel-base), var(--linked-panel-tint) var(--linked-panel-depth))',
  '&[data-link-depth="2"]': { '--linked-panel-depth': '46%' },
  '&[data-link-depth="3"]': { '--linked-panel-depth': '60%' },
  '&[data-link-depth="4"]': { '--linked-panel-depth': '74%' },
  '&[data-link-depth="5"]': { '--linked-panel-depth': '88%' },
  '& [data-document-element="true"]:hover': {
    backgroundColor: 'rgba(255, 255, 255, 0.55)',
  },
});
const darkCardStyles = css({
  '--linked-panel-base': palette.black,
  '--linked-panel-tint': palette.gray.dark2,
  '& [data-document-element="true"]:hover': {
    backgroundColor: 'rgba(255, 255, 255, 0.07)',
  },
});
const headerStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minHeight: 18,
  marginInline: '-14px -6px',
  fontFamily: fontFamilies.default,
  fontSize: 12,
  lineHeight: '18px',
  color: palette.gray.dark1,
  '& strong': {
    whiteSpace: 'nowrap',
    fontWeight: 400,
    flex: '0 1 auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
});
const darkHeaderStyles = css({ color: palette.gray.light1 });
const messageStyles = css({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
const actionsStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  marginInlineStart: 'auto',
});
const actionStyles = css({
  color: 'inherit',
  border: 0,
  background: 'none',
  display: 'inline-flex',
  alignItems: 'center',
  padding: '0 4px',
  font: 'inherit',
  cursor: 'pointer',
  borderRadius: 4,
  whiteSpace: 'nowrap',
  '&:hover': {
    backgroundColor: 'color-mix(in srgb, currentColor 12%, transparent)',
  },
  '&:focus-visible': { outline: `2px solid ${palette.blue.base}` },
});
const documentStyles = css({
  paddingTop: 3,
  minWidth: 0,
});
const fieldStyles = css({
  marginInlineStart: -(spacing[400] + spacing[50]),
  '& > div:has(> [data-testid="show-more-fields-button"], > [data-testid="hide-fields-button"])':
    {
      display: 'none',
    },
});
const leafStyles = css({
  '& [data-document-element]:has(> [data-populate-link])': {
    paddingInlineEnd: 44,
  },
});

type CardContext = {
  database: string;
  catalog?: CollectionLinkCatalog;
  validTarget: (collection: string) => boolean;
  hasIdIndex?: (collection: string) => boolean;
  open: (target: CollectionLink, value: unknown, exact?: boolean) => void;
  pick: (
    collection: string,
    element: Element,
    onSelect: (collection: string) => void
  ) => void;
};

const MAX_DEPTH = 5;

function LinkedDocument({
  document,
  target,
  targetId,
  population,
  depth,
  context,
}: {
  document: HadronDocument;
  target: CollectionLink;
  targetId?: { value: unknown };
  population: LinkPopulation;
  depth: number;
  context: CardContext;
}) {
  const collection = target.to;
  const ref = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(document.maxVisibleElementsCount);
  const rows = useSyncExternalStore(
    population.subscribe,
    population.getSnapshot
  );
  const leaf = depth >= MAX_DEPTH;
  const { catalog, database, validTarget } = context;
  const targets = useMemo(
    () =>
      createTargetLookup(catalog?.fields(database, collection), validTarget),
    [catalog, collection, database, validTarget]
  );

  const linkFields = useMemo<CollectionLinkFields>(
    () => ({
      value: () => undefined,
      listValue: (element) => {
        const value = elementLinkValue(element);
        if (value === undefined) return;
        const { uuid, path, field } = getLinkElementPath(element);
        const links = targets(field);
        if (!links.length) return;
        const address = JSON.stringify([uuid, path]);
        const row = rows.get(address);
        const entries = row
          ? links.flatMap(({ to, toField }) => {
              const entry = row.find(
                ({ target }) => to === target.to && toField === target.toField
              );
              return entry ? [entry] : [];
            })
          : [];
        const name = String(element.currentKey);
        return {
          address,
          population: {
            expanded: entries.length > 0,
            label: `${leaf ? 'Open' : 'Populate'} ${name}`,
            content: entries.length ? (
              <PopulatedLink
                entries={entries}
                field={name}
                depth={depth + 1}
                context={context}
                close={(target) => population.close(address, target)}
                pick={() =>
                  context.pick(collection, element, (to) => {
                    population.close(address);
                    population.start(
                      [{ address, value, parent: document }],
                      [
                        {
                          from: collection,
                          field,
                          to,
                          toField: '_id',
                          guess: false,
                        },
                      ],
                      { hasIdIndex: context.hasIdIndex, page: false }
                    );
                  })
                }
              />
            ) : undefined,
          },
        };
      },
    }),
    [collection, context, depth, document, leaf, population, rows, targets]
  );

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const belongs = (
      target: EventTarget | null
    ): target is globalThis.Element =>
      target instanceof globalThis.Element &&
      target.closest('[data-linked-document]') === node;
    const menu = createContextMenuRef((event) => {
      if (!belongs(event.target)) return [];
      const fieldId = event.target.closest<HTMLElement>(
        '[data-document-element]'
      )?.dataset.id;
      const element = fieldId
        ? findVisibleElement(document, fieldId)
        : undefined;
      if (!element) return [];
      const value = elementLinkValue(element);
      const { field } = getLinkElementPath(element);
      const links = value === undefined ? [] : targets(field);
      if (!links.length && !targetId) return [];
      return [
        {
          telemetryLabel: 'Collection links',
          items: links.length
            ? links.map((linked) => ({
                label: `Open in ${linked.to}`,
                onAction: () => context.open(linked, value),
              }))
            : [
                {
                  label: `Open in ${collection}`,
                  onAction: () => {
                    if (targetId) context.open(target, targetId.value, true);
                  },
                },
              ],
        },
      ];
    });
    const onClick = (event: MouseEvent) => {
      if (!belongs(event.target)) return;
      const button = event.target.closest<HTMLButtonElement>(
        '[data-populate-link]'
      );
      const signature = button?.dataset.populateLink;
      const address = signature && readLinkAddress(signature);
      if (!button || !signature || !address || address[0] !== document.uuid)
        return;
      const element = document.getChild(address[1]);
      if (!element) return;
      const value = elementLinkValue(element);
      if (value === undefined) return;
      const { field } = getLinkElementPath(element);
      const links = targets(field);
      if (!links.length) return;
      event.stopPropagation();
      if (leaf) {
        context.open(links[0], value);
      } else if (button.getAttribute('aria-expanded') === 'true') {
        population.close(signature);
      } else {
        population.start(
          [{ address: signature, value, parent: document }],
          links,
          {
            hasIdIndex: context.hasIdIndex,
            page: false,
          }
        );
      }
    };
    menu(node);
    node.addEventListener('click', onClick);
    return () => {
      menu(null);
      node.removeEventListener('click', onClick);
    };
  }, [
    collection,
    context,
    document,
    leaf,
    population,
    target,
    targetId,
    targets,
  ]);

  return (
    <div
      ref={ref}
      className={cx(documentStyles, leaf && leafStyles)}
      data-linked-document
      data-link-leaf={leaf || undefined}
    >
      <CollectionLinkFieldsContext.Provider value={linkFields}>
        <DocumentList.DocumentFieldsContext.Provider value={null}>
          <DocumentList.Document value={document} className={fieldStyles} />
        </DocumentList.DocumentFieldsContext.Provider>
      </CollectionLinkFieldsContext.Provider>
      <DocumentList.VisibleFieldsToggle
        currentSize={limit}
        totalSize={document.elements.size}
        showHideButton={false}
        step={20}
        onSizeChange={(next) => {
          document.setMaxVisibleElementsCount(next);
          setLimit(next);
        }}
      />
    </div>
  );
}

function statusMessage(status: Status, collection: string) {
  switch (status.kind) {
    case 'loading':
      return 'Loading…';
    case 'cycle':
      return 'already open above';
    case 'empty':
      return `No document in ${collection}`;
    case 'cutoff':
      return 'Population reached its limit. Open this value on its own to search again.';
    case 'paused':
      return 'Read paused';
    case 'error':
      return 'Could not load the document';
    case 'missing':
      return `No usable index in ${collection}. This reads the whole collection.`;
    case 'unknown':
      return `Could not check indexes in ${collection}. This may read the whole collection.`;
    case 'ready':
      return undefined;
  }
}

export function PopulatedLink({
  entries,
  field,
  depth,
  close,
  context,
  pick,
}: {
  entries: Entry[];
  field: string;
  depth: number;
  close: (target: CollectionLink) => void;
  context: CardContext;
  pick: () => void;
}) {
  const darkMode = useDarkMode();
  return entries.map(({ target, status }) => {
    const message = statusMessage(status, target.to);
    return (
      <section
        key={JSON.stringify([target.to, target.toField])}
        className={cx(cardStyles, darkMode && darkCardStyles)}
        aria-label={`${target.to}, linked from ${field}`}
        data-populated-link-card
        data-link-depth={depth}
      >
        <div className={cx(headerStyles, darkMode && darkHeaderStyles)}>
          <strong title={target.to}>{target.to}</strong>
          {message && (
            <span
              className={messageStyles}
              role={status.kind === 'error' ? 'alert' : 'status'}
              title={message}
            >
              {status.kind === 'cycle' && <span aria-hidden>· </span>}
              {message}
            </span>
          )}
          <div className={actionsStyles}>
            {status.kind === 'ready' && status.id && (
              <button
                type="button"
                className={actionStyles}
                onClick={() => {
                  if (status.id) context.open(target, status.id.value, true);
                }}
              >
                Open
              </button>
            )}
            {status.kind === 'empty' && (
              <button type="button" className={actionStyles} onClick={pick}>
                Pick another collection
              </button>
            )}
            {(status.kind === 'error' || status.kind === 'paused') && (
              <button
                type="button"
                className={actionStyles}
                onClick={status.run}
              >
                Retry
              </button>
            )}
            {(status.kind === 'missing' || status.kind === 'unknown') && (
              <button
                type="button"
                className={actionStyles}
                onClick={status.run}
              >
                Populate anyway
              </button>
            )}
            <button
              type="button"
              className={actionStyles}
              aria-label="Close populated document"
              onClick={(event) => {
                event.currentTarget
                  .closest('[data-population-content]')
                  ?.previousElementSibling?.querySelector<HTMLButtonElement>(
                    '[data-populate-link]'
                  )
                  ?.focus();
                close(target);
              }}
            >
              <Icon glyph="X" size="small" />
            </button>
          </div>
        </div>
        {status.kind === 'ready' && (
          <LinkedDocument
            document={status.document}
            target={target}
            targetId={status.id}
            population={status.children}
            depth={depth}
            context={context}
          />
        )}
      </section>
    );
  });
}
