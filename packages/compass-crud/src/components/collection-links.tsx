import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { debounce, isEqual } from 'lodash';
import { ObjectId } from 'bson';
import HadronDocument from '@mongodb-js/hadron-document';
import type { Element as HadronElement } from '@mongodb-js/hadron-document';
import {
  Body,
  Button,
  CollectionLinkFieldsContext,
  createContextMenuRef,
  css,
  getLinkElementPath,
  isLinkQueryPath,
  Modal,
  ModalBody,
  ModalHeader,
  spacing,
  TextInput,
  useCollectionLinkCatalog,
  useCollectionLinkService,
} from '@mongodb-js/compass-components';
import type {
  CollectionLink,
  CollectionLinkCatalog,
  CollectionLinkFields,
  ContextMenuItem,
} from '@mongodb-js/compass-components';
import { useConnectionInfo } from '@mongodb-js/compass-connections/provider';
import {
  useIsVisibleWorkspaceTab,
  useOpenWorkspace,
} from '@mongodb-js/compass-workspaces/provider';
import toNS from '@mongodb-js/mongodb-ns';
import type { BSONObject, CrudStore } from '../stores/crud-store';
import {
  checkLinkIndex,
  createTargetLookup,
  CollectionLinkMenuContext,
  elementLinkValue,
  exactLinkFilter,
  findVisibleElement,
  readLinkAddress,
  linkFilter,
  type LinkDataService,
  type OpenCollectionWorkspace,
} from './collection-link-actions';
import {
  canSearch,
  type HasIdIndex,
  LinkCard,
  recentLinks,
  rememberRecent,
  UsedByList,
  type CardData,
} from './collection-link-card';
import {
  LinkPopulation,
  pageLinkSources,
  PopulatedLink,
  type PopulationSource,
} from './collection-link-population';

const SELECTOR = '[data-collection-link]';
const NO_LINKS: readonly CollectionLink[] = [];

const dialogStyles = css({
  display: 'grid',
  gap: spacing[200],
  paddingBottom: spacing[600],
});

const pickerStyles = css({
  display: 'grid',
  gap: spacing[100],
  maxHeight: '40vh',
  overflow: 'auto',
});

type LinkValue = {
  field: string;
  value: unknown;
  copy: () => string;
};

type DialogData =
  | {
      kind: 'pick';
      link: LinkValue;
      openOnSelect: boolean;
      populateAddress?: string;
      nested?: { collection: string; apply: (target: string) => void };
    }
  | { kind: 'usedBy'; id: unknown };

type ControllerProps = {
  root: React.RefObject<HTMLDivElement>;
  namespace: string;
  docs: readonly (HadronDocument | BSONObject)[];
  resultId: string;
  visible?: boolean;
  catalog?: CollectionLinkCatalog;
  collections?: readonly string[];
  dataService: LinkDataService;
  hasIdIndex?: HasIdIndex;
  open: OpenCollectionWorkspace;
  connectionId: string;
  choose: (collection: string, field: string, target?: string) => Promise<void>;
  children?: React.ReactNode;
};

function toLinkValue(element: HadronElement): LinkValue | undefined {
  const value = elementLinkValue(element);
  if (value === undefined) return;
  const { field } = getLinkElementPath(element);
  if (!field) return;
  return { value, field, copy: () => element.toShellSyntax() };
}

function isModifier(event: MouseEvent) {
  return /Mac/.test(navigator.platform) ? event.metaKey : event.ctrlKey;
}

function hasSelection() {
  return window.getSelection()?.isCollapsed === false;
}

