import React, {
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ObjectId } from 'bson';
import {
  functionalUpdate,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type ColumnSizingInfoState,
} from '@tanstack/react-table';
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Rect,
} from '@tanstack/react-virtual';
import type { Document, Element } from '@mongodb-js/hadron-document';
import mongodbns from '@mongodb-js/mongodb-ns';
import {
  cx,
  codePalette,
  collectionLinkValueStyles,
  CollectionLinkFieldsContext,
  createContextMenuRef,
  type CollectionLinkFields,
  css,
  DocumentList,
  formatBSONCellText,
  showNumberDateTitle,
  renderBSONCellValue,
  spacing,
  withDarkMode,
  fontFamilies,
} from '@mongodb-js/compass-components';
import { useTabState } from '@mongodb-js/compass-workspaces/provider';
import { withPreferences } from '@mongodb-js/compass-preferences-model/provider';
import type {
  CrudActions,
  CrudStore,
  TableState,
} from '../../stores/crud-store';
import { MAX_CHOSEN_FIELDS } from '../../utils/chosen-fields';
import type { LoadedSearchTarget } from '../loaded-search';
import { CollectionLinkMenuContext } from '../collection-link-actions';
import type { GridActions, TableHeaderType } from '../../stores/grid-store';
import BreadcrumbComponent from './breadcrumb';
import CellRenderer, { collectionLabel } from './cell-renderer';
import FullWidthCellRenderer from './full-width-cell-renderer';
import RowActionsRenderer from './row-actions-renderer';
import HeaderComponent from './header-cell-renderer';
import { useColumnPinning } from './use-column-pinning';
import { useDocumentTable } from './use-document-table';
import { useTableKeyboard } from './use-table-keyboard';
import {
  TEST_IDS,
  type Address,
  type DocumentTableCommands,
  type Entry,
  type Field,
  type TableKeyboard,
  type Viewport,
} from './table-contract';
import './document-table-view.less';

export type DocumentTableViewProps = {
  addColumn: GridActions['addColumn'];
  cleanCols: GridActions['cleanCols'];
  docs: Document[];
  drillDown: (
    doc: Document,
    element: Element,
    editParams?: NonNullable<TableState['editParams']>
  ) => void;
  elementAdded: GridActions['elementAdded'];
  elementMarkRemoved: GridActions['elementMarkRemoved'];
  elementRemoved: GridActions['elementRemoved'];
  elementTypeChanged: GridActions['elementTypeChanged'];
  isEditable: boolean;
  isTimeSeries?: boolean;
  ns: string;
  openInsertDocumentDialog?: CrudActions['openInsertDocumentDialog'];
  pathChanged: (path: (string | number)[], types: TableHeaderType[]) => void;
  removeColumn: GridActions['removeColumn'];
  copyToClipboard: (doc: Document) => void;
  renameColumn: GridActions['renameColumn'];
  replaceDoc: GridActions['replaceDoc'];
  resetColumns: GridActions['resetColumns'];
  removeDocument: CrudActions['removeDocument'];
  updateDocument: CrudActions['updateDocument'];
  start: number;
  store: Pick<CrudStore, 'gridStore'>;
  table: TableState;
  className?: string;
  darkMode?: boolean;
  compactDocuments?: boolean;
  onDraftStart?: () => void;
  onUpdateQuery?: DocumentList.UpdateFieldQuery;
  getFilter?: () => Record<string, unknown> | undefined;
  pinnedColumns?: (string | number)[];
  found?: LoadedSearchTarget;
  onlyChosen?: boolean;
  onPinnedColumnsChange?: (next: (string | number)[]) => void;
  columnWidths: Record<string, number>;
  onColumnWidthChange: (newColumnWidths: Record<string, number>) => void;
};

const HEADER_HEIGHT = 26;
const FOOTER_HEIGHT = 38;
const NUMBER_WIDTH = 30;
const ACTION_WIDTH = spacing[7] + spacing[400];
const DEFAULT_WIDTH = 200;
const MIN_WIDTH = 36;
const MIN_CENTER_WIDTH = 50;

function fieldKey(field: Field) {
  if (field.kind === 'field' || field.kind === 'placeholder') return field.key;
}

function autoSize(header: HTMLElement, grid: HTMLElement, index: number) {
  const range = header.ownerDocument.createRange();
  const measure = (node: HTMLElement) => {
    range.selectNodeContents(node);
    return range.getBoundingClientRect().width;
  };
  let width = measure(header) + 24;
  for (const cell of grid.querySelectorAll<HTMLElement>(
    `[role="gridcell"][aria-colindex="${index + 1}"]:is(.editable-element, :has(.editable-element))`
  )) {
    width = Math.max(
      width,
      measure(cell.querySelector<HTMLElement>('.editable-element') ?? cell) + 16
    );
  }
  return Math.ceil(width);
}

function move<T>(items: readonly T[], source: T, target: T) {
  const result = items.filter((item) => item !== source);
  result.splice(items.indexOf(target), 0, source);
  return result;
}

type VisibleColumn = {
  field: Field;
  index: number;
  style: React.CSSProperties & { width: number };
  headerStyle: React.CSSProperties;
};

