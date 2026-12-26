import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  css,
  cx,
  palette,
  hasOpenWorkspaceDialog,
  Icon,
  IconButton,
  spacing,
  useDarkMode,
  useCurrentValueRef,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import type { Document } from '@mongodb-js/hadron-document';
import { searchDocuments, type Hit } from '../utils/search-documents';
import { inspectSearchField } from '../utils/search-field';
import { useLoadedSearchHighlights } from './use-loaded-search-highlights';
import {
  floatingCardDark,
  floatingCardLight,
  floatingCardStyles,
} from './floating-card-styles';

const rowStyles = css({
  zIndex: 3,
  insetBlockStart: spacing[300],
  // Leaves the scrollbar of the pane free.
  insetInlineEnd: 20,
  width: 330,
  maxWidth: 'calc(100% - 40px)',
  display: 'flex',
  gap: spacing[50],
  alignItems: 'center',
  padding: `5px 6px 5px ${spacing[300]}px`,
  '&:has(input:focus-visible)': { borderColor: palette.blue.light1 },
});
// The table scrolls inside its own margins, with its own scrollbar.
const tableRowStyles = css({
  // Below the breadcrumb and the column names.
  insetBlockStart: 64,
  insetInlineEnd: spacing[400] + 20,
  maxWidth: `calc(100% - ${spacing[400] * 2 + 40}px)`,
});
const inputStyles = css({
  flex: 1,
  width: 0,
  minWidth: 0,
  border: 0,
  outline: 0,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  '&::placeholder': { color: 'var(--floating-card-muted)', opacity: 1 },
});
const countStyles = css({
  color: 'var(--floating-card-muted)',
  padding: `0 ${spacing[100]}px`,
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
});

type View = 'List' | 'Table' | 'JSON';

export type LoadedSearchTarget = {
  uuid: string;
  docIndex: number;
  path: readonly (string | number)[];
  sequence: number;
};

type Scope = {
  docs: readonly Document[];
  resultId: number | string;
  view: View;
};

export function useLoadedSearch({
  docs,
  resultId,
  view,
  active,
}: Scope & {
  active: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [jump, setJump] = useState<{
    doc: Document;
    resultId: number | string;
    view: View;
    target: LoadedSearchTarget;
  }>();
  const previousFocus = useRef<HTMLElement>();
  const inputRef = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);

  const reveal = useCallback(
    (hit: Hit | undefined) => {
      setJump(
        hit && {
          doc: hit.doc,
          resultId,
          view,
          target: {
            uuid: hit.doc.uuid,
            docIndex: hit.docIndex,
            path: hit.path,
            sequence: ++sequence.current,
          },
        }
      );
    },
    [resultId, view]
  );

  const close = useCallback(() => {
    setOpen(false);
    setJump(undefined);
    previousFocus.current?.focus({ preventScroll: true });
    previousFocus.current = undefined;
  }, []);

  const currentJump =
    jump &&
    docs[jump.target.docIndex] === jump.doc &&
    jump.resultId === resultId &&
    jump.view === view
      ? jump.target
      : undefined;
  if (jump && !currentJump) {
    setJump(undefined);
  }

  const openSearch = useCallback(() => {
    if (!active || hasOpenWorkspaceDialog()) return;
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    } else {
      previousFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : undefined;
      setOpen(true);
    }
  }, [active]);

  useEffect(() => {
    if (!active) return;
    function find(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        (event.code !== 'KeyF' && event.key?.toLowerCase() !== 'f') ||
        event.ctrlKey === event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      handleFind(event, event.target);
    }
    function handleFind(event: Event, target: EventTarget | null) {
      if (
        event.defaultPrevented ||
        hasOpenWorkspaceDialog() ||
        (target instanceof Element &&
          target.closest('[data-testid="shell-section"]'))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      openSearch();
    }
    function onAppFind(event: Event) {
      handleFind(event, document.activeElement);
    }
    window.addEventListener('keydown', find, true);
    window.addEventListener('app:find', onAppFind);
    return () => {
      window.removeEventListener('keydown', find, true);
      window.removeEventListener('app:find', onAppFind);
    };
  }, [active, openSearch]);

  return {
    open,
    openSearch,
    close,
    inputRef,
    reveal,
    target: active && open ? currentJump : undefined,
  };
}