export function CollectionLinkController({
  root,
  namespace,
  docs,
  resultId,
  visible = true,
  catalog,
  collections,
  dataService,
  hasIdIndex,
  open,
  connectionId,
  choose,
  children,
}: ControllerProps) {
  const { database, collection } = useMemo(() => toNS(namespace), [namespace]);
  const available = useMemo(
    () => (collections ? new Set(collections) : undefined),
    [collections]
  );
  const fields = catalog?.fields(database, collection);
  const validTarget = useCallback(
    (name: string) => !available || available.has(name),
    [available]
  );
  const targets = useMemo(
    () => createTargetLookup(fields, validTarget),
    [fields, validTarget]
  );
  const incoming = useMemo(
    () =>
      catalog
        ?.incoming(database, collection, ({ to }) => validTarget(to))
        .filter(({ from }) => validTarget(from)) ?? [],
    [catalog, database, collection, validTarget]
  );
  const hasIncoming = incoming.length > 0;
  const isUsedId = useCallback(
    (field: string) => hasIncoming && field === '_id',
    [hasIncoming]
  );
  const docsById = useMemo(
    () =>
      new Map(
        docs.flatMap((doc): [string, HadronDocument][] =>
          doc instanceof HadronDocument ? [[doc.uuid, doc]] : []
        )
      ),
    [docs]
  );
  const population = useMemo(() => {
    return new LinkPopulation(namespace, dataService);
    // New results can reuse the same connection and namespace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [namespace, dataService, resultId]);
  const populationRows = useSyncExternalStore(
    population.subscribe,
    population.getSnapshot
  );
  useLayoutEffect(() => {
    population.activate();
    return () => population.abort();
  }, [population]);

  useLayoutEffect(() => {
    if (visible) population.activate();
    else population.abort(true);
  }, [population, visible]);

  const populate = useCallback(
    (
      sources: PopulationSource[],
      links: readonly CollectionLink[],
      page: boolean
    ) => {
      population.start(sources, links, {
        hasIdIndex,
        page,
      });
    },
    [population, hasIdIndex]
  );

  const [card, setCard] = useState<CardData>();
  const [dialog, setDialog] = useState<DialogData>();
  const panel = useRef<HTMLDivElement>(null);
  const shown = useRef<string>();
  // The card that this click has just closed. The same click must not open it
  const dismissed = useRef<string>();
  const indexCheck = useRef<AbortController>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      indexCheck.current?.abort();
    };
  }, []);
  const closeCard = useCallback(() => {
    indexCheck.current?.abort();
    shown.current = undefined;
    setCard(undefined);
  }, []);
  useEffect(() => {
    if (!visible) {
      indexCheck.current?.abort();
      queueMicrotask(closeCard);
    }
  }, [closeCard, visible]);

  const showCard = useCallback((next: CardData) => {
    indexCheck.current?.abort();
    shown.current = next.signature;
    setCard(next);
  }, []);

  const openTarget = useCallback(
    (
      to: string,
      field: string,
      value: unknown,
      splitView = false,
      exact = false
    ) => {
      if (!validTarget(to) || !isLinkQueryPath(field)) return;
      closeCard();
      setDialog(undefined);
      open(connectionId, `${database}.${to}`, {
        initialQuery: {
          filter: exact ? exactLinkFilter(value) : linkFilter(field, value),
        },
        applyInitialQuery: true,
        newTab: true,
        splitView,
      });
    },
    [closeCard, connectionId, database, open, validTarget]
  );

  const pick = useCallback(
    (link: LinkValue, openOnSelect: boolean, populateAddress?: string) => {
      closeCard();
      setDialog({ kind: 'pick', link, openOnSelect, populateAddress });
    },
    [closeCard]
  );

  const cardContext = useMemo(
    () => ({
      catalog,
      database,
      validTarget,
      hasIdIndex,
      open: (target: CollectionLink, value: unknown, exact = false) => {
        rememberRecent(target);
        openTarget(target.to, target.toField, value, false, exact);
      },
      pick: (
        collection: string,
        element: HadronElement,
        apply: (target: string) => void
      ) => {
        const link = toLinkValue(element);
        if (!link) return;
        closeCard();
        setDialog({
          kind: 'pick',
          link,
          openOnSelect: false,
          nested: { collection, apply },
        });
      },
    }),
    [catalog, database, validTarget, hasIdIndex, openTarget, closeCard]
  );

  const fieldAttributes = useMemo<CollectionLinkFields | undefined>(() => {
    if (!catalog) return;
    const resolve = (element: HadronElement) => {
      const value = elementLinkValue(element);
      if (value === undefined) return;
      const { uuid, path, field } = getLinkElementPath(element);
      const links = targets(field);
      if (links.length || isUsedId(field)) {
        return { address: JSON.stringify([uuid, path]), links, value };
      }
    };
    return {
      value: (element) => resolve(element)?.address,
      listValue: (element) => {
        const resolved = resolve(element);
        if (!resolved) return;
        const { address, links, value } = resolved;
        if (!links.length) return { address };
        const row = populationRows.get(address);
        const entries = links.flatMap((link) => {
          const entry = row?.find(
            ({ target, source }) =>
              target.to === link.to &&
              target.toField === link.toField &&
              isEqual(source.value, value)
          );
          return entry ? [entry] : [];
        });
        const expanded = entries.length > 0;
        return {
          address,
          population: {
            expanded,
            label: `Populate ${String(element.currentKey)}`,
            content: expanded ? (
              <PopulatedLink
                entries={entries}
                field={String(element.currentKey)}
                depth={1}
                context={cardContext}
                close={(target) => population.close(address, target)}
                pick={() => {
                  const link = toLinkValue(element);
                  if (link) pick(link, false, address);
                }}
              />
            ) : undefined,
          },
        };
      },
    };
  }, [
    catalog,
    cardContext,
    targets,
    isUsedId,
    population,
    populationRows,
    pick,
  ]);

  const fieldItems = useCallback(
    (element: HadronElement): ContextMenuItem[] => {
      const link = toLinkValue(element);
      if (!link) return [];
      const links = targets(link.field);
      if (links.length > 0) {
        const items = new Map<string, ContextMenuItem>();
        for (const { to, toField } of links) {
          if (items.has(to)) continue;
          items.set(to, {
            label: `Open in ${to}`,
            onAction: () => openTarget(to, toField, link.value),
          });
        }
        return [...items.values()];
      }
      return link.value instanceof ObjectId
        ? [
            {
              label: 'Open in…',
              onAction: () => pick(link, true),
            },
          ]
        : [];
    },
    [targets, openTarget, pick]
  );

  const documentItems = useCallback(
    (doc: HadronDocument): ContextMenuItem[] => {
      const id = doc.get('_id');
      return catalog && id
        ? [
            {
              label: 'Used by…',
              onAction: (event) => {
                closeCard();
                const signature = JSON.stringify([doc.uuid, ['_id']]);
                const anchor = [
                  ...(root.current?.querySelectorAll<HTMLElement>(SELECTOR) ??
                    []),
                ].find((el) => el.dataset.collectionLink === signature);
                const link = toLinkValue(id);
                // The same card as on the _id, but where the menu was clicked
                if (anchor && link && isUsedId(link.field)) {
                  // Enter in the menu is a click without a position
                  const at =
                    'clientX' in event && (event.clientX || event.clientY)
                      ? { x: event.clientX, y: event.clientY }
                      : undefined;
                  showCard({ ...link, anchor, signature, at });
                } else setDialog({ kind: 'usedBy', id: id.generateObject() });
              },
            },
          ]
        : [];
    },
    [catalog, closeCard, isUsedId, root, showCard]
  );

  const menu = useMemo(
    () => ({ fieldItems, documentItems }),
    [fieldItems, documentItems]
  );

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const ref = createContextMenuRef((event) => {
      if (!(event.target instanceof HTMLElement)) return [];
      const item = event.target.closest('[data-testid="document-list-item"]');
      const docId = item?.querySelector<HTMLElement>(
        '[data-testid="hadron-document"]'
      )?.dataset.id;
      const doc = docId ? docsById.get(docId) : undefined;
      if (!doc || doc.editing) return [];
      const clickedDocument = event.target.closest<HTMLElement>(
        '[data-testid="hadron-document"]'
      );
      if (clickedDocument && clickedDocument.dataset.id !== docId) {
        return [];
      }
      const fieldId = event.target.closest<HTMLElement>(
        '[data-document-element]'
      )?.dataset.id;
      const element = fieldId ? findVisibleElement(doc, fieldId) : undefined;
      const field = element && getLinkElementPath(element).field;
      const links = field ? targets(field) : NO_LINKS;
      const link = element && !links.length ? toLinkValue(element) : undefined;
      const items = [
        ...(element ? fieldItems(element) : []),
        ...(field && links.length > 0
          ? [
              {
                label: `Populate ${field} on this page`,
                onAction: () => {
                  closeCard();
                  populate(
                    pageLinkSources(docsById.values(), field),
                    links,
                    true
                  );
                },
              },
            ]
          : []),
        ...(element && link?.value instanceof ObjectId
          ? [
              {
                label: 'Populate in…',
                onAction: () => {
                  const { uuid, path } = getLinkElementPath(element);
                  pick(link, false, JSON.stringify([uuid, path]));
                },
              },
            ]
          : []),
        ...documentItems(doc),
      ];
      return items.length
        ? [{ telemetryLabel: 'Collection links', items }]
        : [];
    });
    ref(node);
    return () => ref(null);
  }, [
    root,
    docsById,
    fieldItems,
    documentItems,
    targets,
    closeCard,
    populate,
    pick,
  ]);

  useEffect(() => {
    const node = root.current;
    if (!node || !catalog) return;

    const anchorOf = (event: MouseEvent) =>
      event.target instanceof Element &&
      !event.target.closest('[data-linked-document]')
        ? event.target.closest<HTMLElement>(SELECTOR)
        : null;

    function resolve(anchor: HTMLElement): CardData | undefined {
      const signature = anchor.dataset.collectionLink;
      if (!signature || !anchor.isConnected) return;
      const address = readLinkAddress(signature);
      if (!address) return;
      const [uuid, path] = address;
      const doc = docsById.get(uuid);
      if (!doc || doc.editing) return;
      const element = doc.getChild(path);
      const link = element && toLinkValue(element);
      if (!link || !(targets(link.field).length || isUsedId(link.field)))
        return;
      return { ...link, anchor, signature };
    }
    let pressed: string | undefined;
    function mouseDown(event: MouseEvent) {
      const anchor = event.button === 0 ? anchorOf(event) : null;
      pressed = anchor?.dataset.collectionLink;
      if (anchor && isModifier(event)) {
        // The browser no longer clears a selection, and with one the click
        // would count as selecting text
        event.preventDefault();
        window.getSelection()?.removeAllRanges();
      }
    }
    /** The collection used last, or the only one there is */
    function openLatest(link: CardData) {
      const outgoing = targets(link.field);
      const usedBy = isUsedId(link.field) ? incoming.filter(canSearch) : [];
      const links = [...outgoing, ...usedBy];
      const [latest] = recentLinks(links);
      const target =
        latest ??
        (links.length === 1 || outgoing.length === 1 ? links[0] : undefined);
      if (!target) return showCard(link);
      if (outgoing.includes(target)) {
        rememberRecent(target);
        return openTarget(target.to, target.toField, link.value);
      }
      closeCard();
      const controller = new AbortController();
      indexCheck.current = controller;
      void checkLinkIndex(
        dataService,
        `${database}.${target.from}`,
        target.field,
        link.value,
        controller.signal
      ).then((check) => {
        if (controller.signal.aborted) return;
        if (check !== 'indexed') {
          return showCard({ ...link, unindexed: { link: target, check } });
        }
        rememberRecent(target);
        openTarget(target.from, target.field, link.value);
      });
    }
    // Not on click: a table cell is drawn again when it gets the focus, and
    // then the browser sends no click
    function mouseUp(event: MouseEvent) {
      const anchor = anchorOf(event);
      if (
        !anchor ||
        event.button !== 0 ||
        // The second press of a double click, which edits the value
        event.detail > 1 ||
        anchor.dataset.collectionLink !== pressed ||
        dismissed.current === pressed ||
        isModifier(event) ||
        event.shiftKey ||
        event.altKey ||
        hasSelection()
      )
        return;
      const link = resolve(anchor);
      if (link) showCard(link);
    }
    function clickWithModifier(event: MouseEvent) {
      if (
        event.target instanceof Element &&
        event.target.closest('[data-linked-document]')
      )
        return;
      const button =
        event.target instanceof Element
          ? event.target.closest<HTMLButtonElement>('[data-populate-link]')
          : null;
      if (button) {
        event.stopPropagation();
        if (event.type !== 'click') return;
        const signature = button.dataset.populateLink;
        const address = signature && readLinkAddress(signature);
        if (!signature || !address) return;
        const [uuid, path] = address;
        const doc = docsById.get(uuid);
        if (!doc || doc.editing) return;
        const element = doc.getChild(path);
        const link = element && toLinkValue(element);
        if (!link) return;
        closeCard();
        const shown = button.getAttribute('aria-expanded') === 'true';
        population.close(signature);
        if (!shown) {
          populate(
            [{ address: signature, value: link.value, parent: doc }],
            targets(link.field),
            false
          );
        }
        return;
      }
      const anchor = anchorOf(event);
      if (!anchor || !isModifier(event) || event.button !== 0 || hasSelection())
        return;
      const link = resolve(anchor);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click' && event.detail <= 1) openLatest(link);
    }
    node.addEventListener('mousedown', mouseDown, true);
    node.addEventListener('mouseup', mouseUp, true);
    node.addEventListener('click', clickWithModifier, true);
    node.addEventListener('dblclick', clickWithModifier, true);
    return () => {
      node.removeEventListener('mousedown', mouseDown, true);
      node.removeEventListener('mouseup', mouseUp, true);
      node.removeEventListener('click', clickWithModifier, true);
      node.removeEventListener('dblclick', clickWithModifier, true);
    };
  }, [
    root,
    docsById,
    catalog,
    population,
    populate,
    targets,
    incoming,
    isUsedId,
    openTarget,
    closeCard,
    showCard,
    dataService,
    database,
  ]);

  useEffect(() => {
    function closeOutside(event: Event) {
      if (
        !(event.target instanceof Node) ||
        !panel.current?.contains(event.target)
      )
        closeCard();
    }
    function pressOutside(event: MouseEvent) {
      dismissed.current = shown.current;
      closeOutside(event);
    }
    function closeOnKey(event: KeyboardEvent) {
      const isShortcut =
        (event.ctrlKey || event.metaKey) &&
        !/^(Control|Meta|Shift|Alt|[acvxyz]|Arrow.+|Backspace|Delete|Home|End)$/i.test(
          event.key
        );
      if (event.key === 'Escape' || isShortcut) {
        closeCard();
      } else if (
        event.key !== 'Control' &&
        event.key !== 'Meta' &&
        event.key !== 'Tab'
      ) {
        closeOutside(event);
      }
    }
    function closeOnSelection() {
      if (hasSelection()) closeCard();
    }
    if (!catalog) return;
    window.addEventListener('mousedown', pressOutside, true);
    window.addEventListener('scroll', closeOutside, true);
    window.addEventListener('keydown', closeOnKey, true);
    document.addEventListener('selectionchange', closeOnSelection);
    return () => {
      window.removeEventListener('mousedown', pressOutside, true);
      window.removeEventListener('scroll', closeOutside, true);
      window.removeEventListener('keydown', closeOnKey, true);
      document.removeEventListener('selectionchange', closeOnSelection);
    };
  }, [closeCard, catalog]);

  useLayoutEffect(() => {
    if (
      card &&
      (!card.anchor.isConnected ||
        card.anchor.dataset.collectionLink !== card.signature)
    )
      closeCard();
  });

  const cardTargets = card ? targets(card.field) : [];
  return (
    <CollectionLinkFieldsContext.Provider value={fieldAttributes}>
      <CollectionLinkMenuContext.Provider value={menu}>
        {children}
        {visible &&
          card &&
          (cardTargets.length > 0 || isUsedId(card.field)) && (
            <LinkCard
              key={card.signature}
              database={database}
              collection={collection}
              dataService={dataService}
              hasIdIndex={hasIdIndex}
              card={card}
              panel={panel}
              targets={cardTargets}
              usedBy={card.field === '_id' ? incoming : NO_LINKS}
              remembered={!!catalog?.choice(collection, card.field)}
              openTarget={openTarget}
              choose={choose}
              close={closeCard}
              pick={(openOnSelect) => pick(card, openOnSelect)}
            />
          )}
        {dialog?.kind === 'pick' && (
          <CollectionPicker
            currentChoice={
              catalog?.choice(
                dialog.nested?.collection ?? collection,
                dialog.link.field
              )?.to
            }
            collections={collections}
            database={database}
            dataService={dataService}
            onPick={async (target) => {
              await choose(
                dialog.nested?.collection ?? collection,
                dialog.link.field,
                target
              );
              if (!mounted.current) return;
              if (target) dialog.nested?.apply(target);
              const address = dialog.populateAddress
                ? readLinkAddress(dialog.populateAddress)
                : undefined;
              if (
                target &&
                dialog.populateAddress &&
                address &&
                docsById.has(address[0])
              ) {
                population.close(dialog.populateAddress);
                populate(
                  [
                    {
                      address: dialog.populateAddress,
                      value: dialog.link.value,
                      parent: docsById.get(address[0]),
                    },
                  ],
                  [
                    {
                      from: collection,
                      field: dialog.link.field,
                      to: target,
                      toField: '_id',
                      guess: false,
                    },
                  ],
                  false
                );
              }
              if (dialog.openOnSelect && target) {
                openTarget(target, '_id', dialog.link.value);
              } else {
                setDialog(undefined);
              }
            }}
            close={() => setDialog(undefined)}
          />
        )}
        {dialog?.kind === 'usedBy' && (
          <UsedByDialog
            database={database}
            dataService={dataService}
            links={incoming}
            id={dialog.id}
            openTarget={openTarget}
            close={() => setDialog(undefined)}
          />
        )}
      </CollectionLinkMenuContext.Provider>
    </CollectionLinkFieldsContext.Provider>
  );
}