function keepMounted(indices: (number | undefined)[]) {
  const required = indices.filter(
    (index): index is number => index !== undefined && index >= 0
  );
  if (!required.length) return defaultRangeExtractor;
  return (range: Range) => {
    const result = new Set(defaultRangeExtractor(range));
    for (const index of required) if (index < range.count) result.add(index);
    return Array.from(result).sort((a, b) => a - b);
  };
}

// During flings the compositor can move before React paints. Budget pixels
// instead of a fixed column count so narrow and resized fields get equal cover.
function columnRange(
  columns: VisibleColumn[],
  width: number,
  direction: number
) {
  if (!direction) return defaultRangeExtractor;
  return ({ startIndex, endIndex }: Range) => {
    let before = width * (direction < 0 ? 1.5 : 0.5);
    let after = width * (direction > 0 ? 1.5 : 0.5);
    while (startIndex > 0 && before > 0) {
      before -= columns[--startIndex].style.width;
    }
    while (endIndex + 1 < columns.length && after > 0) {
      after -= columns[++endIndex].style.width;
    }
    return Array.from(
      { length: endIndex - startIndex + 1 },
      (_, i) => startIndex + i
    );
  };
}

type OffsetListener = (value: number, scrolling: boolean) => void;

function useGridViewport(box: React.RefObject<HTMLDivElement>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [direction, setDirection] = useState(0);
  const position = useRef({ x: 0, y: 0 });
  const publishedTop = useRef(0);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>();
  const horizontal = useRef<OffsetListener>();
  const vertical = useRef<OffsetListener>();
  const observeElementOffset = useCallback(
    (
      instance: { options: { horizontal: boolean } },
      notify: OffsetListener
    ) => {
      const listener = instance.options.horizontal ? horizontal : vertical;
      listener.current = notify;
      return () => {
        listener.current = undefined;
      };
    },
    []
  );
  const update = useCallback((node: HTMLDivElement, scrolling: boolean) => {
    clearTimeout(settleTimer.current);
    // Reading the second axis after committing the first forces layout.
    const { scrollLeft: x, scrollTop: y } = node;
    const dx = x - position.current.x;
    const dy = y - position.current.y;
    position.current = { x, y };
    const fastX = scrolling && Math.abs(dx) >= MIN_WIDTH;
    const publish = () => {
      if (fastX) setDirection(Math.sign(dx));
      else if (!scrolling) setDirection(0);
      horizontal.current?.(x, false);
      // Small steps can use three of the ten overscan rows before moving
      // the virtual window. Keep jumps, resize and settle exact.
      if (
        !scrolling ||
        Math.abs(dy) >= 26 ||
        Math.abs(y - publishedTop.current) >= 3 * 26
      ) {
        publishedTop.current = y;
        vertical.current?.(y, false);
      }
    };
    // Commit both ranges together before paint on jumps. Ordinary small
    // steps stay inside the existing overscan and can use React batching.
    if (fastX || (scrolling && Math.abs(dy) >= 26)) flushSync(publish);
    else publish();
  }, []);
  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (box.current) update(event.currentTarget, true);
    },
    [box, update]
  );
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = node;
      setSize((prev) =>
        prev.width === width && prev.height === height
          ? prev
          : { width, height }
      );
      // Resizing may clamp the scroll offsets before the next scroll event.
      update(node, false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // A large native wheel step can expose unmounted cells on the compositor
    // before the scroll event arrives. Apply that step and its range together.
    const wheel = (event: WheelEvent) => {
      if (
        !event.cancelable ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
        Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY)) < 12 ||
        (event.target instanceof HTMLElement &&
          event.target.closest('.table-view-cell-editor'))
      )
        return;
      const { scrollLeft, scrollTop } = node;
      node.scrollBy(event.deltaX, event.deltaY);
      if (scrollLeft === node.scrollLeft && scrollTop === node.scrollTop)
        return;
      event.preventDefault();
      update(node, true);
    };
    // Chromium can emit scrollend for each scripted scroll update. Settle
    // both virtual windows after scrolling goes idle.
    const onScrollEnd = () => {
      clearTimeout(settleTimer.current);
      settleTimer.current = setTimeout(measure, 150);
    };
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('scrollend', onScrollEnd);
    return () => {
      clearTimeout(settleTimer.current);
      observer.disconnect();
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('scrollend', onScrollEnd);
    };
  }, [box, update]);
  return {
    ...size,
    observeElementOffset,
    onScroll,
    direction,
    syncOffset: update,
  };
}

// The available center changes with pins and resizing even when the grid
// element itself has not resized.
function useCenterRect(width: number, height: number) {
  const listener = useRef<(rect: Rect) => void>();
  useLayoutEffect(() => {
    listener.current?.({ width, height });
  }, [width, height]);
  return useCallback(
    (_instance: unknown, notify: (rect: Rect) => void) => {
      listener.current = notify;
      notify({ width, height });
      return () => {
        listener.current = undefined;
      };
    },
    [width, height]
  );
}

function revealOffset(
  current: number,
  viewport: number,
  start: number,
  size: number
) {
  if (start < current || size > viewport) return start;
  return Math.max(current, start + size - viewport);
}

