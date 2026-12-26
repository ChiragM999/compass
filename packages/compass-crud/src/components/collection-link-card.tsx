import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Body,
  BSONValue,
  Button,
  css,
  cx,
  fontFamilies,
  Icon,
  IconButton,
  isLinkQueryPath,
  palette,
  spacing,
  TextInput,
  useDarkMode,
} from '@mongodb-js/compass-components';
import type { CollectionLink } from '@mongodb-js/compass-components';
import {
  checkLinkIndex,
  previewFields,
  previewLink,
  type LinkDataService,
} from './collection-link-actions';

const CARD_WIDTH = 380;

const cardStyles = css({
  position: 'fixed',
  zIndex: 10,
  width: `min(${CARD_WIDTH}px, calc(100vw - 16px))`,
  paddingBlock: spacing[100],
});

const surfaceStyles = css({
  borderRadius: spacing[200],
  border: `1px solid ${palette.gray.light2}`,
  background: palette.white,
  boxShadow: '0 8px 24px #001e2b33',
  overflow: 'hidden',
});

const surfaceDarkStyles = css({
  border: `1px solid ${palette.gray.dark2}`,
  background: palette.gray.dark4,
  boxShadow: '0 8px 28px #000a',
});

const sectionStyles = css({
  '& + &': { borderTop: '1px solid #8893974d' },
});

const headerStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  padding: `${spacing[150]}px ${spacing[200]}px ${spacing[150]}px ${spacing[300]}px`,
  minWidth: 0,
  '& > svg': { flex: 'none' },
});

