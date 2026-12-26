import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  fontFamilies,
  css,
  cx,
  Icon,
  IconButton,
  palette,
  spacing,
  thinScrollbarStyles,
  useDarkMode,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import { Double, EJSON, Int32, Long } from 'bson';
import type { readCountValuesResult } from '../utils/count-values';
import { quietButtonStyles } from './crud-toolbar-styles';
import {
  floatingCardDark,
  floatingCardLight,
  floatingCardMuted,
  floatingCardStyles,
} from './floating-card-styles';

const panelStyles = css({
  zIndex: 4,
  inset: '12px 20px auto auto',
  width: 372,
  maxWidth: 'calc(100% - 24px)',
  maxHeight: 'calc(100% - 24px)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'auto',
  padding: 8,
  '--crud-control-hover': 'color-mix(in srgb, currentColor 12%, transparent)',
  outline: 0,
});
const buttonStyles = cx(
  quietButtonStyles,
  css({ color: 'inherit', font: 'inherit', cursor: 'pointer' })
);
const actionsStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});
const headerStyles = css({ padding: '0 0 4px 8px', minHeight: 32 });
const totalStyles = css({ flex: 'none' });
const footerStyles = css({
  marginTop: 6,
  paddingTop: 7,
  borderTop: '1px solid color-mix(in srgb, currentColor 16%, transparent)',
  whiteSpace: 'nowrap',
});
const messageStyles = css({ padding: '4px 8px' });
const footerMessageStyles = css({
  flex: 1,
  minWidth: 0,
  paddingInline: 8,
  whiteSpace: 'normal',
});
const fieldStyles = css({
  minWidth: 0,
  fontFamily: fontFamilies.code,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});
const scrollStyles = css({ maxHeight: 280, overflow: 'auto', minHeight: 0 });
const rowStyles = css({
  boxSizing: 'border-box',
  position: 'relative',
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto auto 42px',
  alignItems: 'center',
  gap: 10,
  textAlign: 'start',
  width: '100%',
  height: 28,
  padding: '0 8px',
  background: 'transparent',
  border: 0,
  borderRadius: 6,
  color: 'inherit',
  font: 'inherit',
  fontVariantNumeric: 'tabular-nums',
  '& > span': { position: 'relative' },
  '&:enabled': { cursor: 'pointer' },
  '&:focus-visible': {
    outline: `2px solid ${palette.blue.light1}`,
    outlineOffset: -2,
  },
  '&:enabled:is(:hover, :focus-visible) [data-count-filter]': { opacity: 1 },
  '&:enabled:hover > i': {
    background: 'var(--count-values-bar-hover)',
  },
});
const filterActionStyles = css({
  color: 'var(--count-values-action)',
  opacity: 0,
});
const numberStyles = css({ textAlign: 'end' });
const barStyles = css({
  position: 'absolute',
  inset: '2px auto 2px 0',
  borderRadius: 5,
  background: 'var(--count-values-bar)',
});
const barLight = css({
  '--count-values-bar': palette.green.light3,
  '--count-values-bar-hover': palette.green.light2,
  '--count-values-action': palette.green.dark2,
});
const barDark = css({
  '--count-values-bar': `color-mix(in srgb, ${palette.green.dark2} 45%, transparent)`,
  '--count-values-bar-hover': `color-mix(in srgb, ${palette.green.dark2} 75%, transparent)`,
  '--count-values-action': palette.green.light1,
});
const attributeRows: readonly ('missing' | 'null' | 'skipped')[] = [
  'missing',
  'null',
  'skipped',
];

type Mode = 'first' | 'all';
type Result = ReturnType<typeof readCountValuesResult>;
export type CountValuesBucket = Result['buckets'][number];

export type CountValuesRequest = {
  anchor?: DOMRect;
  namespace: string;
  field: string;
  appliedFilter: string;
  maxTimeMS?: number;
  run: (options: {
    mode: Mode;
    signal: AbortSignal;
    maxTimeMS: number;
  }) => Promise<Result>;
};

type Outcome =
  | { status: 'running' | 'stopped' | 'timeout' }
  | { status: 'error'; message: string }
  | { status: 'done'; result: Result };

type Session = {
  id: number;
  scope: string | number;
  request: CountValuesRequest;
  maxTimeMS: number;
  mode: Mode;
  outcome: Outcome;
};

