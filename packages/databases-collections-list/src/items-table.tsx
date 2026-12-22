import React, { useCallback, useMemo } from 'react';
import type {
  LeafyGreenTableCell,
  LGColumnDef,
  HeaderGroup,
  GroupedItemAction,
  LeafyGreenTableRow,
  LeafyGreenVirtualItem,
  LGTableDataType,
  CellContext,
  LeafyGreenVirtualTable,
  LeafyGreenTable,
  SortingState,
} from '@mongodb-js/compass-components';
import {
  css,
  cx,
  spacing,
  WorkspaceContainer,
  Button,
  Icon,
  Breadcrumbs,
  Table,
  TableHead,
  TableBody,
  useLeafyGreenVirtualTable,
  HeaderRow,
  HeaderCell,
  flexRender,
  ExpandedContent,
  Row,
  Cell,
  ItemActionGroup,
  useLeafyGreenTable,
  SpinLoader,
} from '@mongodb-js/compass-components';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import { useConnectionInfo } from '@mongodb-js/compass-connections/provider';
import toNS from '@mongodb-js/mongodb-ns';
import { getConnectionTitle } from '@mongodb-js/connection-info';
import {
  useOpenWorkspace,
  useTabState,
} from '@mongodb-js/compass-workspaces/provider';
import { usePreferences } from '@mongodb-js/compass-preferences-model/provider';
import {
  buildChartsUrl,
  buildMonitoringUrl,
} from '@mongodb-js/atlas-service/provider';

type Item = {
  _id: string;
  name: string;
  inferred_from_privileges?: boolean;
};

export const createButtonStyles = css({
  whiteSpace: 'nowrap',
});

type ItemsTableProps<T extends Item> = {
  'data-testid'?: string;
  virtual?: boolean;
  onItemsInView?: (ids: string[]) => void;
  namespace?: string;
  itemType: 'collection' | 'database';
  columns: LGColumnDef<T>[];
  rowComponent: React.ComponentType<ItemRowProps<T>>;
  items: T[];
  onItemClick: (id: string) => void;
  onDeleteItemClick?: (id: string) => void;
  onCreateItemClick?: () => void;
  onRefreshClick?: () => void;
  isRefreshing?: boolean;
  renderLoadSampleDataBanner?: () => React.ReactNode;
};

const controlsContainerStyles = css({
  paddingTop: spacing[200],
  paddingRight: spacing[400],
  paddingBottom: spacing[400],
  paddingLeft: spacing[400],

  display: 'grid',
  gridTemplate: '1fr / 100%',
  gap: spacing[200],
});

const controlRowStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const controlStyles = css({
  flex: 'none',
});

const spinnerStyles = css({
  display: 'flex',
});

const breadcrumbContainerStyles = css({
  display: 'flex',
  minWidth: 0,
  paddingTop: spacing[200],
  paddingBottom: spacing[200],
});

const pushRightStyles = css({
  marginLeft: 'auto',
});

const EMPTY_SORTING: SortingState = [];

const bannerRowStyles = css({
  paddingTop: spacing[200],
});