const titleStyles = css({
  fontWeight: 600,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const mutedStyles = css({
  flex: '1 1 0',
  minWidth: 0,
  fontSize: '12px',
  color: palette.gray.base,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const previewStyles = css({
  // Five fields and the _id. The height is fixed, because the buttons below
  // must not move when the preview loads: a click would miss them
  height: 6 * 16 + 5 * spacing[100] + 2 * spacing[200],
  overflowY: 'auto',
  margin: 0,
  padding: `${spacing[200]}px ${spacing[300]}px`,
  background: '#88939714',
  display: 'grid',
  gridTemplateColumns: 'fit-content(40%) 1fr',
  alignContent: 'start',
  gap: `${spacing[100]}px ${spacing[300]}px`,
  fontFamily: fontFamilies.code,
  fontSize: '12px',
  lineHeight: '16px',
  overflowWrap: 'anywhere',
  '& dt': { color: palette.gray.base },
  '& dd': { margin: 0, maxHeight: '48px', overflow: 'hidden' },
});

const messageStyles = css({
  gridColumn: '1 / -1',
  fontSize: '12px',
});

const footerStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  padding: `${spacing[200]}px ${spacing[300]}px`,
});

const shortcutStyles = css({
  marginInlineStart: spacing[150],
  fontFamily: fontFamilies.code,
  fontSize: '11px',
  opacity: 0.8,
});

const listStyles = css({
  maxHeight: '296px',
  overflow: 'auto',
  // The card is outside the element that styles the scrollbars
  scrollbarWidth: 'thin',
  scrollbarColor: `${palette.gray.base} transparent`,
  padding: `0 ${spacing[100]}px ${spacing[100]}px`,
});

const filterStyles = css({ padding: `0 ${spacing[300]}px ${spacing[200]}px` });

const groupLabelStyles = css({
  padding: `${spacing[150]}px ${spacing[200]}px ${spacing[50]}px`,
  fontSize: '11px',
  fontWeight: 600,
  color: palette.gray.base,
});

const rowStyles = css({
  display: 'flex',
  alignItems: 'center',
  height: 28,
  borderRadius: spacing[100],
  '&:hover, &:focus-within': { background: '#88939729' },
  // Only the row in use shows its second action
  '& > button:last-of-type': { opacity: 0 },
  '&:hover > button:last-of-type, &:focus-within > button:last-of-type': {
    opacity: 1,
  },
});

const rowButtonStyles = css({
  flex: '1 1 0',
  minWidth: 0,
  height: '100%',
  display: 'grid',
  // Names and fields line up below each other
  gridTemplateColumns: 'minmax(0, 11fr) minmax(0, 9fr)',
  alignItems: 'center',
  gap: spacing[300],
  padding: `0 ${spacing[200]}px`,
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  fontSize: '13px',
  textAlign: 'start',
  cursor: 'pointer',
  '&:disabled': { cursor: 'not-allowed', opacity: 0.6 },
});

const nameStyles = css({
  fontWeight: 500,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const fieldStyles = css({
  fontFamily: fontFamilies.code,
  fontSize: '12px',
  color: palette.gray.base,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const warningStyles = css({
  display: 'grid',
  justifyItems: 'start',
  gap: spacing[150],
  padding: `${spacing[100]}px ${spacing[200]}px ${spacing[200]}px`,
  fontSize: '12px',
});

export type OpenTarget = (
  to: string,
  field: string,
  value: unknown,
  splitView?: boolean,
  exact?: boolean
) => void;

/** Whether finding a document by its _id is cheap in this collection */
export type HasIdIndex = (collection: string) => boolean;

export type CardData = {
  field: string;
  value: unknown;
  copy: () => string;
  anchor: HTMLElement;
  signature: string;
  /** Where the pointer is, when a menu opened the card */
  at?: { x: number; y: number };
  /** A collection that Ctrl+click did not open, because of its indexes */
  unindexed?: { link: CollectionLink; check: 'missing' | 'unknown' };
};

const openShortcut = /Mac/.test(navigator.platform) ? '⌘ click' : 'Ctrl+click';

export function LinkCard({
  database,
  collection,
  dataService,
  hasIdIndex,
  card,
  panel,
  targets,
  usedBy,
  remembered,
  openTarget,
  choose,
  close,
  pick,
}: {
  database: string;
  collection: string;
  dataService: LinkDataService;
  hasIdIndex?: HasIdIndex;
  card: CardData;
  panel: React.RefObject<HTMLDivElement>;
  targets: readonly CollectionLink[];
  usedBy: readonly CollectionLink[];
  remembered: boolean;
  openTarget: OpenTarget;
  choose: (collection: string, field: string, target?: string) => Promise<void>;
  close: () => void;
  pick: (openOnSelect: boolean) => void;
}) {
  const darkMode = useDarkMode();
  const [position] = useState(() => {
    if (!card.at) return card.anchor.getBoundingClientRect();
    // The pointer has to be on the card, whether it opens up or down
    const { x, y } = card.at;
    return { left: x - 24, top: y + 16, bottom: y - 16 };
  });
  const [error, setError] = useState<string>();
  const usedByCount = new Set(usedBy.map(({ from }) => from)).size;
  const above = position.bottom > window.innerHeight * 0.6;
  const copy = () => {
    void navigator.clipboard
      .writeText(card.copy())
      .catch(() => setError('Could not copy the value.'));
  };

  return createPortal(
    <div
      ref={panel}
      // Not a dialog: those block the shortcuts for tabs
      role="group"
      aria-label="Collection links"
      className={cardStyles}
      style={{
        left: Math.max(
          8,
          Math.min(position.left, window.innerWidth - CARD_WIDTH - 8)
        ),
        ...(above
          ? { bottom: window.innerHeight - position.top }
          : { top: position.bottom }),
      }}
    >
      <Body
        as="div"
        className={cx(surfaceStyles, darkMode && surfaceDarkStyles)}
      >
        {targets.map((target) => (
          <LinkTarget
            key={JSON.stringify([target.to, target.toField])}
            database={database}
            dataService={dataService}
            hasIdIndex={hasIdIndex}
            card={card}
            target={target}
            only={targets.length === 1}
            copy={copy}
            openTarget={openTarget}
            pick={() => pick(true)}
          />
        ))}
        {remembered && (
          <div className={cx(sectionStyles, footerStyles)}>
            <span className={mutedStyles}>Chosen by you</span>
            <Button size="xsmall" onClick={() => pick(false)}>
              Change
            </Button>
            <Button
              size="xsmall"
              onClick={() => {
                void choose(collection, card.field).then(close, () =>
                  setError('Could not save the collection link.')
                );
              }}
            >
              Forget
            </Button>
          </div>
        )}
        {usedBy.length > 0 && (
          <div className={sectionStyles}>
            <div className={headerStyles}>
              <Icon glyph="Relationship" size="small" />
              <span className={titleStyles}>Used by</span>
              <span className={mutedStyles}>
                {usedByCount === 1
                  ? '1 collection'
                  : `${usedByCount} collections`}
              </span>
              <CopyButton copy={copy} />
            </div>
            <UsedByList
              database={database}
              dataService={dataService}
              links={usedBy}
              id={card.value}
              unindexed={card.unindexed}
              openTarget={openTarget}
            />
          </div>
        )}
        {error && (
          <div role="alert" className={cx(sectionStyles, footerStyles)}>
            {error}
          </div>
        )}
      </Body>
    </div>,
    document.body
  );
}

function CopyButton({ copy }: { copy: () => void }) {
  return (
    <IconButton aria-label="Copy value" title="Copy value" onClick={copy}>
      <Icon glyph="Copy" size="small" />
    </IconButton>
  );
}

type Preview =
  | { kind: 'loading' | 'empty' | 'error' }
  | { kind: 'ready'; document: Record<string, unknown> };

function LinkTarget({
  database,
  dataService,
  hasIdIndex,
  card,
  target,
  only,
  copy,
  openTarget,
  pick,
}: {
  database: string;
  dataService: LinkDataService;
  hasIdIndex?: HasIdIndex;
  card: CardData;
  target: CollectionLink;
  only: boolean;
  copy: () => void;
  openTarget: OpenTarget;
  pick: () => void;
}) {
  // A normal collection has an index on _id. Another field, a view or a time
  // series may not have one, and a click must not read a whole collection
  const [wanted, setWanted] = useState(
    () => target.toField === '_id' && (hasIdIndex?.(target.to) ?? true)
  );
  const [preview, setPreview] = useState<Preview>({ kind: 'loading' });
  useEffect(() => {
    if (!wanted) return;
    const { signal, ...controller } = createRequest();
    void previewLink(dataService, database, target, card.value, signal).then(
      ({ document }) => {
        if (signal.aborted) return;
        setPreview(document ? { kind: 'ready', document } : { kind: 'empty' });
      },
      () => {
        if (!signal.aborted) setPreview({ kind: 'error' });
      }
    );
    return controller.abort;
  }, [wanted, dataService, database, target, card]);

  const canOpen =
    preview.kind !== 'ready' || Object.hasOwn(preview.document, '_id');
  const open = (splitView?: boolean) => {
    if (!canOpen) return;
    rememberRecent(target);
    if (preview.kind === 'ready' && Object.hasOwn(preview.document, '_id')) {
      openTarget(
        target.to,
        target.toField,
        preview.document._id,
        splitView,
        true
      );
    } else {
      openTarget(target.to, target.toField, card.value, splitView);
    }
  };
  return (
    <div className={sectionStyles}>
      <div className={headerStyles}>
        <Icon glyph="Folder" size="small" />
        <span className={titleStyles} title={target.to}>
          {target.guess ? 'probably ' : ''}
          {target.to}
        </span>
        <span className={mutedStyles} title={card.field}>
          from {card.field}
        </span>
        <CopyButton copy={copy} />
      </div>
      <dl
        className={previewStyles}
        aria-busy={wanted && preview.kind === 'loading'}
      >
        {!wanted ? (
          <div className={messageStyles}>
            <Button size="xsmall" onClick={() => setWanted(true)}>
              Preview
            </Button>
          </div>
        ) : preview.kind === 'ready' ? (
          previewFields(preview.document).map((element) => (
            <React.Fragment key={element.uuid}>
              <dt>{element.currentKey}</dt>
              <dd>
                <BSONValue
                  type={element.currentType}
                  value={element.currentValue}
                />
              </dd>
            </React.Fragment>
          ))
        ) : (
          <div
            role={preview.kind === 'error' ? 'alert' : 'status'}
            className={messageStyles}
          >
            {preview.kind === 'loading' && 'Loading…'}
            {preview.kind === 'error' && 'Could not load the preview.'}
            {preview.kind === 'empty' && `Not found in ${target.to}`}
          </div>
        )}
      </dl>
      <div className={footerStyles}>
        {preview.kind === 'empty' && target.guess ? (
          <Button size="small" variant="primary" onClick={pick}>
            Pick another collection
          </Button>
        ) : (
          <Button
            size="small"
            variant="primary"
            disabled={!canOpen}
            onClick={() => open()}
          >
            Open
            {only && (
              <span aria-hidden className={shortcutStyles}>
                {openShortcut}
              </span>
            )}
          </Button>
        )}
        <Button
          size="small"
          leftGlyph={<Icon glyph="SplitVertical" />}
          disabled={!canOpen}
          onClick={() => open(true)}
        >
          Open beside
        </Button>
      </div>
    </div>
  );
}

function createRequest() {
  const controller = new AbortController();
  return { signal: controller.signal, abort: () => controller.abort() };
}

const RECENT_KEY = 'compass-crud/recent-used-by';
const linkKey = ({ from, field, to }: CollectionLink) =>
  JSON.stringify([from, field, to]);

function readRecent(): string[] {
  try {
    const recent: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '');
    return Array.isArray(recent)
      ? recent.filter((key: unknown): key is string => typeof key === 'string')
      : [];
  } catch {
    return [];
  }
}

export function rememberRecent(link: CollectionLink) {
  const key = linkKey(link);
  const recent = [key, ...readRecent().filter((other) => other !== key)];
  localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, 100)));
}

/** The links that were opened before, the latest one first */
export function recentLinks(
  links: readonly CollectionLink[],
  recent = readRecent()
): CollectionLink[] {
  const byKey = new Map(links.map((link) => [linkKey(link), link]));
  return recent.flatMap((key) => byKey.get(key) ?? []);
}

export function canSearch({ toField, field }: CollectionLink) {
  return toField === '_id' && isLinkQueryPath(field);
}

const RECENT_SHOWN = 4;

/** The ones opened last, and all of them by name */
export function groupUsedBy(
  links: readonly CollectionLink[],
  recent = readRecent()
): { recent: CollectionLink[]; all: CollectionLink[] } {
  return {
    recent: recentLinks(links, recent).slice(0, RECENT_SHOWN),
    all: [...links].sort(
      (a, b) =>
        a.from.localeCompare(b.from) ||
        Number(a.guess) - Number(b.guess) ||
        a.field.localeCompare(b.field)
    ),
  };
}

type IndexStatus = {
  /** The row that was clicked. A recent link is shown twice */
  row: string;
  link: CollectionLink;
  check: 'loading' | 'missing' | 'unknown';
  splitView: boolean;
};

export function UsedByList({
  database,
  dataService,
  links,
  id,
  unindexed,
  openTarget,
}: {
  database: string;
  dataService: LinkDataService;
  links: readonly CollectionLink[];
  id: unknown;
  unindexed?: CardData['unindexed'];
  openTarget: OpenTarget;
}) {
  const [filter, setFilter] = useState('');
  const [groups] = useState(() => groupUsedBy(links));
  const long = groups.all.length > 8;
  const [status, setStatus] = useState<IndexStatus | undefined>(
    unindexed && {
      row:
        (long && groups.recent.includes(unindexed.link) ? 'recent' : 'all') +
        linkKey(unindexed.link),
      splitView: false,
      ...unindexed,
    }
  );
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);

  function open(link: CollectionLink, splitView: boolean) {
    rememberRecent(link);
    openTarget(link.from, link.field, id, splitView);
  }
  function check(row: string, link: CollectionLink, splitView: boolean) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setStatus({ row, link, check: 'loading', splitView });
    void checkLinkIndex(
      dataService,
      `${database}.${link.from}`,
      link.field,
      id,
      controller.signal
    ).then((result) => {
      if (controller.signal.aborted) return;
      if (result === 'indexed') open(link, splitView);
      else setStatus({ row, link, check: result, splitView });
    });
  }

  const search = filter.trim().toLowerCase();
  const all = groups.all.filter(({ from, field }) =>
    `${from}.${field}`.toLowerCase().includes(search)
  );
  const recent = long && !search ? groups.recent : [];

  const renderRow = (
    group: string,
    link: CollectionLink,
    previous?: CollectionLink
  ) => {
    const row = group + linkKey(link);
    const name = `${link.from}.${link.field}`;
    const searchable = canSearch(link);
    return (
      <React.Fragment key={row}>
        <div className={rowStyles}>
          <button
            type="button"
            className={rowButtonStyles}
            aria-label={name}
            title={`${name}${link.guess ? ' (a guess)' : ''}${searchable ? '' : ' (can’t be searched)'}`}
            disabled={!searchable}
            onClick={() => check(row, link, false)}
          >
            <span className={nameStyles}>
              {previous?.from === link.from ? '' : link.from}
            </span>
            <span className={fieldStyles}>
              {link.field}
              {link.guess ? ' ?' : ''}
            </span>
          </button>
          <IconButton
            aria-label={`Open ${name} beside`}
            title="Open beside"
            disabled={!searchable}
            onClick={() => check(row, link, true)}
          >
            <Icon glyph="SplitVertical" size="small" />
          </IconButton>
        </div>
        {status?.row === row &&
          (status.check === 'loading' ? (
            <div role="status" className={warningStyles}>
              Checking indexes…
            </div>
          ) : (
            <div className={warningStyles}>
              <span role="alert">
                {status.check === 'missing'
                  ? `No index on ${link.field}. This reads the whole collection.`
                  : `Could not check indexes on ${link.field}. This may read the whole collection.`}
              </span>
              <Button
                size="xsmall"
                onClick={() => open(link, status.splitView)}
              >
                Open anyway
              </Button>
            </div>
          ))}
      </React.Fragment>
    );
  };

  return (
    <>
      {long && (
        <div className={filterStyles}>
          <TextInput
            aria-label="Filter collections"
            placeholder="Filter collections"
            sizeVariant="xsmall"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      )}
      <div className={listStyles}>
        {recent.length > 0 && (
          <>
            <div className={groupLabelStyles}>Recent</div>
            {recent.map((link) => renderRow('recent', link))}
            <div className={groupLabelStyles}>All</div>
          </>
        )}
        {all.length === 0 && (
          <div className={warningStyles}>No matching collections.</div>
        )}
        {all.map((link, index) => renderRow('all', link, all[index - 1]))}
      </div>
    </>
  );
}
