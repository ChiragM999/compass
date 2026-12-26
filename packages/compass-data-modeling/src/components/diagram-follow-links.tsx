import React, {
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  cx,
  rafraf,
  TextInput,
  useDarkMode,
  useSyncStateOnPropChange,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import {
  type CollectionLinks,
  type DiagramField,
  type DiagramLinkIndex,
  type LinkedCollection,
  diagramField,
  pageLinks,
} from '../utils/diagram-navigation';
import type {
  CurrentDiagramPngView,
  FollowLinksPngView,
} from '../services/export-current-diagram-view';
import { traverseSchema } from '../utils/schema-traversal';
import { isIdField, serializeFieldPath } from '../utils/utils';
import {
  DiagramCollectionList,
  chooseFirstCollection,
} from './diagram-collection-list';
import { DiagramLinkLines } from './diagram-link-lines';
import { diagramScrollbarStyles } from './diagram-scrollbar-styles';
import {
  bodyStyles,
  buttonStyles,
  canvasStyles,
  cardFieldStyles,
  cardStyles,
  cardTitleStyles,
  centerButtonStyles,
  centerFieldsStyles,
  centerStatsStyles,
  centerStyles,
  collectionsToggleStyles,
  columnHeadingStyles,
  darkStyles,
  drawingStyles,
  fieldTypeStyles,
  linkFieldStyles,
  moreStyles,
  pageStyles,
  previousCardStyles,
  quietStyles,
  searchStyles,
  sidebarStyles,
  sideBoxStyles,
  sideFieldStyles,
  stackBoxesStyles,
  stackStyles,
  titleStyles,
  trailStyles,
  viewStyles,
} from './large-diagram-styles';

const FIELD_LIMIT = 12;
const MAX_BOXES = 5;
const ID_FIELD = serializeFieldPath(['_id']);

type Side = 'outgoing' | 'incoming';
type FieldRow = DiagramField & { type: string; linked: boolean };
type Highlight = { current: string; key: string; field?: string };
type LinkCard = {
  ns: string;
  key: string;
  anchor: string;
  label?: string;
  labels: string[];
  extra: number;
};

function centerFields(item: CollectionLinks) {
  const ids: FieldRow[] = [];
  const linked: FieldRow[] = [];
  const other: FieldRow[] = [];
  const seen = new Set<string>();
  traverseSchema({
    jsonSchema: item.collection.fieldData,
    visitor: ({ fieldPath, fieldTypes }) => {
      const field = diagramField(fieldPath);
      if (seen.has(field.id)) return;
      seen.add(field.id);
      const isLinked = item.fields.has(field.id);
      const bucket = isIdField(fieldPath) ? ids : isLinked ? linked : other;
      const type = [...new Set(fieldTypes)]
        .map((name) =>
          name === 'objectId'
            ? 'ObjectId'
            : name.charAt(0).toUpperCase() + name.slice(1)
        )
        .join(', ');
      bucket.push({ ...field, linked: isLinked, type });
    },
  });
  return { ids, linked, other, count: seen.size };
}

function linkCards(
  side: Side,
  links: LinkedCollection[],
  order: Map<string, number>
): LinkCard[] {
  const fieldOrder = (id?: string) => order.get(id ?? '') ?? Infinity;
  const cards = links.map((link) => {
    const fields =
      side === 'outgoing'
        ? [...link.fields].sort(
            (a, b) => fieldOrder(a.source?.id) - fieldOrder(b.source?.id)
          )
        : link.fields;
    const first = fields.find((field) => field.source) ?? fields[0];
    const anchor = side === 'outgoing' ? first.source?.id : first.target?.id;
    const labels = fields.flatMap(({ source }) =>
      source ? [source.label] : []
    );
    return {
      ns: link.ns,
      key: `${side}:${link.ns}`,
      anchor: anchor ?? (side === 'incoming' ? ID_FIELD : ''),
      label: first.source?.label,
      labels,
      extra: Math.max(0, labels.length - 1),
    };
  });
  return side === 'outgoing'
    ? cards.sort((a, b) => fieldOrder(a.anchor) - fieldOrder(b.anchor))
    : cards;
}

function LinkSide({
  index,
  side,
  previous,
  cards,
  page,
  pageSize,
  onFollow,
  onPage,
  onHover,
  onFocus,
}: {
  index: DiagramLinkIndex;
  side: Side;
  previous?: string;
  cards: LinkCard[];
  page: number;
  pageSize: number;
  onFollow: (ns: string, origin: HTMLElement) => void;
  onPage: (page: number) => void;
  onHover: (card?: LinkCard) => void;
  onFocus: (card?: LinkCard) => void;
}) {
  const visible = pageLinks(cards, previous, page, pageSize);
  const label = side === 'outgoing' ? 'Links to' : 'Linked from';
  const visiblePage = visible.start / pageSize;
  return (
    <section
      className={stackStyles}
      aria-label={label}
      data-testid={`diagram-follow-${side}`}
    >
      <h3 className={columnHeadingStyles}>
        {label} {cards.length}
      </h3>
      <div className={stackBoxesStyles}>
        {visible.links.map((card) => {
          const name = index.collections.get(card.ns)?.name ?? card.ns;
          return (
            <button
              key={card.ns}
              type="button"
              className={cx(
                buttonStyles,
                cardStyles,
                sideBoxStyles,
                card.ns === previous && previousCardStyles
              )}
              title={[name, ...card.labels].join('\n')}
              data-testid={`diagram-${side}-box`}
              data-link-side={side}
              data-link-key={card.key}
              data-link-anchor={card.anchor}
              data-namespace={card.ns}
              data-previous={card.ns === previous || undefined}
              onMouseEnter={() => onHover(card)}
              onMouseLeave={() => onHover()}
              onFocus={() => onFocus(card)}
              onBlur={() => onFocus()}
              onClick={(event) => onFollow(card.ns, event.currentTarget)}
            >
              <span className={cx(titleStyles, cardTitleStyles)} title={name}>
                {name}
              </span>
              <span
                className={cx(titleStyles, sideFieldStyles, linkFieldStyles)}
                data-side-field
              >
                <span className={titleStyles} title={card.label}>
                  {card.label}
                </span>
                {card.extra > 0 && <span>+{card.extra}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {visible.pages > 1 && (
        <div className={pageStyles}>
          {visiblePage > 0 && (
            <button
              type="button"
              className={cx(buttonStyles, quietStyles)}
              data-testid={`diagram-${side}-previous`}
              aria-label={`Previous ${side} links`}
              onClick={() => onPage(visiblePage - 1)}
            >
              ‹
            </button>
          )}
          <span>
            {visible.start + 1}-{visible.start + visible.links.length} of{' '}
            {cards.length}
          </span>
          <button
            type="button"
            className={cx(buttonStyles, quietStyles)}
            data-testid={`diagram-${side}-next`}
            aria-label={`Next ${side} links`}
            onClick={() => onPage((visiblePage + 1) % visible.pages)}
          >
            ›
          </button>
        </div>
      )}
    </section>
  );
}

export function DiagramFollowLinks({
  index,
  trail,
  pngViewRef,
  focusOnMountRef,
  onFollow,
  onStep,
  onOpenDetails,
}: {
  index: DiagramLinkIndex;
  trail: string[];
  pngViewRef: React.Ref<() => CurrentDiagramPngView | undefined>;
  focusOnMountRef: React.MutableRefObject<boolean>;
  onFollow: (ns: string) => void;
  onStep: (step: number) => void;
  onOpenDetails: (ns: string) => void;
}) {
  const dark = useDarkMode();
  const [query, setQuery] = useState('');
  const [fieldsExpanded, setFieldsExpanded] = useState(false);
  const [collectionsOpen, setCollectionsOpen] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [paging, setPaging] = useState<{
    ns: string;
    outgoing: number;
    incoming: number;
  }>();
  const [hover, setHover] = useState<Highlight>();
  const [focus, setFocus] = useState<Highlight>();
  const root = useRef<HTMLElement>(null);
  const directoryId = useId();
  const directory = useRef<HTMLElement>(null);
  const drawing = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const middle = useRef<HTMLDivElement>(null);
  const fieldsRegion = useRef<HTMLDivElement>(null);
  const middleButton = useRef<HTMLButtonElement>(null);
  const collectionSearch = useRef<HTMLInputElement>(null);
  const collectionToggle = useRef<HTMLButtonElement>(null);
  const origin = useRef<DOMRect>();
  const shouldFocus = useRef(false);
  const current = trail[trail.length - 1];
  useSyncStateOnPropChange(() => setFieldsExpanded(false), [current]);
  const previous = trail[trail.length - 2];
  const item = index.collections.get(current);
  const outgoingPage = paging?.ns === current ? paging.outgoing : 0;
  const incomingPage = paging?.ns === current ? paging.incoming : 0;
  const fields = useMemo(() => item && centerFields(item), [item]);
  const rowOrder = useMemo(
    () =>
      new Map(
        [
          ...(fields?.ids ?? []),
          ...(fields?.linked ?? []),
          ...(fields?.other ?? []),
        ].map((field, i) => [field.id, i])
      ),
    [fields]
  );
  const outgoing = useMemo(
    () => linkCards('outgoing', item?.outgoing ?? [], rowOrder),
    [item, rowOrder]
  );
  const incoming = useMemo(
    () =>
      linkCards(
        'incoming',
        [...(item?.incoming ?? [])].sort((a, b) => b.count - a.count),
        rowOrder
      ),
    [item, rowOrder]
  );
  const geometry = useMemo(
    () => ({ outgoing, incoming, fields, previous }),
    [outgoing, incoming, fields, previous]
  );
  const layout =
    !viewport.width || viewport.width >= 560
      ? 'columns'
      : viewport.width < 420
        ? 'stacked'
        : 'compact';
  const pageSize = viewport.height
    ? Math.min(MAX_BOXES, Math.max(1, Math.floor((viewport.height - 70) / 54)))
    : MAX_BOXES;
  const rowLimit = viewport.height
    ? Math.min(
        FIELD_LIMIT,
        Math.max(1, Math.floor((viewport.height - 110) / 22))
      )
    : FIELD_LIMIT;
  const scrollFields =
    fieldsExpanded ||
    (fields?.linked.length ?? 0) +
      (fields?.ids.filter(({ linked }) => linked).length ?? 0) >
      FIELD_LIMIT;
  const shown = fields
    ? fieldsExpanded
      ? [...fields.ids, ...fields.linked, ...fields.other]
      : scrollFields
        ? [...fields.ids, ...fields.linked]
        : [...fields.ids, ...fields.linked, ...fields.other].slice(0, rowLimit)
    : [];
  const fieldsHeight =
    fieldsExpanded && viewport.height
      ? Math.max(22, viewport.height - 110)
      : 22 * rowLimit + 6;
  const more = (fields?.count ?? 0) - shown.length;
  const active =
    hover?.current === current
      ? hover
      : focus?.current === current
        ? focus
        : undefined;

  useImperativeHandle(pngViewRef, () => () => {
    if (!item || !fields) return undefined;

    function snapshotSide(
      links: LinkCard[],
      page: number
    ): FollowLinksPngView['outgoing'] {
      const { start, links: visible } = pageLinks(
        links,
        previous,
        page,
        pageSize
      );
      return {
        start,
        total: links.length,
        cards: visible.map((link) => ({
          name: index.collections.get(link.ns)?.name ?? link.ns,
          field: link.label,
          extra: link.extra,
          anchor: link.anchor,
          previous: link.ns === previous,
        })),
      };
    }

    return {
      kind: 'Follow links',
      name: item.name,
      fields: shown,
      fieldCount: fields.count,
      linkCount: item.count,
      selfLinks: item.selfLinks,
      outgoing: snapshotSide(outgoing, outgoingPage),
      incoming: snapshotSide(incoming, incomingPage),
    };
  });

  function highlight(card?: LinkCard): Highlight | undefined {
    return card && { current, key: card.key, field: card.anchor };
  }

  const follow = useCallback(
    (ns: string, element: HTMLElement) => {
      setCollectionsOpen(false);
      setHover(undefined);
      setFocus(undefined);
      if (ns === current) {
        middleButton.current?.focus({ preventScroll: true });
        return;
      }
      origin.current = element.getBoundingClientRect();
      shouldFocus.current = true;
      setPaging(undefined);
      onFollow(ns);
    },
    [current, onFollow]
  );

  const stepBack = useCallback(
    (step: number) => {
      if (step < 0) return;
      setHover(undefined);
      setFocus(undefined);
      if (trail[step] === current) {
        middleButton.current?.focus({ preventScroll: true });
        if (step === trail.length - 1) return;
      } else {
        shouldFocus.current = true;
      }
      setPaging(undefined);
      onStep(step);
    },
    [current, onStep, trail]
  );

  useLayoutEffect(() => {
    const area = drawing.current;
    if (!area) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setViewport({ width, height });
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const center = middle.current;
    if (!center || !(shouldFocus.current || focusOnMountRef.current)) return;
    focusOnMountRef.current = false;
    shouldFocus.current = false;
    const previousFocus = document.activeElement;
    middleButton.current?.focus({ preventScroll: true });
    const cancelFocus = rafraf(() => {
      if (
        document.activeElement === previousFocus ||
        document.activeElement === document.body
      ) {
        middleButton.current?.focus({ preventScroll: true });
      }
    });
    const start = origin.current;
    origin.current = undefined;
    const end = center.getBoundingClientRect();
    const reduceMotion = window.matchMedia?.(
      '(prefers-reduced-motion: reduce)'
    ).matches;
    const animation =
      !reduceMotion &&
      center.animate?.(
        [
          {
            transform: `translate(${start ? start.left - end.left : 0}px, ${start ? start.top - end.top : 0}px)`,
            opacity: 0.65,
          },
          { transform: 'none', opacity: 1 },
        ],
        { duration: 320, easing: 'cubic-bezier(.3,.7,.3,1)' }
      );
    return () => {
      cancelFocus();
      if (animation) animation.cancel();
    };
  }, [current, focusOnMountRef]);

  useLayoutEffect(() => {
    const section = root.current;
    if (!section) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return;
      const target = event.target;
      if (
        !(target instanceof HTMLElement) ||
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="textbox"]'
        )
      )
        return;
      if (event.key === 'Backspace') {
        event.preventDefault();
        stepBack(trail.length - 2);
        return;
      }
      const area = canvas.current;
      if (!area?.contains(target) || fieldsRegion.current?.contains(target))
        return;
      const side = target.dataset.linkSide;
      const chooseSide =
        event.key === 'ArrowLeft'
          ? 'outgoing'
          : event.key === 'ArrowRight'
            ? 'incoming'
            : side || 'outgoing';
      const boxes = Array.from(
        area.querySelectorAll<HTMLButtonElement>(
          `[data-link-side="${chooseSide}"]`
        )
      );
      const position = boxes.findIndex((box) => box === target);
      const next =
        event.key === 'ArrowDown'
          ? Math.min(position + 1, boxes.length - 1)
          : event.key === 'ArrowUp'
            ? Math.max(position - 1, 0)
            : 0;
      if (
        ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)
      ) {
        event.preventDefault();
        boxes[next]?.focus();
      }
    }
    section.addEventListener('keydown', onKeyDown);
    return () => section.removeEventListener('keydown', onKeyDown);
  }, [stepBack, trail.length]);

  if (!item || !fields) return null;

  const start = Math.max(0, trail.length - 5);
  const announcement = `${item.name}, links to ${item.outgoing.length}, linked from ${item.incoming.length}`;
  const common = {
    index,
    previous,
    pageSize,
    onFollow: follow,
    onHover: (card?: LinkCard) => setHover(highlight(card)),
    onFocus: (card?: LinkCard) => setFocus(highlight(card)),
  };

  return (
    <section
      data-testid="diagram-view-follow-links"
      aria-label="Follow links"
      className={cx(viewStyles, dark && darkStyles, diagramScrollbarStyles)}
      ref={root}
    >
      <nav className={trailStyles} aria-label="Collection trail">
        <button
          type="button"
          className={cx(buttonStyles, quietStyles)}
          data-testid="diagram-follow-back"
          disabled={trail.length < 2}
          onClick={() => stepBack(trail.length - 2)}
        >
          ‹ Back
        </button>
        <button
          ref={collectionToggle}
          type="button"
          className={cx(buttonStyles, quietStyles, collectionsToggleStyles)}
          data-testid="diagram-collections-toggle"
          aria-controls={directoryId}
          aria-expanded={collectionsOpen}
          onClick={() => {
            setCollectionsOpen(!collectionsOpen);
            if (!collectionsOpen)
              requestAnimationFrame(() => collectionSearch.current?.focus());
          }}
        >
          Collections
        </button>
        {start > 0 && <span aria-hidden="true">…</span>}
        {trail.slice(start).map((ns, offset) => {
          const step = start + offset;
          const name = index.collections.get(ns)?.name ?? ns;
          return (
            <React.Fragment key={step}>
              {offset > 0 && <span aria-hidden="true">›</span>}
              <button
                type="button"
                data-testid="diagram-trail-step"
                data-namespace={ns}
                aria-current={step === trail.length - 1 ? 'step' : undefined}
                title={name}
                className={cx(buttonStyles, titleStyles)}
                onClick={() => stepBack(step)}
              >
                {name}
              </button>
            </React.Fragment>
          );
        })}
      </nav>
      <VisuallyHidden role="status">{announcement}</VisuallyHidden>
      <div className={bodyStyles}>
        <aside
          className={sidebarStyles}
          ref={directory}
          id={directoryId}
          aria-label="Collection directory"
          data-open={collectionsOpen}
        >
          <button
            type="button"
            className={cx(buttonStyles, quietStyles, collectionsToggleStyles)}
            data-testid="diagram-collections-close"
            onClick={() => {
              setCollectionsOpen(false);
              collectionToggle.current?.focus();
            }}
          >
            Close collections
          </button>
          <TextInput
            ref={collectionSearch}
            aria-label="Find a collection"
            placeholder="Find a collection"
            className={searchStyles}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) =>
              chooseFirstCollection(event, directory.current)
            }
          />
          <DiagramCollectionList
            index={index}
            current={current}
            query={query}
            onChoose={follow}
          />
        </aside>
        <div
          className={drawingStyles}
          ref={drawing}
          data-testid="diagram-link-drawing"
        >
          <div
            className={canvasStyles}
            ref={canvas}
            data-testid="diagram-link-canvas"
            data-layout={layout}
            aria-label="Collection links"
            role="group"
          >
            {layout !== 'stacked' && (
              <DiagramLinkLines
                canvasRef={canvas}
                centerRef={middle}
                current={current}
                geometry={geometry}
                layout={`${layout}:${outgoingPage}:${incomingPage}:${pageSize}:${rowLimit}:${fieldsExpanded}`}
                highlighted={active?.key}
              />
            )}
            <LinkSide
              {...common}
              key={`outgoing:${current}`}
              side="outgoing"
              cards={outgoing}
              page={outgoingPage}
              onPage={(page) => {
                setHover(undefined);
                setFocus(undefined);
                setPaging({
                  ns: current,
                  outgoing: page,
                  incoming: incomingPage,
                });
              }}
            />
            <div className={cx(cardStyles, centerStyles)} ref={middle}>
              <button
                ref={middleButton}
                type="button"
                className={cx(
                  buttonStyles,
                  titleStyles,
                  cardTitleStyles,
                  centerButtonStyles
                )}
                data-testid="diagram-center-box"
                data-namespace={current}
                aria-label={announcement}
                title={item.name}
                onClick={() => onOpenDetails(current)}
              >
                {item.name}
                <span className={centerStatsStyles}>
                  {fields.count} fields, {item.count} links
                </span>
              </button>
              <div
                key={current}
                ref={fieldsRegion}
                className={centerFieldsStyles}
                aria-label="Fields"
                role="group"
                style={scrollFields ? { maxHeight: fieldsHeight } : undefined}
                data-scrollable={scrollFields || undefined}
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Allow keyboard scrolling of the fields.
                tabIndex={scrollFields ? 0 : undefined}
              >
                {shown.map((field) => (
                  <div
                    key={field.id}
                    className={cx(
                      cardFieldStyles,
                      field.linked && linkFieldStyles
                    )}
                    data-testid="diagram-center-field"
                    data-center-field={field.id}
                    data-link-field={field.linked || undefined}
                    data-active={active?.field === field.id || undefined}
                    data-dimmed={
                      (!!active && field.linked && active.field !== field.id) ||
                      undefined
                    }
                    title={field.label}
                  >
                    <span className={titleStyles}>{field.label}</span>
                    <span
                      className={cx(titleStyles, fieldTypeStyles)}
                      title={field.type}
                    >
                      {field.type}
                    </span>
                  </div>
                ))}
                {item.selfLinks > 0 && (
                  <div className={cx(cardFieldStyles, linkFieldStyles)}>
                    Links to itself
                  </div>
                )}
              </div>
              {(fieldsExpanded || more > 0) && (
                <button
                  type="button"
                  className={cx(buttonStyles, moreStyles)}
                  data-testid="diagram-more-fields"
                  aria-expanded={fieldsExpanded}
                  onClick={() => {
                    if (fieldsExpanded && fieldsRegion.current) {
                      fieldsRegion.current.scrollTop = 0;
                    }
                    setFieldsExpanded(!fieldsExpanded);
                  }}
                >
                  {fieldsExpanded ? 'Fewer fields' : `${more} more fields`}
                </button>
              )}
            </div>
            <LinkSide
              {...common}
              key={`incoming:${current}`}
              side="incoming"
              cards={incoming}
              page={incomingPage}
              onPage={(page) => {
                setHover(undefined);
                setFocus(undefined);
                setPaging({
                  ns: current,
                  outgoing: outgoingPage,
                  incoming: page,
                });
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