const TableControls: React.FunctionComponent<{
  namespace?: string;
  itemType: string;
  onCreateItemClick?: () => void;
  onRefreshClick?: () => void;
  isRefreshing?: boolean;
  renderLoadSampleDataBanner?: () => React.ReactNode;
}> = ({
  namespace,
  itemType,
  onCreateItemClick,
  onRefreshClick,
  isRefreshing = false,
  renderLoadSampleDataBanner,
}) => {
  const connectionInfo = useConnectionInfo();
  const connectionTitle = getConnectionTitle(connectionInfo);
  const {
    openDatabasesWorkspace,
    openCollectionsWorkspace,
    openShellWorkspace,
  } = useOpenWorkspace();
  const track = useTelemetry();
  const { enableShell: showOpenShellButton } = usePreferences(['enableShell']);

  const breadcrumbs = useMemo(() => {
    const { database } = toNS(namespace ?? '');
    const items = [
      {
        name: connectionTitle,
        onClick: () => {
          openDatabasesWorkspace(connectionInfo.id);
        },
      },
    ];

    if (database) {
      items.push({
        name: database,
        onClick: () => {
          openCollectionsWorkspace(connectionInfo.id, database);
        },
      });
    }

    return items;
  }, [
    connectionInfo.id,
    connectionTitle,
    namespace,
    openCollectionsWorkspace,
    openDatabasesWorkspace,
  ]);

  const banner = renderLoadSampleDataBanner?.();

  return (
    <div className={controlsContainerStyles}>
      <div className={controlRowStyles}>
        <div className={breadcrumbContainerStyles}>
          <Breadcrumbs items={breadcrumbs}></Breadcrumbs>
        </div>

        <div className={cx(controlRowStyles, controlStyles, pushRightStyles)}>
          {showOpenShellButton && (
            <Button
              size="small"
              onClick={() => {
                openShellWorkspace(
                  connectionInfo.id,
                  namespace
                    ? { initialEvaluate: `use(${JSON.stringify(namespace)})` }
                    : undefined
                );
                track(
                  'Open Shell',
                  { entrypoint: `${itemType}s` },
                  connectionInfo
                );
              }}
              leftGlyph={<Icon glyph="Shell"></Icon>}
            >
              Open MongoDB shell
            </Button>
          )}
          {connectionInfo.atlasMetadata && (
            <Button
              data-testid={`${itemType}-header-view-monitoring`}
              size="small"
              href={buildMonitoringUrl(connectionInfo.atlasMetadata)}
              target="_blank"
              rel="noopener noreferrer"
              leftGlyph={<Icon glyph="TimeSeries" />}
            >
              View monitoring
            </Button>
          )}
          {connectionInfo.atlasMetadata && (
            <Button
              data-testid={`${itemType}-header-visualize-your-data`}
              size="small"
              href={buildChartsUrl(connectionInfo.atlasMetadata, namespace)}
              target="_self"
              rel="noopener noreferrer"
              leftGlyph={<Icon glyph="Charts" />}
            >
              Visualize your data
            </Button>
          )}

          {onCreateItemClick && (
            <div className={controlStyles} data-testid="create-controls">
              <Button
                variant="primary"
                leftGlyph={<Icon role="presentation" glyph="Plus" />}
                onClick={onCreateItemClick}
                className={createButtonStyles}
                size="small"
              >
                {`Create ${itemType}`}
              </Button>
            </div>
          )}

          {onRefreshClick && (
            <div className={controlStyles} data-testid="refresh-controls">
              <Button
                variant="default"
                leftGlyph={
                  isRefreshing ? (
                    <div className={spinnerStyles}>
                      <SpinLoader title={`Refreshing ${itemType}s`} />
                    </div>
                  ) : (
                    <Icon role="presentation" glyph="Refresh" />
                  )
                }
                onClick={onRefreshClick}
                disabled={isRefreshing}
                size="small"
              >
                Refresh
              </Button>
            </div>
          )}
        </div>
      </div>
      {banner && <div className={bannerRowStyles}>{banner}</div>}
    </div>
  );
};

const itemsTableContainerStyles = css({
  width: '100%',
  height: '100%',
});

const virtualScrollingContainerHeight = css({
  width: '100%',
  height: '100%',
  padding: `0 ${spacing[400]}px`,
});

const actionsCellClassName = 'item-actions-cell';

// When row is hovered, we show the delete button
const rowStyles = css({
  ':hover': {
    [`.${actionsCellClassName}`]: {
      button: {
        opacity: 1,
      },
    },
  },
});

// When row is not hovered, we hide the delete button
const actionsCellStyles = css({
  button: {
    opacity: 0,
    '&:focus': {
      opacity: 1,
    },
  },
  '*:has(button)': {
    minWidth: spacing[800],
  },
});

type ItemAction = 'delete';

// Helper: Build actions array based on item state
const buildItemActions = (
  item: Item,
  {
    readOnly,
    hasDeleteHandler,
  }: { readOnly: boolean; hasDeleteHandler: boolean }
): GroupedItemAction<ItemAction>[] => {
  const actions: GroupedItemAction<ItemAction>[] = [];
  if (!readOnly && hasDeleteHandler && !item.inferred_from_privileges) {
    actions.push({
      action: 'delete',
      label: `Delete ${item.name}`,
      tooltip: `Delete ${item.name}`,
      icon: 'Trash',
    });
  }

  return actions;
};

type ItemActionsProps = {
  item: Item;
  onDeleteItemClick?: (name: string) => void;
};

const ItemActions: React.FunctionComponent<ItemActionsProps> = ({
  item,
  onDeleteItemClick,
}) => {
  const { readOnly } = usePreferences(['readOnly']);
  const itemActions = useMemo(
    () =>
      buildItemActions(item, {
        readOnly,
        hasDeleteHandler: !!onDeleteItemClick,
      }),
    [item, onDeleteItemClick, readOnly]
  );

  const onAction = useCallback(
    (action: ItemAction) => {
      if (action === 'delete') {
        onDeleteItemClick?.(item._id);
      }
    },
    [item, onDeleteItemClick]
  );

  return (
    <ItemActionGroup<ItemAction>
      data-testid="item-actions"
      actions={itemActions}
      onAction={onAction}
    />
  );
};