function safeError(error: unknown): Outcome {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  switch (code) {
    case 50:
    case 262:
      return { status: 'timeout' };
    case 13:
      return {
        status: 'error',
        message: 'You don’t have permission to count these values.',
      };
    case 146:
    case 292:
      return {
        status: 'error',
        message: 'Count reached the memory limit. Try a narrower filter.',
      };
    default:
      return {
        status: 'error',
        message: 'Could not count values for the applied filter.',
      };
  }
}

export function useCountValues(scope: string | number, enabled: boolean) {
  const [session, setSession] = useState<Session>();
  const sequence = useRef(0);
  const previousFocus = useRef<HTMLElement>();
  const active = useRef<{
    abort: AbortController;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const cancel = useCallback(() => {
    const work = active.current;
    if (!work) return;
    active.current = undefined;
    clearTimeout(work.timer);
    work.abort.abort();
  }, []);

  useLayoutEffect(() => cancel, [scope, enabled, cancel]);
  if (session && (!enabled || session.scope !== scope)) {
    setSession(undefined);
  }

  const execute = useCallback(
    (request: CountValuesRequest, mode: Mode) => {
      if (!enabled) return;
      cancel();
      const cap = request.maxTimeMS;
      const maxTimeMS =
        cap && Number.isFinite(cap) && cap > 0
          ? Math.max(1, Math.floor(Math.min(5000, cap)))
          : 5000;
      const abort = new AbortController();
      const id = ++sequence.current;
      const update = (outcome: Outcome) =>
        setSession({ id, scope, request, maxTimeMS, mode, outcome });
      function finish(outcome: Outcome) {
        if (active.current?.abort !== abort) return;
        clearTimeout(active.current.timer);
        active.current = undefined;
        update(outcome);
      }
      const timer = setTimeout(() => {
        finish({ status: 'timeout' });
        abort.abort();
      }, maxTimeMS);
      active.current = { abort, timer };
      update({ status: 'running' });
      void Promise.resolve()
        .then(() => {
          if (!abort.signal.aborted)
            return request.run({ mode, signal: abort.signal, maxTimeMS });
        })
        .then(
          (result) => {
            if (result) finish({ status: 'done', result });
          },
          (error: unknown) => finish(safeError(error))
        );
    },
    [cancel, enabled, scope]
  );

  const start = useCallback(
    (request: CountValuesRequest) => {
      if (document.activeElement instanceof HTMLElement) {
        previousFocus.current = document.activeElement;
      }
      execute(request, 'first');
    },
    [execute]
  );
  const close = useCallback(() => {
    cancel();
    setSession(undefined);
    previousFocus.current?.focus({ preventScroll: true });
    previousFocus.current = undefined;
  }, [cancel]);
  const stop = useCallback(() => {
    cancel();
    setSession((current) =>
      current?.outcome.status === 'running'
        ? { ...current, outcome: { status: 'stopped' } }
        : current
    );
  }, [cancel]);

  const current = enabled && session?.scope === scope ? session : undefined;
  return { session: current, start, execute, close, stop };
}

function valueLabel(bucket: CountValuesBucket) {
  const { value } = bucket;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime())
      ? value.toISOString()
      : 'Invalid date';
  }
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

export function countBucketValue(bucket: CountValuesBucket) {
  const { type, value } = bucket;
  if (typeof value === 'number') {
    if (type === 'int') return new Int32(value);
    if (type === 'double') return new Double(value);
    if (type === 'long') return Long.fromNumber(value);
  }
  return typeof value === 'bigint' ? Long.fromBigInt(value) : value;
}

const attributeLabels = {
  missing: 'missing',
  null: 'null',
  skipped: 'other values',
} as const;

function share(count: bigint, total: bigint) {
  return total === 0n ? 0 : Number((count * 1000n) / total) / 10;
}

