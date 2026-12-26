import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  fontFamilies,
  palette,
  useDarkMode,
  css,
  cx,
  spacing,
} from '@mongodb-js/compass-components';
import { connect, useStore } from '../stores/context';
import type { RootState } from '../stores/query-bar-store';
import {
  finishConditions,
  readConditions,
  toggleCondition,
} from '../stores/query-bar-reducer';

const gap = 6;
const rowInset = spacing[200];
const rowStyles = css({
  position: 'relative',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap,
  marginTop: spacing[200],
  paddingInlineStart: rowInset,
});

const chipStyles = css({
  boxSizing: 'border-box',
  maxWidth: 'min(260px, 100%)',
  padding: '3px 12px',
  border: 0,
  borderRadius: 99,
  fontFamily: fontFamilies.code,
  fontSize: 12,
  lineHeight: '19px',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  cursor: 'pointer',
  '&:focus-visible': {
    outline: `2px solid ${palette.blue.light1}`,
    outlineOffset: 1,
  },
});

const onStyles = css({
  background: palette.green.light3,
  color: palette.green.dark2,
  '&:hover': { background: palette.green.light2 },
});
const darkOnStyles = css({
  background: palette.green.dark3,
  color: palette.green.light2,
  '&:hover': { background: palette.green.dark2 },
});

const offStyles = css({
  background: palette.gray.light2,
  color: palette.gray.dark1,
  textDecoration: 'line-through',
});
const darkOffStyles = css({
  background: palette.gray.dark3,
  color: palette.gray.light1,
  textDecoration: 'line-through',
});

const actionStyles = css({
  padding: '3px 7px',
  fontFamily: fontFamilies.default,
  background: 'transparent',
  color: palette.green.dark2,
  '&:hover': { background: palette.gray.light2 },
});
const darkActionStyles = css({
  color: palette.green.light1,
  '&:hover': { background: palette.gray.dark2 },
});

const measureStyles = css({
  position: 'absolute',
  insetInline: `${rowInset}px 0`,
  display: 'flex',
  visibility: 'hidden',
  pointerEvents: 'none',
  height: 0,
  overflow: 'hidden',
  '& > *': { flexShrink: 0 },
  '& > *::after': { content: 'attr(data-label)' },
});

function fitsTwoRows(width: number, items: number[]) {
  let rows = 1;
  let used = 0;
  for (const item of items) {
    if (used && used + gap + item > width) {
      rows++;
      used = 0;
    }
    used += (used ? gap : 0) + item;
  }
  return rows <= 2;
}

const messageStyles = css({
  padding: '3px 7px',
  fontSize: 12,
  lineHeight: '19px',
});

function canSeparate({ queryBar }: Pick<RootState, 'queryBar'>): boolean {
  const filter = queryBar.fields.filter.value;
  if (!filter || typeof filter !== 'object') return false;
  const fields = Object.keys(filter);
  const count =
    fields.length === 1 && fields[0] === '$and' && Array.isArray(filter.$and)
      ? filter.$and.length
      : fields.length;
  return count >= 2 && (readConditions(queryBar)?.ranges.length ?? 0) >= 2;
}

type FilterConditionsProps = {
  available?: boolean;
  conditions?: RootState['queryBar']['conditions'];
  pending: boolean;
  valid: boolean;
  stale?: boolean;
  onToggle: (...args: Parameters<typeof toggleCondition>) => void;
  onFinish: (restore: boolean) => void;
};