function calculateColumnsWithActions<T extends Item>(
  columns: LGColumnDef<T>[],
  onDeleteItemClick: ItemsTableProps<T>['onDeleteItemClick']
) {
  if (onDeleteItemClick) {
    return [
      ...columns,
      {
        id: 'actions',
        header: '',
        maxSize: 40,
        cell: (info: CellContext<LGTableDataType<T>, unknown>) => {
          return (
            <ItemActions
              item={info.row.original}
              onDeleteItemClick={onDeleteItemClick}
            />
          );
        },
      },
    ];
  }
  return columns;
}

type RowItem<T> = {
  row: LeafyGreenTableRow<T>;
  virtualRow?: LeafyGreenVirtualItem<T>;
};

type ItemRowProps<T extends Item> = RowItem<T> & {
  dataTestId?: string;
  columns: LGColumnDef<T>[];
  onItemClick: (id: string) => void;
};

function ItemRow<T extends Item>({
  dataTestId,
  row,
  virtualRow,
  onItemClick,
}: ItemRowProps<T>) {
  // TanStack keeps the same row object when only the columns change, so the
  // compiler would cache the cells on `row` and keep the old columns.
  'use no memo';
  return (
    <Row
      className={rowStyles}
      data-testid={`${dataTestId}-row-${row.original.name ?? row.id}`}
      row={row}
      virtualRow={virtualRow}
      onClick={() => onItemClick(row.original._id)}
    >
      {row.getVisibleCells().map((cell: LeafyGreenTableCell<T>) => {
        const isActionsCell = cell.column.id === 'actions';
        return (
          <Cell
            key={cell.id}
            id={cell.id}
            cell={cell}
            className={cx({
              [actionsCellClassName]: isActionsCell,
              [actionsCellStyles]: isActionsCell,
            })}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </Cell>
        );
      })}
    </Row>
  );
}

export function createMemoizedItemRow<T extends Item>() {
  return React.memo(
    ItemRow<T>,
    (previous, next) =>
      previous.row.original === next.row.original &&
      previous.row.id === next.row.id &&
      previous.virtualRow?.index === next.virtualRow?.index &&
      previous.columns === next.columns &&
      previous.onItemClick === next.onItemClick &&
      previous.dataTestId === next.dataTestId
  );
}

const ItemsTableInner = <T extends Item>({
  'data-testid': dataTestId,
  namespace,
  itemType,
  items,
  onItemClick,
  onCreateItemClick,
  onRefreshClick,
  isRefreshing,
  renderLoadSampleDataBanner,
  tableContainerRef,
  table,
  columns,
  rowComponent: ItemRowComponent,
  rowItems,
}: {
  'data-testid'?: string;
  namespace?: string;
  itemType: 'collection' | 'database';
  items: T[];
  onItemClick: (id: string) => void;
  onCreateItemClick?: () => void;
  onRefreshClick?: () => void;
  isRefreshing?: boolean;
  renderLoadSampleDataBanner?: () => React.ReactNode;
  tableContainerRef?: React.RefObject<HTMLDivElement>;
  table: LeafyGreenTable<T> | LeafyGreenVirtualTable<T>;
  columns: LGColumnDef<T>[];
  rowComponent: React.ComponentType<ItemRowProps<T>>;
  rowItems: RowItem<T>[];
}): React.ReactElement => {
  return (
    <div className={itemsTableContainerStyles} data-testid={dataTestId}>
      <WorkspaceContainer
        toolbar={
          <TableControls
            itemType={itemType}
            namespace={namespace}
            onCreateItemClick={onCreateItemClick}
            onRefreshClick={onRefreshClick}
            isRefreshing={isRefreshing}
            renderLoadSampleDataBanner={renderLoadSampleDataBanner}
          ></TableControls>
        }
      >
        <Table
          table={table}
          shouldAlternateRowColor
          ref={tableContainerRef}
          className={virtualScrollingContainerHeight}
          shouldTruncate={false}
          aria-rowcount={items.length}
        >
          <TableHead isSticky>
            {table.getHeaderGroups().map((headerGroup: HeaderGroup<T>) => (
              <HeaderRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  return (
                    <HeaderCell key={header.id} header={header}>
                      {flexRender(
                        header.column.columnDef.header,
                        header.getContext()
                      )}
                    </HeaderCell>
                  );
                })}
              </HeaderRow>
            ))}
          </TableHead>
          <TableBody data-testid={`${dataTestId}-body`}>
            {rowItems.map(({ row, virtualRow }) =>
              row.isExpandedContent ? (
                <ExpandedContent key={row.id} row={row} />
              ) : (
                <ItemRowComponent
                  key={row.id}
                  dataTestId={dataTestId}
                  row={row}
                  virtualRow={virtualRow}
                  columns={columns}
                  onItemClick={onItemClick}
                />
              )
            )}
          </TableBody>
        </Table>
      </WorkspaceContainer>
    </div>
  );
};