const EMPTY_ORDER: string[] = [];
const EMPTY_PATH_ORDERS: Record<string, string[]> = {};
const EMPTY_COLUMN_WIDTHS: Record<string, number> = {};

type CellMap = Map<string, HTMLDivElement>;
function cellKey({ uuid, columnId }: Address) {
  return uuid + ':' + columnId;
}

type CellContext = {
  entry: Extract<Entry, { kind: 'document' }>;
  commands: DocumentTableCommands;
  editing: boolean;
  linkFields?: CollectionLinkFields;
  editorRevision?: number;
  cells: CellMap;
  colors: string;
  cellEvents: TableKeyboard['cellEvents'];
};

// Keep the shared BSON formatter (including truncation and bidi isolation).
// Only plain text has a title. Dates, binary and other rich values keep their
// own component, preferences and hints.
function plainValue(value: Element) {
  const type = value.currentType;
  if (type === 'Array' || type === 'Object') return collectionLabel(value);
  if (type === 'ObjectId' && value.currentValue instanceof ObjectId) {
    return renderBSONCellValue(type, value.currentValue);
  }
  const formatted = formatBSONCellText<Element['currentType']>(
    type,
    value.currentValue
  );
  if (!formatted) return;
  return (
    <span
      className={`element-value element-value-is-${type.toLowerCase()}`}
      title={formatted.title}
    >
      {formatted.children}
    </span>
  );
}

const valueColors = (
  palette: typeof codePalette.light | typeof codePalette.dark
) =>
  css({
    '& > .element-value-is-objectid': { color: palette[5] },
    '& > .element-value-is-string': { color: palette[7] },
    '& > .element-value-is-int32, & > .element-value-is-int64, & > .element-value-is-double, & > .element-value-is-decimal128':
      { color: palette[9] },
    '& > .element-value-is-boolean': { color: palette[10] },
  });
const lightColors = valueColors(codePalette.light);
const darkColors = valueColors(codePalette.dark);

const BodyCell = React.memo(function BodyCell({
  entry,
  commands,
  editing,
  linkFields,
  editorRevision,
  cells,
  cellEvents,
  colors,
  column: { field, style, index },
  focused,
  found,
  isActive,
  showActions,
}: CellContext & {
  column: VisibleColumn;
  focused: boolean;
  found?: boolean;
  isActive: boolean;
  showActions: boolean;
}) {
  const uuid = entry.doc.uuid;
  const address = { uuid, columnId: field.id };
  const key = cellKey(address);

  const [interactive, setInteractive] = useState<string>();
  const events = cellEvents(address);
  const number = field.kind === 'number';
  const actions = field.kind === 'actions';
  const value = number || actions ? undefined : commands.value(address);
  const collectionLink =
    value && !isActive && !editing ? linkFields?.value(value) : undefined;
  const plain =
    value &&
    !isActive &&
    !editing &&
    !focused &&
    interactive !== uuid &&
    !value.decrypted &&
    !value.isAdded() &&
    !value.isModified() &&
    !value.isRemoved() &&
    value.isCurrentTypeValid()
      ? plainValue(value)
      : undefined;
  const expandable = typeof plain === 'string' && field.kind !== 'parentId';
  return (
    <div
      {...events}
      onMouseEnter={expandable ? () => setInteractive(uuid) : undefined}
      tabIndex={focused ? 0 : -1}
      role="gridcell"
      aria-colindex={index + 1}
      data-field={fieldKey(field)}
      data-loaded-search-match={found || undefined}
      data-collection-link={collectionLink}
      className={cx(
        collectionLink && collectionLinkValueStyles,
        'table-view-body-cell',
        isActive && 'table-view-active',
        number && 'table-view-cell-row-number',
        field.kind === 'parentId' && 'table-view-parent-id',
        plain !== undefined && 'table-view-plain editable-element',
        plain !== undefined && colors
      )}
      style={style}
      ref={(node) => {
        if (node) cells.set(key, node);
        else cells.delete(key);
      }}
    >
      {number ? (
        entry.line
      ) : actions ? (
        showActions ? (
          <RowActionsRenderer entry={entry} commands={commands} />
        ) : null
      ) : (
        (plain ?? (
          <CellRenderer
            key={uuid}
            initiallyInteractive={interactive === uuid}
            entry={entry}
            field={field}
            element={value}
            active={isActive}
            editorRevision={isActive ? editorRevision : undefined}
            editing={editing}
            commands={commands}
          />
        ))
      )}
    </div>
  );
});