function FilterConditions({
  available,
  conditions,
  pending,
  valid,
  stale,
  onToggle,
  onFinish,
}: FilterConditionsProps) {
  const store = useStore();
  const darkMode = useDarkMode();
  const measurement = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [expandedFor, setExpandedFor] =
    useState<RootState['queryBar']['fields']['filter']>();
  const [visibleCount, setVisibleCount] = useState<number>();
  const [snapshot, setSnapshot] = useState<{
    original: RootState['queryBar']['fields']['filter'];
    ranges: NonNullable<ReturnType<typeof readConditions>>;
  }>();

  useEffect(() => {
    if (!available || conditions) return;
    const read = () => {
      const { queryBar } = store.getState();
      const { filter } = queryBar.fields;
      const ranges = canSeparate({ queryBar })
        ? readConditions(queryBar)
        : undefined;
      setSnapshot((last) =>
        last && last.original === filter && ranges
          ? last
          : ranges && { original: filter, ranges }
      );
    };
    let lastState = store.getState().queryBar;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Runs when the conditions were just restored or kept, not on typing.
    read();
    const unsubscribe = store.subscribe(() => {
      const state = store.getState().queryBar;
      if (
        state.fields.filter === lastState.fields.filter &&
        state.pendingParseFieldRequestIds.filter ===
          lastState.pendingParseFieldRequestIds.filter &&
        state.pendingHistoryRequestId === lastState.pendingHistoryRequestId
      )
        return;
      lastState = state;
      clearTimeout(timer);
      timer = setTimeout(read, 800);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [available, conditions, store]);

  // The buttons after the chips vanish when used.
  const focusAfterRender = useRef<number>();
  useLayoutEffect(() => {
    const index = focusAfterRender.current;
    if (index === undefined) return;
    focusAfterRender.current = undefined;
    const chips = row.current?.querySelectorAll<HTMLElement>(
      'button[aria-pressed]'
    );
    chips?.[index]?.focus();
  }, [conditions, expandedFor]);

  const ranges = conditions ?? snapshot?.ranges;
  const original = conditions?.original ?? snapshot?.original;
  const hasDisabled = !!conditions;
  useLayoutEffect(() => {
    const node = measurement.current;
    if (!node || !ranges) return;
    const update = () => {
      const width = node.getBoundingClientRect().width;
      if (!width) return;
      const dimensions = Array.from(node.children, (child) =>
        Math.ceil(child.getBoundingClientRect().width)
      );
      const chips = dimensions.slice(0, ranges.ranges.length);
      const actions = dimensions.slice(ranges.ranges.length + 1);
      const more = dimensions[ranges.ranges.length];
      let count = chips.length;
      if (!fitsTwoRows(width, [...chips, ...actions])) {
        while (
          count > 0 &&
          !fitsTwoRows(width, [...chips.slice(0, count), more, ...actions])
        ) {
          count--;
        }
      }
      setVisibleCount(count);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ranges, original, hasDisabled]);

  if (!available) return null;
  const message = conditions
    ? conditions.disabledIndexes.length === conditions.ranges.length &&
      'No conditions left. Find will read all documents.'
    : stale && 'Run Find to refresh the results.';
  const status = message && (
    <span role="status" className={messageStyles}>
      {message}
    </span>
  );
  if (!ranges || !original)
    return status ? <div className={rowStyles}>{status}</div> : null;
  const labels = ranges.ranges.map(({ from, to }) =>
    original.string.slice(from, to)
  );
  const count =
    expandedFor === original
      ? labels.length
      : Math.min(visibleCount ?? labels.length, labels.length);
  const action = cx(chipStyles, actionStyles, darkMode && darkActionStyles);

  return (
    <div
      ref={row}
      role="group"
      aria-label="Conditions"
      className={rowStyles}
      data-testid="filter-condition-chips"
    >
      <div aria-hidden="true" ref={measurement} className={measureStyles}>
        {labels.map((label, index) => (
          <span
            className={chipStyles}
            key={ranges.ranges[index].from}
            data-label={label}
          />
        ))}
        <span className={action} data-label={`+${labels.length} more`} />
        {conditions && (
          <>
            <span className={action} data-label="Restore all" />
            <span className={action} data-label="Keep active only" />
          </>
        )}
      </div>
      {labels.slice(0, count).map((label, index) => {
        const off = conditions?.disabledIndexes.includes(index) ?? false;
        return (
          <button
            key={ranges.ranges[index].from}
            type="button"
            aria-disabled={pending}
            title={label}
            aria-label={`Condition ${label}, ${off ? 'off' : 'on'}`}
            aria-pressed={!off}
            className={cx(
              chipStyles,
              off
                ? darkMode
                  ? darkOffStyles
                  : offStyles
                : darkMode
                  ? darkOnStyles
                  : onStyles
            )}
            onClick={() => onToggle(index, original, ranges)}
          >
            {label}
          </button>
        );
      })}
      {count < labels.length && (
        <button
          type="button"
          className={action}
          aria-expanded={false}
          onClick={() => {
            focusAfterRender.current = count;
            setExpandedFor(original);
          }}
        >
          +{labels.length - count} more
        </button>
      )}
      {conditions && (
        <>
          <button
            type="button"
            className={action}
            aria-disabled={pending}
            onClick={() => {
              if (pending) return;
              focusAfterRender.current = 0;
              onFinish(true);
            }}
          >
            Restore all
          </button>
          <button
            type="button"
            className={action}
            aria-disabled={pending || !valid}
            onClick={() => {
              if (pending || !valid) return;
              focusAfterRender.current = 0;
              onFinish(false);
            }}
          >
            Keep active only
          </button>
        </>
      )}
      {status}
    </div>
  );
}

export default connect(
  ({ queryBar }: RootState) => ({
    available: queryBar.conditionsAvailable,
    conditions: queryBar.conditions,
    pending: queryBar.pendingParseFieldRequestIds.filter !== undefined,
    valid: queryBar.fields.filter.valid,
    stale: queryBar.conditionResultsStale,
  }),
  { onToggle: toggleCondition, onFinish: finishConditions }
)(FilterConditions);