function mapVirtualRowItems<T extends Item>(
  table: LeafyGreenVirtualTable<T>
): RowItem<T>[] {
  const virtualItems = table.virtual.getVirtualItems();
  return virtualItems.map((virtualItem) => {
    return {
      row: virtualItem.row,
      virtualRow: virtualItem,
    };
  });
}

export const VirtualItemsTable = <T extends Item>({
  'data-testid': dataTestId,
  namespace,
  itemType,
  columns,
  rowComponent,
  items,
  onItemsInView,
  onItemClick,
  onDeleteItemClick,
  onCreateItemClick,
  onRefreshClick,
  isRefreshing,
  renderLoadSampleDataBanner,
}: ItemsTableProps<T>): React.ReactElement => {
  const tableContainerRef = React.useRef<HTMLDivElement>(null);

  const columnsWithActions = useMemo(() => {
    return calculateColumnsWithActions(columns, onDeleteItemClick);
  }, [columns, onDeleteItemClick]);

  const [sortState, setSortState] = useTabState(
    `${itemType}-list-virtual-items-table`,
    EMPTY_SORTING
  );

  const table = useLeafyGreenVirtualTable<T>({
    containerRef: tableContainerRef,
    data: items,
    columns: columnsWithActions,
    virtualizerOptions: {
      estimateSize: () => 40,
      overscan: 10,
    },
    state: { sorting: sortState },
    onSortingChange: setSortState,
    // These tables are not paginated. Leaving this on makes react-table reset
    // the page index in a queued microtask when sorting or data changes, which
    // can land after the tab is closed and warn about setting state on an
    // unmounted component.
    autoResetPageIndex: false,
  });

  const rowItems = mapVirtualRowItems(table);
  React.useEffect(() => {
    if (!onItemsInView) return;
    // A sort by a statistic needs every value to determine the first row.
    if (sortState.some(({ id }) => id !== 'name' && id !== 'properties')) {
      onItemsInView(items.map((item) => item._id));
      return;
    }
    const range = table.virtual.calculateRange();
    onItemsInView(
      rowItems.flatMap(({ row, virtualRow }) =>
        range &&
        virtualRow &&
        virtualRow.index >= range.startIndex &&
        virtualRow.index <= range.endIndex
          ? [row.original._id]
          : []
      )
    );
  }, [items, onItemsInView, rowItems, sortState, table]);

  return (
    <ItemsTableInner<T>
      data-testid={dataTestId}
      namespace={namespace}
      itemType={itemType}
      items={items}
      onItemClick={onItemClick}
      onCreateItemClick={onCreateItemClick}
      onRefreshClick={onRefreshClick}
      isRefreshing={isRefreshing}
      renderLoadSampleDataBanner={renderLoadSampleDataBanner}
      tableContainerRef={tableContainerRef}
      table={table}
      columns={columnsWithActions}
      rowComponent={rowComponent}
      rowItems={rowItems}
    ></ItemsTableInner>
  );
};

function mapRowItems<T extends Item>(table: LeafyGreenTable<T>): RowItem<T>[] {
  const rows = table.getRowModel().rows;
  return rows.map((row) => {
    return {
      row,
      virtualRow: undefined,
    };
  });
}

export const ItemsTable = <T extends Item>({
  'data-testid': dataTestId,
  namespace,
  itemType,
  columns,
  rowComponent,
  items,
  onItemsInView,
  onItemClick,
  onDeleteItemClick,
  onCreateItemClick,
  onRefreshClick,
  isRefreshing,
  renderLoadSampleDataBanner,
}: ItemsTableProps<T>): React.ReactElement => {
  const columnsWithActions = useMemo(() => {
    return calculateColumnsWithActions(columns, onDeleteItemClick);
  }, [columns, onDeleteItemClick]);

  const [sortState, setSortState] = useTabState(
    `${itemType}-list-virtual-items-table`,
    EMPTY_SORTING
  );

  const table = useLeafyGreenTable<T>({
    data: items,
    columns: columnsWithActions,
    state: { sorting: sortState },
    onSortingChange: setSortState,
    // See the note in VirtualItemsTable above.
    autoResetPageIndex: false,
  });

  const rowItems = mapRowItems(table);
  React.useEffect(() => {
    onItemsInView?.(items.map((item) => item._id));
  }, [items, onItemsInView]);

  return (
    <ItemsTableInner<T>
      data-testid={dataTestId}
      namespace={namespace}
      itemType={itemType}
      items={items}
      onItemClick={onItemClick}
      onCreateItemClick={onCreateItemClick}
      onRefreshClick={onRefreshClick}
      isRefreshing={isRefreshing}
      renderLoadSampleDataBanner={renderLoadSampleDataBanner}
      table={table}
      columns={columnsWithActions}
      rowComponent={rowComponent}
      rowItems={rowItems}
    ></ItemsTableInner>
  );
};