const BodyRow = React.memo(function BodyRow({
  entry,
  top,
  height,
  rowIndex,
  documentIndex,
  columns,
  commands,
  active,
  editorRevision,
  focusedColumn,
  foundColumn,
  editing,
  linkFields,
  cells,
  cellEvents,
  colors,
}: CellContext & {
  top: number;
  height: number;
  rowIndex: number;
  documentIndex: number;
  columns: VisibleColumn[];
  active?: string;
  focusedColumn?: string;
  foundColumn?: string;
}) {
  const [hovered, setHovered] = useState<string>();
  const interactive = hovered === entry.doc.uuid;
  const activate = interactive ? undefined : () => setHovered(entry.doc.uuid);
  const geometry: React.CSSProperties & {
    '--row-top': string;
    '--row-height': string;
  } = {
    top,
    height,
    '--row-top': top + 'px',
    '--row-height': height + 'px',
  };
  return (
    // Grid cells own roving focus. Focusing any cell also mounts its row actions.
    // eslint-disable-next-line jsx-a11y/interactive-supports-focus
    <div
      role="row"
      onMouseEnter={activate}
      data-testid={TEST_IDS.row}
      data-loaded-search-table-row
      data-id={entry.doc.uuid}
      data-document-index={documentIndex}
      aria-rowindex={rowIndex}
      className="table-view-row"
      style={geometry}
    >
      {columns.map((column) => (
        <BodyCell
          key={column.field.id}
          column={column}
          entry={entry}
          commands={commands}
          cells={cells}
          colors={colors}
          cellEvents={cellEvents}
          isActive={active === column.field.id}
          editing={editing}
          linkFields={linkFields}
          editorRevision={
            active === column.field.id ? editorRevision : undefined
          }
          focused={focusedColumn === column.field.id}
          found={
            foundColumn && foundColumn === column.field.id ? true : undefined
          }
          showActions={
            column.field.kind === 'actions' &&
            (interactive || focusedColumn !== undefined)
          }
        />
      ))}
    </div>
  );
});

// Allocate from the last committed window. A document keeps its slot across
// footer insertions, range jumps and focus changes for as long as it is mounted.
function useRowSlots(ids: string[]) {
  const previous = useRef(new Map<string, number>());
  const slots = new Map<string, number>();
  for (const id of ids) {
    const slot = previous.current.get(id);
    if (slot !== undefined) slots.set(id, slot);
  }
  const used = new Set(slots.values());
  // Inserting a recycled node ahead of an editor can make React move the
  // editor itself and lose native input focus. Reuse only after survivors.
  const old = new Set(previous.current.values());
  let remaining = slots.size;
  let next = 0;
  let fresh = 0;
  for (const id of ids) {
    if (slots.has(id)) {
      remaining--;
      continue;
    }
    if (remaining) {
      while (old.has(fresh)) fresh++;
      used.add(fresh);
      slots.set(id, fresh++);
      continue;
    }
    while (used.has(next)) next++;
    slots.set(id, next++);
  }
  useLayoutEffect(() => {
    previous.current = slots;
  }, [slots]);
  return slots;
}