export function CountValuesPanel({
  session,
  close,
  stop,
  execute,
  draftChanged,
  filterDraftIssue,
  onFilterValue,
  canFilterValue,
}: Omit<ReturnType<typeof useCountValues>, 'start' | 'session'> & {
  session: Session;
  draftChanged: boolean;
  filterDraftIssue?: string;
  onFilterValue?: (field: string, bucket: CountValuesBucket) => void;
  canFilterValue?: (field: string, bucket: CountValuesBucket) => boolean;
}) {
  const dark = useDarkMode();
  const [confirmation, setConfirmation] = useState<number>();
  const [copy, setCopy] = useState<{ id: number; message: string }>();
  const confirmAll = confirmation === session.id;
  const { request, outcome, mode, maxTimeMS } = session;
  const { namespace, field, appliedFilter, anchor } = request;
  const panelRef = useRef<HTMLElement>(null);
  const runCountRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    panelRef.current?.focus();
  }, [request, session.id]);
  useLayoutEffect(() => {
    if (confirmAll) runCountRef.current?.focus();
  }, [confirmAll]);
  useEffect(() => {
    const panel = panelRef.current;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    panel?.addEventListener('keydown', onEscape);
    return () => panel?.removeEventListener('keydown', onEscape);
  }, [close]);
  const result = outcome.status === 'done' ? outcome.result : undefined;
  const running = outcome.status === 'running';
  const noteId = useId();
  useLayoutEffect(() => {
    // The focused button can go away or get disabled, then Escape would no
    // longer reach the card.
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.matches(':disabled')) {
      panelRef.current?.focus();
    }
  }, [outcome.status, confirmAll, draftChanged, filterDraftIssue]);

  async function copyResults(results: Result) {
    try {
      const { buckets, ...totals } = results;
      const text = EJSON.stringify(
        {
          field,
          mode,
          ...Object.fromEntries(
            Object.entries(totals).map(([key, value]) => [
              key,
              typeof value === 'bigint' ? value.toString() : value,
            ])
          ),
          values: buckets.map((bucket) => ({
            type: bucket.type,
            value: countBucketValue(bucket),
            count: bucket.count.toString(),
            share: share(bucket.count, results.total),
          })),
        },
        { relaxed: false }
      );
      await navigator.clipboard.writeText(text);
      setCopy({ id: session.id, message: 'Copied results' });
    } catch {
      setCopy({ id: session.id, message: 'Could not copy results' });
    }
  }

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const pane = panel?.parentElement;
    if (!anchor || !panel || !pane) return;
    const place = () => {
      const bounds = pane.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const beside = anchor.right - bounds.left + 12;
      const fits = beside + width + 12 <= bounds.width;
      const left = fits ? beside : anchor.left - bounds.left;
      const start = (fits ? anchor.top - 8 : anchor.bottom + 4) - bounds.top;
      const end = (fits ? anchor.bottom + 8 : anchor.top - 4) - bounds.top;
      // The card grows when the values arrive, keep the side it has then.
      const expected = running ? Math.max(height, 240) : height;
      const top = start + expected + 12 <= bounds.height ? start : end - height;
      panel.style.left = `${Math.max(
        12,
        Math.min(left, bounds.width - width - 12)
      )}px`;
      panel.style.top = `${Math.max(
        12,
        Math.min(top, bounds.height - height - 12)
      )}px`;
      panel.style.right = 'auto';
    };
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(place);
    observer.observe(panel);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [anchor, running]);

  const partial = mode === 'first' && result && result.total >= 2000n;
  const totalLabel = result
    ? `${partial ? 'first' : 'all'} ${result.total.toLocaleString()} ${
        result.total === 1n ? 'document' : 'documents'
      }`
    : mode === 'first'
      ? 'first 2,000 matches'
      : 'all matches';
  const labels = result?.buckets.map(valueLabel) ?? [];
  const note = `Applied filter and collation only. Ignores page, projection, sort, skip and limit.\nApplied filter: ${appliedFilter}`;
  const message =
    (copy?.id === session.id && copy.message) ||
    filterDraftIssue ||
    (draftChanged && 'Draft changes excluded.') ||
    (result?.capped && 'Top 50 values') ||
    '';
  const state =
    outcome.status === 'running'
      ? 'Counting...'
      : outcome.status === 'timeout'
        ? 'Count timed out. Try a narrower filter.'
        : outcome.status === 'error'
          ? outcome.message
          : outcome.status === 'stopped'
            ? 'Count stopped.'
            : result?.total === 0n
              ? 'No matching documents.'
              : '';
  return (
    <section
      aria-label="Count values"
      aria-describedby={noteId}
      ref={panelRef}
      tabIndex={-1}
      className={cx(
        floatingCardStyles,
        dark ? floatingCardDark : floatingCardLight,
        dark ? barDark : barLight,
        panelStyles,
        thinScrollbarStyles
      )}
    >
      <VisuallyHidden id={noteId}>{note}</VisuallyHidden>
      <header className={cx(actionsStyles, headerStyles)}>
        <strong className={fieldStyles} title={`${namespace} ${field}`}>
          {field}
        </strong>
        <span className={cx(totalStyles, floatingCardMuted)} title={note}>
          {totalLabel}
        </span>
        <div style={{ flex: 1 }} />
        {running && (
          <button type="button" className={buttonStyles} onClick={stop}>
            Stop
          </button>
        )}
        <IconButton
          aria-label="Close count values"
          title="Close count values"
          onClick={close}
        >
          <Icon glyph="X" />
        </IconButton>
      </header>
      <div role="status" className={state ? messageStyles : undefined}>
        {state}
      </div>
      {result && result.total > 0n && (
        <div
          className={cx(scrollStyles, thinScrollbarStyles)}
          role="region"
          aria-label="Value counts"
        >
          {result.buckets.map((bucket, index) => {
            const label = labels[index];
            const percentage = share(bucket.count, result.total);
            const sameLabel = labels.some(
              (other, position) => position !== index && other === label
            );
            return (
              <button
                type="button"
                className={rowStyles}
                key={`${bucket.type}:${label}`}
                disabled={!onFilterValue || !canFilterValue?.(field, bucket)}
                aria-label={`Add ${label} (${bucket.type}) to filter`}
                aria-describedby={`${noteId}-count-${index} ${noteId}-share-${index}`}
                title={`${label} (${bucket.type}). Equality can also match arrays or multiple numeric types.`}
                onClick={() => {
                  if (canFilterValue?.(field, bucket))
                    onFilterValue?.(field, bucket);
                }}
              >
                <i
                  aria-hidden="true"
                  className={barStyles}
                  style={{ width: `${percentage}%` }}
                />
                <span className={fieldStyles}>
                  {label}
                  {sameLabel && (
                    <span className={floatingCardMuted}> {bucket.type}</span>
                  )}
                </span>
                <span
                  aria-hidden="true"
                  data-count-filter
                  className={filterActionStyles}
                >
                  Filter
                </span>
                <span id={`${noteId}-count-${index}`} className={numberStyles}>
                  {bucket.count.toLocaleString()}
                </span>
                <span
                  id={`${noteId}-share-${index}`}
                  className={cx(numberStyles, floatingCardMuted)}
                >
                  {percentage}%
                </span>
              </button>
            );
          })}
          {attributeRows.map((type) => {
            if (result[type] === 0n) return null;
            const percentage = share(result[type], result.total);
            return (
              <div key={type} className={rowStyles}>
                <i
                  aria-hidden="true"
                  className={barStyles}
                  style={{ width: `${percentage}%` }}
                />
                <span className={cx(fieldStyles, floatingCardMuted)}>
                  {attributeLabels[type]}
                </span>
                <span />
                <span className={numberStyles}>
                  {result[type].toLocaleString()}
                </span>
                <span className={cx(numberStyles, floatingCardMuted)}>
                  {percentage}%
                </span>
              </div>
            );
          })}
        </div>
      )}
      {result && result.total > 0n && (
        <footer className={cx(actionsStyles, footerStyles)}>
          {confirmAll ? (
            <>
              <span className={footerMessageStyles}>
                May scan all matches. Stops after {maxTimeMS / 1000}{' '}
                {maxTimeMS === 1000 ? 'second' : 'seconds'} or sooner.
              </span>
              <button
                type="button"
                className={buttonStyles}
                onClick={() => setConfirmation(undefined)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={buttonStyles}
                ref={runCountRef}
                onClick={() => {
                  setConfirmation(undefined);
                  execute(request, 'all');
                }}
              >
                Run count
              </button>
            </>
          ) : (
            <>
              {partial && (
                <button
                  type="button"
                  className={buttonStyles}
                  onClick={() => setConfirmation(session.id)}
                >
                  Count all
                </button>
              )}
              <span
                role="status"
                className={cx(footerMessageStyles, floatingCardMuted)}
              >
                {message}
              </span>
              <button
                type="button"
                className={buttonStyles}
                onClick={() => void copyResults(result)}
              >
                Copy
              </button>
            </>
          )}
        </footer>
      )}
    </section>
  );
}