type FieldLocation = Pick<LoadedSearchTarget, 'uuid' | 'path'>;

function sameField(a: Hit, b: FieldLocation) {
  return (
    a.doc.uuid === b.uuid &&
    a.path.length === b.path.length &&
    a.path.every((key, index) => key === b.path[index])
  );
}

function stillMatches(hit: Hit, text: string) {
  const query = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  const { exists, value } = inspectSearchField(hit.doc, hit.path);
  if (!exists) return false;
  const key = hit.path[hit.path.length - 1];
  // The async scanner rechecks values too large to test during this key event.
  return (
    (typeof key === 'string' && key.length <= 16 * 1024 && query.test(key)) ||
    (value !== undefined && value.length <= 16 * 1024 && query.test(value))
  );
}

type Results = Awaited<ReturnType<typeof searchDocuments>>;

export function LoadedSearch({
  docs,
  resultId,
  view,
  loadingMore,
  inputRef,
  close,
  reveal,
  chosenFields,
  contentRef,
  target,
}: Scope & {
  loadingMore: number;
  chosenFields?: readonly string[];
  contentRef?: React.RefObject<HTMLDivElement>;
  target?: LoadedSearchTarget;
} & Pick<ReturnType<typeof useLoadedSearch>, 'inputRef' | 'close' | 'reveal'>) {
  const rowRef = useRef<HTMLDivElement>(null);
  const searchLabelId = useId();
  const activeScan = useRef<AbortController>();
  const revealRef = useCurrentValueRef(reveal);
  const [text, setText] = useState('');
  const darkMode = useDarkMode();
  const [result, setResult] = useState<{
    docs: Scope['docs'];
    resultId: number | string;
    text: string;
    results?: Results;
  }>();
  const [position, setPosition] = useState<{
    resultId: number | string;
    field: FieldLocation;
  }>();
  const [revision, setRevision] = useState(0);
  const retry = useRef<{
    candidates: FieldLocation[];
    direction: number;
  }>();
  const ready =
    result?.docs === docs &&
    result.resultId === resultId &&
    result.text === text;
  const hits = ready ? result.results?.hits : undefined;
  const index =
    hits?.findIndex(
      (hit) => position?.resultId === resultId && sameField(hit, position.field)
    ) ?? -1;
  const preview = hits?.[Math.max(index, 0)];
  useLoadedSearchHighlights(
    contentRef,
    rowRef,
    view,
    hits,
    preview,
    text,
    target?.sequence
  );

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, [inputRef]);

  if (position && position.resultId !== resultId) {
    setPosition(undefined);
  }
  if (result && (result.docs !== docs || result.resultId !== resultId)) {
    setResult(undefined);
  }

  useLayoutEffect(() => {
    retry.current = undefined;
  }, [view, docs, resultId]);

  useEffect(() => {
    const row = rowRef.current;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    row?.addEventListener('keydown', onEscape);
    return () => row?.removeEventListener('keydown', onEscape);
  }, [close]);

  useEffect(() => {
    if (!text) return;
    const abort = new AbortController();
    activeScan.current = abort;
    const timer = setTimeout(
      () => {
        void searchDocuments(docs, text, abort.signal).then(
          (results) => {
            if (abort.signal.aborted) return;
            setResult({ docs, resultId, text, results });
            const pending = retry.current;
            retry.current = undefined;
            if (!pending) return;
            const byDocument = new Map<string, Map<string, Hit>>();
            for (const hit of results.hits) {
              let fields = byDocument.get(hit.doc.uuid);
              if (!fields) {
                fields = new Map();
                byDocument.set(hit.doc.uuid, fields);
              }
              fields.set(JSON.stringify(hit.path), hit);
            }
            let hit;
            for (const field of pending.candidates) {
              hit = byDocument.get(field.uuid)?.get(JSON.stringify(field.path));
              if (hit) break;
            }
            hit ??=
              results.hits[
                pending.direction === 1 ? 0 : results.hits.length - 1
              ];
            if (hit) {
              setPosition({
                resultId,
                field: { uuid: hit.doc.uuid, path: hit.path },
              });
              revealRef.current(hit);
            }
          },
          () => {
            if (abort.signal.aborted) return;
            retry.current = undefined;
            setResult({ docs, resultId, text });
          }
        );
      },
      retry.current ? 0 : 120
    );
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [docs, resultId, text, revision, revealRef]);

  function move(direction: number) {
    if (!hits?.length) return;
    const next = (index < 0 && direction < 0 ? hits.length : index) + direction;
    const destination = (next + hits.length) % hits.length;
    const hit = hits[destination];
    if (!stillMatches(hit, text)) {
      setResult(undefined);
      const ordered =
        direction === 1
          ? [...hits.slice(destination), ...hits.slice(0, destination)]
          : [
              ...hits.slice(destination + 1),
              ...hits.slice(0, destination + 1),
            ].reverse();
      retry.current = {
        candidates: ordered.map(({ doc, path }) => ({ uuid: doc.uuid, path })),
        direction,
      };
      setRevision((current) => current + 1);
      reveal(undefined);
      return;
    }
    setPosition({ resultId, field: { uuid: hit.doc.uuid, path: hit.path } });
    reveal(hit);
  }

  const placeholder =
    docs.length === 1
      ? 'Search this document'
      : `Search these ${docs.length.toLocaleString()} documents`;
  const scope = `${placeholder}${
    loadingMore ? ` (${loadingMore} more loading)` : ''
  }`;
  const status = !text
    ? ''
    : !ready
      ? 'Searching...'
      : !hits
        ? 'Search failed'
        : hits.length
          ? `${Math.max(index, 0) + 1} of ${
              result.results?.capped ? '1,000+' : hits.length
            }`
          : 'No match';
  const path = preview?.path
    .map((key, i) =>
      typeof key === 'number' || /[.[\]]/.test(key)
        ? `[${JSON.stringify(key)}]`
        : `${i ? '.' : ''}${key}`
    )
    .join('');
  const hidden =
    view !== 'JSON' &&
    preview &&
    chosenFields &&
    !chosenFields.includes(String(preview.path[0]));
  const summary = preview
    ? `Document ${preview.docIndex + 1} · ${path}: ${preview.snippet}${
        hidden ? ' · Hidden field' : ''
      }${
        view === 'List' && inspectSearchField(preview.doc, preview.path).blocked
          ? ' · Container too large to open here'
          : ''
      }`
    : text && hits?.length === 0
      ? docs.length === 1
        ? 'Not in this document'
        : `Not in these ${docs.length.toLocaleString()} documents`
      : '';
  return (
    <div
      role="search"
      aria-label="Loaded documents"
      className={cx(
        floatingCardStyles,
        darkMode ? floatingCardDark : floatingCardLight,
        rowStyles,
        view === 'Table' && tableRowStyles
      )}
      ref={rowRef}
    >
      <VisuallyHidden id={searchLabelId}>{scope}</VisuallyHidden>
      <input
        type="text"
        className={inputStyles}
        ref={inputRef}
        aria-labelledby={searchLabelId}
        placeholder={placeholder}
        title={loadingMore ? scope : undefined}
        value={text}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          event.preventDefault();
          move(event.shiftKey ? -1 : 1);
        }}
        onChange={(event) => {
          activeScan.current?.abort();
          setText(event.target.value);
          setResult(undefined);
          setPosition(undefined);
          retry.current = undefined;
          reveal(undefined);
        }}
      />
      <span className={countStyles} role="status" title={summary || undefined}>
        {status}
      </span>
      <IconButton
        aria-label="Previous match"
        title="Previous match"
        disabled={!hits?.length}
        onClick={() => move(-1)}
      >
        <Icon glyph="ChevronUp" />
      </IconButton>
      <IconButton
        aria-label="Next match"
        title="Next match"
        disabled={!hits?.length}
        onClick={() => move(1)}
      >
        <Icon glyph="ChevronDown" />
      </IconButton>
      <IconButton
        aria-label="Close search"
        title="Close search"
        onClick={close}
      >
        <Icon glyph="X" />
      </IconButton>
      <VisuallyHidden aria-live="polite">{summary}</VisuallyHidden>
    </div>
  );
}