function CollectionPicker({
  currentChoice,
  collections,
  database,
  dataService,
  onPick,
  close,
}: {
  currentChoice?: string;
  collections?: readonly string[];
  database: string;
  dataService: LinkDataService;
  onPick: (target?: string) => Promise<void>;
  close: () => void;
}) {
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [loaded, setLoaded] = useState<string[]>();
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    if (collections) return;
    let cancelled = false;
    void dataService.listCollections(database, {}, { nameOnly: true }).then(
      (result) => {
        if (!cancelled) setLoaded(result.map(({ name }) => name).sort());
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [collections, database, dataService]);

  function change(target?: string) {
    setSaving(true);
    setError(false);
    void onPick(target).catch(() => {
      setError(true);
      setSaving(false);
    });
  }

  const matches = (collections ?? loaded)?.filter((name) =>
    name.toLowerCase().includes(filter.toLowerCase())
  );
  return (
    <Modal
      open
      setOpen={(open) => {
        if (!open && !saving) close();
      }}
    >
      <ModalHeader title="Open in another collection" />
      <ModalBody className={dialogStyles}>
        <TextInput
          label="Filter collections"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <div className={pickerStyles}>
          {matches?.map((name) => (
            <Button
              key={name}
              size="small"
              disabled={saving}
              onClick={() => change(name)}
            >
              {name === currentChoice ? `${name} (current)` : name}
            </Button>
          ))}
          {matches?.length === 0 && <Body>No matching collections.</Body>}
          {!matches &&
            (loadFailed ? (
              <Body role="alert">Could not load collections.</Body>
            ) : (
              <Body role="status">Loading collections…</Body>
            ))}
        </div>
        {currentChoice && (
          <Button size="small" disabled={saving} onClick={() => change()}>
            Forget
          </Button>
        )}
        {error && <Body role="alert">Could not save the collection link.</Body>}
      </ModalBody>
    </Modal>
  );
}

function UsedByDialog({
  close,
  ...props
}: React.ComponentProps<typeof UsedByList> & { close: () => void }) {
  return (
    <Modal
      open
      setOpen={(open) => {
        if (!open) close();
      }}
    >
      <ModalHeader title="Used by" />
      <ModalBody className={dialogStyles}>
        {props.links.length === 0 ? (
          <Body>No known links to this collection.</Body>
        ) : (
          <UsedByList {...props} />
        )}
      </ModalBody>
    </Modal>
  );
}

const COLLECTION_EVENTS = [
  'change:databasesStatus',
  'change:databases.collectionsStatus',
  'add:collections',
  'remove:collections',
  'change:collections._id',
];

type DesktopProps = Pick<
  ControllerProps,
  'root' | 'namespace' | 'docs' | 'resultId' | 'children'
> & { store: Pick<CrudStore, 'instance' | 'dataService'> };

export function DocumentCollectionLinks(props: DesktopProps) {
  const service = useCollectionLinkService();
  if (!service) return <>{props.children}</>;
  return (
    <DesktopCollectionLinks
      {...props}
      load={service.load}
      choose={service.choose}
    />
  );
}

function DesktopCollectionLinks({
  load,
  choose,
  store: { instance, dataService },
  ...props
}: DesktopProps & {
  load: () => Promise<void>;
  choose: ControllerProps['choose'];
}) {
  const catalog = useCollectionLinkCatalog();
  const connection = useConnectionInfo();
  const { openCollectionWorkspace } = useOpenWorkspace();
  const visible = useIsVisibleWorkspaceTab();
  const { database } = useMemo(() => toNS(props.namespace), [props.namespace]);
  const hasDocs = props.docs.length > 0;

  useEffect(() => {
    if (!hasDocs) return;
    // Yield the document list's first paint before reading disk.
    let timer: ReturnType<typeof setTimeout>;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        void load().catch(() => undefined);
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [hasDocs, load]);

  // The instance is changed in place, so its names are copied to state
  const [collections, setCollections] = useState<readonly string[]>();
  useEffect(() => {
    const refresh = () => {
      const db = instance.databases.get(database);
      const names =
        db?.collectionsStatus === 'ready' ||
        db?.collectionsStatus === 'refreshing'
          ? db.collections.map(({ name }) => name).sort()
          : undefined;
      setCollections((current) => (isEqual(current, names) ? current : names));
    };
    // Loading a database adds its collections one by one
    const refreshLater = debounce(refresh, 50);
    refresh();
    for (const event of COLLECTION_EVENTS) instance.on(event, refreshLater);
    return () => {
      refreshLater.cancel();
      for (const event of COLLECTION_EVENTS)
        instance.removeListener(event, refreshLater);
    };
  }, [instance, database]);
  const hasIdIndex = useCallback(
    (name: string) => {
      const type = instance.databases
        .get(database)
        ?.collections.get(`${database}.${name}`)?.type;
      return type !== 'view' && type !== 'timeseries';
    },
    [instance, database]
  );

  return (
    <CollectionLinkController
      {...props}
      catalog={catalog}
      visible={visible}
      dataService={dataService}
      hasIdIndex={hasIdIndex}
      collections={collections}
      open={openCollectionWorkspace}
      connectionId={connection.id}
      choose={choose}
    />
  );
}