function DocumentTableView(props: DocumentTableViewProps) {
  'use no memo';
  const { timezone } = DocumentList.useBSONDisplayOptions();
  const { snapshot, commands } = useDocumentTable({
    ...props,
    isEditable: props.isEditable && !props.isTimeSeries,
  });
  const { entries, fields: allFields, active } = snapshot;
  const {
    columnWidths,
    onColumnWidthChange,
    onUpdateQuery,
    getFilter,
    table: { path, types },
  } = props;
  const pathId = JSON.stringify(path);
  const [orders, setOrders] = useTabState('columnOrder', EMPTY_PATH_ORDERS);
  const [localPins, setLocalPins] = useState<
    Record<string, (string | number)[]>
  >({});
  const setPathPins = useCallback(
    (keys: (string | number)[]) =>
      setLocalPins((current) => ({ ...current, [pathId]: keys })),
    [pathId]
  );
  const hasLayout = props.onlyChosen !== undefined && !path.length;
  const setPins = props.onPinnedColumnsChange ?? setPathPins;
  const changePins = useCallback(
    (keys: (string | number)[]) => {
      if (!hasLayout || keys.length <= MAX_CHOSEN_FIELDS) setPins(keys);
    },
    [hasLayout, setPins]
  );
  const pinning = useColumnPinning({
    pinned: props.pinnedColumns ?? localPins[pathId],
    onChange: changePins,
    path,
  });
  const chosen = useMemo(() => new Set(pinning.left), [pinning.left]);
  const only = hasLayout && props.onlyChosen;
  const found = props.found;
  const foundKey =
    found && path.every((part, index) => found.path[index] === part)
      ? found.path[path.length]
      : undefined;
  const fields = useMemo(() => {
    if (!only || active || entries.some((entry) => entry.kind === 'footer')) {
      return allFields;
    }
    return allFields.filter(
      (field) =>
        field.kind !== 'field' ||
        chosen.has(field.key) ||
        field.key === foundKey
    );
  }, [active, allFields, chosen, entries, foundKey, only]);
  const noChosenFields =
    only &&
    !allFields.some((field) => field.kind === 'field' && chosen.has(field.key));
  const box = useRef<HTMLDivElement>(null);
  const linkFields = useContext(CollectionLinkFieldsContext);
  const linkMenu = useContext(CollectionLinkMenuContext);
  const {
    width,
    height,
    observeElementOffset,
    onScroll,
    direction,
    syncOffset,
  } = useGridViewport(box);
  const rowHeight = props.compactDocuments ? 26 : 28;
  const [cells] = useState(() => new Map<string, HTMLDivElement>());
  const [core] = useState(() => getCoreRowModel<Entry>());
  const data = useMemo(() => Array.from(entries), [entries]);
  const columns = useMemo(
    () =>
      fields.map((field): ColumnDef<Entry> => ({
        id: field.id,
        size:
          field.kind === 'number'
            ? NUMBER_WIDTH
            : field.kind === 'actions'
              ? ACTION_WIDTH
              : DEFAULT_WIDTH,
        minSize: field.kind === 'number' ? NUMBER_WIDTH : MIN_WIDTH,
        enableResizing: field.kind === 'field',
      })),
    [fields]
  );
  const persistedWidths = columnWidths ?? EMPTY_COLUMN_WIDTHS;
  const sizing = useMemo(() => {
    const result: ColumnSizingState = {};
    for (const field of fields) {
      const value = persistedWidths[String(field.key)];
      if (field.kind === 'field' && typeof value === 'number')
        result[field.id] = Math.max(MIN_WIDTH, value);
    }
    return result;
  }, [fields, persistedWidths]);
  const byId = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);
  const pins = useMemo(() => {
    const left: string[] = [];
    const right: string[] = [];
    const keys = new Map<string | number, Field>();
    // Drop only the visual pins that would cover the center. Keep tab preferences intact.
    let space = width - NUMBER_WIDTH - ACTION_WIDTH - MIN_CENTER_WIDTH;
    function pin(field: Field) {
      const size = sizing[field.id] ?? DEFAULT_WIDTH;
      if (space < size) return false;
      left.push(field.id);
      space -= size;
      return true;
    }
    for (const f of fields) {
      if (f.kind === 'number') left.unshift(f.id);
      if (f.kind === 'actions') right.push(f.id);
      if (f.kind === 'parentId') pin(f);
      if (f.kind === 'field') keys.set(f.key, f);
    }
    for (const key of pinning.left) {
      const field = keys.get(key);
      if (field && !pin(field) && hasLayout) break;
    }
    return { left, right };
  }, [width, fields, sizing, pinning.left, hasLayout]);
  const storedOrder = (orders ?? EMPTY_PATH_ORDERS)[pathId] ?? EMPTY_ORDER;
  const columnOrder = useMemo(() => {
    if (!hasLayout) return storedOrder;
    const frozen = new Set(pins.left);
    const byKey = new Map(
      fields
        .filter((field) => field.kind === 'field')
        .map((field) => [field.key, field.id])
    );
    const first = pinning.left.flatMap((key) => {
      const id = byKey.get(key);
      return id && !frozen.has(id) ? [id] : [];
    });
    if (!first.length) return storedOrder;
    const firstIds = new Set(first);
    return [...first, ...storedOrder.filter((id) => !firstIds.has(id))];
  }, [fields, hasLayout, pinning.left, pins.left, storedOrder]);
  const dragged = useRef<Field>();
  const resizeInfo = useRef<ColumnSizingInfoState>();
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: core,
    getRowId: (entry) => entry.kind + ':' + entry.doc.uuid,
    state: {
      columnPinning: pins,
      columnSizing: sizing,
      columnOrder,
    },
    onColumnOrderChange: (updater) =>
      setOrders((current) => ({
        ...current,
        [pathId]: functionalUpdate(updater, current[pathId] ?? EMPTY_ORDER),
      })),
    columnResizeMode: 'onEnd',
    // The resize handler computes the final widths inside this updater,
    // immediately before invoking the controlled sizing callback.
    onColumnSizingInfoChange: (updater) => {
      resizeInfo.current = functionalUpdate(
        updater,
        resizeInfo.current ?? table.initialState.columnSizingInfo
      );
    },
    onColumnSizingChange: (updater) => {
      const next = functionalUpdate(updater, sizing);
      const changed: [string, number][] = [];
      for (const [id, value] of Object.entries(next)) {
        const field = byId.get(id);
        if (field && sizing[id] !== value)
          changed.push([String(field.key), Math.max(MIN_WIDTH, value)]);
      }
      if (changed.length) onColumnWidthChange(Object.fromEntries(changed));
    },
  });
  const rows = table.getRowModel().rows;
  const left = table.getLeftLeafColumns();
  const center = table.getCenterLeafColumns();
  const right = table.getRightLeafColumns();
  const leftWidth = table.getLeftTotalSize();
  const rightWidth = table.getRightTotalSize();
  const centerWidth = Math.max(0, width - leftWidth - rightWidth);
  const centerHeight = Math.max(0, height - HEADER_HEIGHT);
  const visualFields = useMemo(
    () =>
      [...left, ...center, ...right].flatMap((col) => byId.get(col.id) ?? []),
    [left, center, right, byId]
  );
  const getCountItem = useContext(DocumentList.FieldValueCountContext);
  useLayoutEffect(() => {
    const grid = box.current;
    if (!grid || (!linkMenu && !onUpdateQuery && !getCountItem)) return;
    const ref = createContextMenuRef((event) => {
      if (!(event.target instanceof HTMLElement)) return [];
      const cell = event.target.closest<HTMLElement>('[role="gridcell"]');
      const row = event.target.closest('[role="row"]');
      const entry =
        rows[Number(row?.getAttribute('aria-rowindex')) - 2]?.original;
      if (entry?.kind !== 'document') return [];
      const column =
        visualFields[Number(cell?.getAttribute('aria-colindex')) - 1];
      const element =
        column &&
        active?.uuid !== entry.doc.uuid &&
        !entry.doc.editing &&
        commands.value({ uuid: entry.doc.uuid, columnId: column.id });
      const queryItems =
        element && onUpdateQuery
          ? DocumentList.fieldQueryMenuItems(
              element,
              getFilter?.(),
              onUpdateQuery
            )
          : [];
      const countItem = element && getCountItem?.(element, cell ?? undefined);
      if (countItem) queryItems.push(countItem);
      const linkItems = [
        ...(element ? (linkMenu?.fieldItems(element) ?? []) : []),
        ...(linkMenu?.documentItems(entry.doc) ?? []),
      ];
      return [
        ...(queryItems.length
          ? [{ telemetryLabel: 'Element Field', items: queryItems }]
          : []),
        ...(linkItems.length
          ? [{ telemetryLabel: 'Collection links', items: linkItems }]
          : []),
      ];
    });
    ref(grid);
    return () => ref(null);
  }, [
    active,
    commands,
    getFilter,
    getCountItem,
    linkMenu,
    onUpdateQuery,
    rows,
    visualFields,
  ]);
  const moveField = useCallback(
    (source: Field, target: Field) => {
      if (
        source.kind !== 'field' ||
        target.kind !== 'field' ||
        source.id === target.id
      )
        return;
      if (
        hasLayout ? pinning.isPinned(target.key) : pins.left.includes(target.id)
      ) {
        changePins(move(pinning.left, source.key, target.key));
      } else {
        if (
          hasLayout
            ? pinning.isPinned(source.key)
            : pins.left.includes(source.id)
        ) {
          pinning.unpin(source.key);
        }
        table.setColumnOrder(
          move(
            visualFields.map((field) => field.id),
            source.id,
            target.id
          )
        );
      }
    },
    [changePins, hasLayout, pinning, pins.left, table, visualFields]
  );

  // Column identity and geometry stay stable across changes to the visible slice.
  const layout = useMemo(() => {
    let offset = leftWidth;
    const start: VisibleColumn[] = [];
    const middle: VisibleColumn[] = [];
    const end: VisibleColumn[] = [];
    const add = (
      list: VisibleColumn[],
      id: string,
      style: VisibleColumn['style']
    ) => {
      const field = byId.get(id);
      if (field)
        list.push({
          field,
          index: start.length + middle.length + end.length,
          headerStyle: style,
          style:
            list === middle
              ? {
                  ...style,
                  position: 'fixed',
                  top: 'var(--row-top)',
                  height: 'var(--row-height)',
                }
              : { ...style, position: 'absolute' },
        });
    };
    for (const col of left)
      add(start, col.id, {
        position: 'sticky',
        left: col.getStart('left'),
        width: sizing[col.id] ?? col.getSize(),
        zIndex: 2,
      });
    for (const col of center) {
      const width = sizing[col.id] ?? col.getSize();
      add(middle, col.id, { position: 'absolute', left: offset, width });
      offset += width;
    }
    for (const col of right)
      add(end, col.id, {
        position: 'sticky',
        right: col.getAfter('right'),
        width: col.getSize(),
        marginLeft: 'auto',
        zIndex: 2,
      });
    return { start, middle, end };
  }, [byId, center, left, leftWidth, right, sizing]);
  const rowInfo = useMemo(() => {
    const indices = new Map<string, number>();
    const footers: number[] = [];
    const offsets: number[] = [];
    const documents: number[] = [];
    let offset = 0;
    entries.forEach((entry, index) => {
      offsets.push(offset);
      if (entry.kind === 'document') {
        documents[index] = indices.size;
        indices.set(entry.doc.uuid, index);
        offset += rowHeight;
      } else {
        // Footer components own pending requests and errors even while offscreen.
        footers.push(index - 1, index);
        offset += FOOTER_HEIGHT;
      }
    });
    return { indices, footers, offsets, documents, rows };
  }, [entries, rowHeight, rows]);
  const viewport = useMemo<Viewport>(
    () => ({
      cell: (address) => cells.get(cellKey(address)),
      reveal: ({ uuid, columnId }, axis) => {
        const node = box.current;
        const index = rowInfo.indices.get(uuid);
        if (!node || index === undefined) return;
        if (axis !== 'horizontal')
          node.scrollTop = revealOffset(
            node.scrollTop,
            centerHeight,
            rowInfo.offsets[index],
            rowHeight
          );
        const col = center.find((c) => c.id === columnId);
        if (col)
          node.scrollLeft = revealOffset(
            node.scrollLeft,
            centerWidth,
            col.getStart('center'),
            col.getSize()
          );
      },
    }),
    [cells, rowInfo, rowHeight, center, centerWidth, centerHeight]
  );
  const foundColumn = found
    ? (visualFields.find(
        (field) => field.kind === 'field' && field.key === foundKey
      )?.id ?? visualFields.find((field) => field.kind === 'number')?.id)
    : undefined;
  const orderedModel = useMemo(
    () => ({ snapshot: { ...snapshot, fields: visualFields }, commands }),
    [snapshot, visualFields, commands]
  );
  const keyboard = useTableKeyboard(orderedModel, viewport);
  const pending = keyboard.pending;
  const rowRange = useMemo(
    () =>
      keepMounted([
        ...rowInfo.footers,
        active ? rowInfo.indices.get(active.uuid) : undefined,
        pending ? rowInfo.indices.get(pending.uuid) : undefined,
      ]),
    [rowInfo, active, pending]
  );
  const colRange = useMemo(
    () => columnRange(layout.middle, centerWidth, direction),
    [layout.middle, centerWidth, direction]
  );
  const vertical = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    overscan: 10,
    estimateSize: (index) =>
      rows[index].original.kind === 'footer' ? FOOTER_HEIGHT : rowHeight,
    // Virtual invalidates cached estimates when the key function changes.
    getItemKey: useCallback(
      (index: number) => rowInfo.rows[index].id,
      [rowInfo]
    ),
    observeElementOffset,
    observeElementRect: useCenterRect(centerWidth, centerHeight),
    rangeExtractor: rowRange,
  });
  const horizontal = useVirtualizer({
    horizontal: true,
    count: center.length,
    getScrollElement: () => box.current,
    overscan: 1,
    rangeExtractor: colRange,
    estimateSize: (index) => layout.middle[index].style.width,
    getItemKey: useCallback(
      (index: number) => layout.middle[index].field.id,
      [layout.middle]
    ),
    observeElementOffset,
    observeElementRect: useCenterRect(centerWidth, centerHeight),
  });
  const lastReveal = useRef<{ sequence: number; columnId: string }>();
  useLayoutEffect(() => {
    if (!found || !foundColumn) {
      lastReveal.current = undefined;
      return;
    }
    if (
      lastReveal.current?.sequence === found.sequence &&
      lastReveal.current.columnId === foundColumn
    )
      return;
    const node = box.current;
    if (!node || !width || !height) return;
    viewport.reveal({ uuid: found.uuid, columnId: foundColumn });
    syncOffset(node, false);
    lastReveal.current = { sequence: found.sequence, columnId: foundColumn };
  }, [found, foundColumn, viewport, syncOffset, width, height]);
  const visible = horizontal.getVirtualItems();
  // Add focus targets only outside the overscan range. Changing the range
  // extractor for every arrow would recreate the columns of every row.
  function outsideRange(columnId?: string) {
    if (!columnId) return -1;
    const index = center.findIndex((col) => col.id === columnId);
    return visible.some((item) => item.index === index) ? -1 : index;
  }
  const activeExtra = outsideRange(active?.columnId);
  const pendingExtra = outsideRange(pending?.columnId);
  const mounted = useMemo(() => {
    const indices = visible.map((item) => item.index);
    if (activeExtra >= 0) indices.push(activeExtra);
    if (pendingExtra >= 0 && pendingExtra !== activeExtra)
      indices.push(pendingExtra);
    if (activeExtra >= 0 || pendingExtra >= 0) indices.sort((a, b) => a - b);
    return [
      ...layout.start,
      ...indices.map((i) => layout.middle[i]),
      ...layout.end,
    ];
  }, [layout, visible, activeExtra, pendingExtra]);
  const headers = table.getFlatHeaders();
  const { ns, pathChanged } = props;
  const breadcrumb = useMemo(
    () => (
      <BreadcrumbComponent
        collection={mongodbns(ns).collection}
        path={path}
        types={types}
        pathChanged={(next, nextTypes) => {
          commands.finish();
          pathChanged(next, nextTypes);
        }}
      />
    ),
    [ns, path, types, commands, pathChanged]
  );
  const headerRow = useMemo(
    () => (
      <div
        role="row"
        aria-rowindex={1}
        className="table-view-head"
        style={{ height: HEADER_HEIGHT }}
      >
        {mounted.map(({ field, index, headerStyle: style }) => {
          const header = headers[index];
          const canResize = header.column.getCanResize();
          const resize = (size: number) =>
            table.setColumnSizing((previous) => ({
              ...previous,
              [field.id]: size,
            }));
          return (
            <div
              key={field.id}
              role="columnheader"
              tabIndex={-1}
              aria-colindex={index + 1}
              style={style}
              data-field={fieldKey(field)}
              aria-keyshortcuts={
                field.kind === 'field' ? 'Enter Space F2' : undefined
              }
              draggable={field.kind === 'field'}
              onDragStart={(event) => {
                if (field.kind !== 'field') return;
                dragged.current = field;
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => {
                dragged.current = undefined;
              }}
              onDragOver={(event) => {
                if (dragged.current && field.kind === 'field')
                  event.preventDefault();
              }}
              onDrop={(event) => {
                if (!dragged.current) return;
                event.preventDefault();
                moveField(dragged.current, field);
                dragged.current = undefined;
              }}
              onDoubleClick={(event) => {
                if (
                  canResize &&
                  box.current &&
                  event.target instanceof HTMLElement &&
                  event.target.closest('[role="separator"]')
                ) {
                  resize(autoSize(event.currentTarget, box.current, index));
                }
              }}
              onKeyDown={(event) => {
                if (field.kind !== 'field') return;
                const headerNode = event.currentTarget;
                if (event.target !== headerNode) {
                  if (event.key === 'Escape')
                    headerNode.focus({ preventScroll: true });
                  return;
                }
                if (
                  event.key === 'Enter' ||
                  event.key === ' ' ||
                  event.key === 'F2'
                ) {
                  event.preventDefault();
                  const button = headerNode.querySelector('button');
                  if (event.key === 'F2')
                    button?.focus({ preventScroll: true });
                  else button?.click();
                  return;
                }
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')
                  return;
                const direction = event.key === 'ArrowLeft' ? -1 : 1;
                if (event.altKey && canResize) {
                  resize(header.getSize() + direction);
                } else if (event.shiftKey || event.ctrlKey || event.metaKey) {
                  const neighbor = visualFields[index + direction];
                  if (neighbor) moveField(field, neighbor);
                } else return;
                event.preventDefault();
                event.stopPropagation();
              }}
              aria-label={
                field.kind === 'number'
                  ? 'Row'
                  : field.kind === 'actions'
                    ? 'Actions'
                    : undefined
              }
            >
              <HeaderComponent
                field={field}
                pinning={pinning}
                pinLimit={hasLayout && pinning.left.length >= MAX_CHOSEN_FIELDS}
                pinTabIndex={-1}
                onResizeStart={
                  canResize
                    ? (event) => {
                        event.preventDefault();
                        header.getResizeHandler()(event);
                      }
                    : undefined
                }
              />
            </div>
          );
        })}
      </div>
    ),
    [hasLayout, headers, mounted, moveField, pinning, table, visualFields]
  );
  const items = vertical.getVirtualItems();
  const slots = useRowSlots(items.map((item) => rows[item.index].id));
  const total = leftWidth + horizontal.getTotalSize() + rightWidth;
  const footerWidth = fields.some((f) => f.kind === 'placeholder')
    ? width
    : Math.min(width, total - rightWidth);
  return (
    <div
      data-testid="document-list"
      className={cx(
        'document-table-view-container',
        props.compactDocuments && 'document-table-view-container-compact',
        props.darkMode && 'document-table-view-container-darkmode'
      )}
    >
      <div className={cx('table-view-wrapper', props.className)}>
        {breadcrumb}
        {noChosenFields && (
          <div>None of the chosen fields are on this page</div>
        )}
        <div
          ref={box}
          {...keyboard.gridProps}
          onScroll={onScroll}
          onPointerOver={(event) => showNumberDateTitle(event.target, timezone)}
          role="grid"
          aria-label="Documents"
          aria-rowcount={rows.length + 1}
          aria-colcount={visualFields.length}
          className="table-view-grid"
          data-testid={TEST_IDS.grid}
          style={{ fontFamily: fontFamilies.code }}
        >
          <div
            className="table-view-content"
            style={{
              width: total,
              height: HEADER_HEIGHT + vertical.getTotalSize(),
            }}
          >
            {headerRow}
            <div
              className="table-view-pane"
              style={{ width, marginTop: -HEADER_HEIGHT }}
            >
              {items.map((item) => {
                const row = rows[item.index];
                const entry = row.original;
                const top = HEADER_HEIGHT + item.start;
                const rowIndex = item.index + 2;
                if (entry.kind === 'footer')
                  return (
                    <div
                      role="row"
                      key={row.id}
                      data-footer-index={rowInfo.documents[item.index - 1]}
                      aria-rowindex={rowIndex}
                      className="table-view-row"
                      style={{ top, height: item.size }}
                    >
                      <div
                        role="gridcell"
                        aria-colspan={visualFields.length}
                        aria-colindex={1}
                        className="table-view-footer"
                        style={{ width: footerWidth }}
                      >
                        <FullWidthCellRenderer
                          entry={entry}
                          commands={commands}
                        />
                      </div>
                    </div>
                  );
                const next = entries[item.index + 1];
                return (
                  <BodyRow
                    key={slots.get(row.id)}
                    entry={entry}
                    top={top}
                    height={item.size}
                    rowIndex={rowIndex}
                    documentIndex={rowInfo.documents[item.index]}
                    columns={mounted}
                    commands={commands}
                    linkFields={linkFields}
                    cells={cells}
                    active={
                      active?.uuid === entry.doc.uuid
                        ? active.columnId
                        : undefined
                    }
                    editing={next?.kind === 'footer' && next.mode === 'editing'}
                    focusedColumn={
                      keyboard.focused?.uuid === entry.doc.uuid
                        ? keyboard.focused.columnId
                        : undefined
                    }
                    editorRevision={
                      active?.uuid === entry.doc.uuid
                        ? snapshot.editorRevision
                        : undefined
                    }
                    colors={props.darkMode ? darkColors : lightColors}
                    cellEvents={keyboard.cellEvents}
                    foundColumn={
                      found && found.uuid === entry.doc.uuid
                        ? foundColumn
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default withPreferences(withDarkMode(DocumentTableView), [
  'compactDocuments',
]);
