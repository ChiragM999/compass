import React, {
  useCallback,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';

import {
  Body,
  Button,
  DropdownMenuButton,
  Icon,
  IconButton,
  InteractivePopover,
  palette,
  useDarkMode,
  SpinLoader,
  css,
  cx,
  spacing,
  WarningSummary,
  ErrorSummary,
  Menu,
  MenuItem,
  MenuSeparator,
  fontFamilies,
  SignalPopover,
  useContextMenuGroups,
  Tooltip,
  WorkspaceContainer,
  showConfirmation,
} from '@mongodb-js/compass-components';
import type { MenuAction, Signal } from '@mongodb-js/compass-components';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { useLocalAppRegistry } from '@mongodb-js/compass-app-registry';
import {
  type DocumentCommands,
  useIsVisibleWorkspaceTab,
} from '@mongodb-js/compass-workspaces/provider';
import { QueryBar } from '@mongodb-js/compass-query-bar';
import { useConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import { isFindTimeout, type DocumentView } from '../stores/crud-store';
import {
  compactActionGlyphStyles,
  quietButtonStyles,
} from './crud-toolbar-styles';
import { BulkActionsMenu } from './bulk-actions-menu';
import { AddDataMenu } from './add-data-menu';
import { ViewSwitcher } from './view-switcher';

const crudQueryBarStyles = css({
  width: '100%',
  position: 'relative',
});

const crudToolbarStyles = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: spacing[300],
  padding: spacing[400],
});

const compactToolbarStyles = css({
  gap: spacing[200],
  paddingBlock: spacing[200],
});

const compactCrudBarStyles = css({
  minHeight: 28,
});

const crudBarStyles = css({
  width: '100%',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '4px 8px',
  '--crud-control-hover': palette.gray.light2,
});
const darkCrudBarStyles = css({
  '--crud-control-hover': palette.gray.dark4,
});

const toolbarLeftActionStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 2,
});

const toolbarRightActionStyles = css({
  display: 'flex',
  flex: '1 1 0',
  minWidth: 'min-content',
  justifyContent: 'flex-end',
  alignItems: 'center',
  gap: '0.25em',
  fontSize: 13,
  whiteSpace: 'nowrap',
  [`@container ${WorkspaceContainer.toolbarContainerQueryName} (width < 500px)`]:
    {
      flexBasis: '100%',
    },
});

const pageInfoStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[100],
  flexShrink: 0,
  fontFamily: fontFamilies.default,
  fontSize: 13,
  fontVariantNumeric: 'tabular-nums',
});

const pageButtonStyles = css({
  paddingBlock: 0,
  paddingInline: '6px 0',
  color: 'inherit',
  font: 'inherit',
  cursor: 'pointer',
});

const menuHeadingStyles = css({
  padding: '4px 12px',
  fontSize: 12,
  fontWeight: 600,
  color: palette.gray.dark1,
});
const darkMenuHeadingStyles = css({ color: palette.gray.light1 });

const toolbarControlStyles = css({
  display: 'flex',
  alignItems: 'center',
  flexShrink: 0,
  gap: 2,
});

const viewControlStyles = css({
  marginInlineStart: spacing[150],
});

const loaderContainerStyles = css({
  paddingLeft: spacing[200],
  paddingRight: spacing[200],
});

const countUnavailableTextStyles = css({
  textDecoration: 'underline',
  textDecorationStyle: 'dotted',
  textUnderlineOffset: '3px',
});

type ExportDataOption =
  | 'export-query'
  | 'export-full-collection'
  | 'export-to-language'
  | 'open-elsewhere';
const exportDataActions: MenuAction<ExportDataOption>[] = [
  { action: 'export-query', label: 'Export query results…' },
  { action: 'export-full-collection', label: 'Export the full collection…' },
  { separator: true },
];
const exportToLanguage: MenuAction<ExportDataOption> = {
  action: 'export-to-language',
  label: 'Export query as code…',
};
const openElsewhere: MenuAction<ExportDataOption> = {
  action: 'open-elsewhere',
  label: 'Open query in another connection…',
};
const pageSizes = [25, 50, 75, 100];

const OUTDATED_WARNING = `The content is outdated and no longer in sync
with the current query. Press "Find" again to see the results for
the current query.`;

const collectionScanLight = css({ color: palette.yellow.dark3 });
const collectionScanDark = css({ color: palette.yellow.light2 });
const queryFactsContainerStyles = css({
  flex: '0 1 auto',
  minWidth: 0,
  maxWidth: 210,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
});
const queryFactsStyles = css({
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  fontSize: 13,
  color: 'inherit',
  [`@container ${WorkspaceContainer.toolbarContainerQueryName} (width < 1040px)`]:
    {
      display: 'none',
    },
});
const shortQueryFactsStyles = css({
  display: 'none',
  [`@container ${WorkspaceContainer.toolbarContainerQueryName} (width < 1040px)`]:
    {
      display: 'block',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    },
});
const countButtonStyles = css({
  background: 'none',
  border: 0,
  padding: 0,
  color: 'inherit',
  font: 'inherit',
  cursor: 'pointer',
});
const errorActionsStyles = css({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: spacing[200],
  width: '100%',
});

const compactCountFormat = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const exactCountFormat = new Intl.NumberFormat();
const countUnavailableMessage =
  'The count is unavailable. Counting may have failed or exceeded its time limit.';

function CountUnavailable({ onRetry }: { onRetry?: () => void }) {
  const [open, setOpen] = useState(false);
  if (!onRetry) {
    return (
      <Tooltip
        trigger={
          <span
            data-testid="crud-document-count-unavailable"
            className={countUnavailableTextStyles}
          >
            N/A
          </span>
        }
      >
        <Body>{countUnavailableMessage}</Body>
      </Tooltip>
    );
  }
  return (
    <InteractivePopover<HTMLButtonElement>
      open={open}
      setOpen={setOpen}
      trigger={({ ref, onClick, children }) => (
        <>
          <button
            ref={ref}
            type="button"
            aria-label="Document count unavailable"
            aria-expanded={open}
            data-testid="crud-document-count-unavailable"
            className={cx(countUnavailableTextStyles, countButtonStyles)}
            onClick={onClick}
          >
            N/A
          </button>
          {children}
        </>
      )}
    >
      <Body>{countUnavailableMessage}</Body>
      <Button
        size="xsmall"
        onClick={() => {
          setOpen(false);
          onRetry();
        }}
      >
        Count again
      </Button>
    </InteractivePopover>
  );
}

export type CrudToolbarProps = {
  activeDocumentView: DocumentView;
  count?: number;
  end: number;
  error?: Error | null;
  getPage: (page: number) => void;
  insertDataHandler: (openInsertKey: 'insert-document' | 'import-file') => void;
  instanceDescription: string;
  isWritable: boolean;
  isFetching: boolean;
  isMockDataGeneratorEligible?: boolean;
  estimatedCount?: number;
  retryingCount?: boolean;
  onRetryCount?: () => void;
  onStopCount?: () => void;
  onRetryFind?: () => void;
  onExplainFind?: () => void;
  queryTimeMS?: number;
  queryIndex?: string;
  queryCollectionScan?: 'all' | 'some';
  loadingCount: boolean;
  loadingMore?: number;
  onStopLoading: () => void;
  onApplyClicked: () => void;
  onResetClicked: () => void;
  onUpdateButtonClicked: () => void;
  onDeleteButtonClicked: () => void;
  onExpandAllClicked: () => void;
  onCollapseAllClicked: () => void;
  openExportFileDialog: (exportFullCollection?: boolean) => void;
  onOpenExportToLanguage: () => void;
  outdated: boolean;
  page: number;
  readonly: boolean;
  canRunBulk?: boolean;
  bulkWriteBlockedReason?: string;
  refreshDocuments: (onApply?: boolean, refreshStats?: boolean) => void;
  hasUnsavedEdits?: () => boolean;
  resultId: string;
  start: number;
  onSearchLoaded?: () => void;
  viewSwitchHandler: (view: DocumentView) => void;
  fieldsMenu?: React.ReactNode;
  insights?: Signal;
  queryLimit?: number;
  querySkip?: number;
  docsPerPage: number;
  updateMaxDocumentsPerPage: (docsPerPage: number) => void;
};

/**
 * A component of its own, so that showing and hiding the tab doesn't render the
 * whole toolbar
 */
function DocumentCommandsHandler({
  collect,
}: {
  collect: (accept: (commands: DocumentCommands) => void) => void;
}) {
  const registry = useLocalAppRegistry();
  // Documents stay mounted behind other sub-tabs, where commands must not reach
  // them. Being shown again counts as ready, the same as the first mount
  const isVisible = useIsVisibleWorkspaceTab();
  useLayoutEffect(() => {
    if (!isVisible) {
      return;
    }
    registry.on('get-document-commands', collect);
    registry.emit('document-commands-ready');
    return () => {
      registry.removeListener('get-document-commands', collect);
    };
  }, [isVisible, registry, collect]);
  return null;
}

const CrudToolbar: React.FunctionComponent<CrudToolbarProps> = ({
  activeDocumentView,
  count,
  end,
  error,
  getPage,
  insertDataHandler,
  instanceDescription,
  isWritable,
  isFetching,
  isMockDataGeneratorEligible,
  estimatedCount,
  retryingCount,
  onRetryCount,
  onStopCount,
  onRetryFind,
  onExplainFind,
  queryTimeMS,
  queryIndex,
  queryCollectionScan,
  loadingCount,
  loadingMore = 0,
  onStopLoading,
  onApplyClicked,
  onResetClicked,
  onUpdateButtonClicked,
  onDeleteButtonClicked,
  onExpandAllClicked,
  onCollapseAllClicked,
  openExportFileDialog,
  onOpenExportToLanguage,
  outdated,
  page,
  readonly,
  canRunBulk = true,
  bulkWriteBlockedReason,
  refreshDocuments,
  hasUnsavedEdits,
  resultId,
  start,
  viewSwitchHandler,
  onSearchLoaded,
  fieldsMenu,
  insights,
  queryLimit,
  querySkip,
  docsPerPage,
  updateMaxDocumentsPerPage,
}) => {
  const track = useTelemetry();
  const connectionInfoRef = useConnectionInfoRef();
  const compact = usePreference('compactDocuments');
  const darkMode = useDarkMode();
  const timedOut = error && isFindTimeout(error);
  const isImportExportEnabled = usePreference('enableImportExport');

  const [pageOptionsOpen, setPageOptionsOpen] = useState(false);
  const countLabel =
    typeof count === 'number' ? exactCountFormat.format(count) : undefined;
  const remaining =
    typeof count === 'number'
      ? Math.min(loadingMore, count - end)
      : loadingMore;
  const prevButtonDisabled = useMemo(() => page === 0, [page]);
  const nextButtonDisabled = useMemo(
    // If we don't know the count, we can't know if there are more pages.
    () =>
      count === undefined || count === null
        ? false
        : docsPerPage * (page + 1) >= count,
    [count, page, docsPerPage]
  );

  const queryCommands = useRef<DocumentCommands>(null);
  const discardRequest = useRef<AbortController>();
  useLayoutEffect(() => () => discardRequest.current?.abort(), []);
  const runWithDiscardConfirmation = useCallback(
    (run: () => void) => {
      if (discardRequest.current) return;
      if (!hasUnsavedEdits?.()) {
        run();
        return;
      }

      const focused = document.activeElement;
      const request = new AbortController();
      discardRequest.current = request;
      void showConfirmation({
        title: 'Discard unsaved changes?',
        description: 'Loading the documents again drops your edits.',
        buttonText: 'Discard',
        variant: 'danger',
        signal: request.signal,
      }).then(
        (confirmed) => {
          discardRequest.current = undefined;
          if (request.signal.aborted) return;
          if (confirmed) {
            run();
          } else if (focused instanceof HTMLElement) {
            requestAnimationFrame(() => focused.focus({ preventScroll: true }));
          }
        },
        () => {
          discardRequest.current = undefined;
        }
      );
    },
    [hasUnsavedEdits]
  );
  const onClickRefreshDocuments = useCallback(() => {
    runWithDiscardConfirmation(() => {
      track('Query Results Refreshed', {}, connectionInfoRef.current);
      refreshDocuments(false, true);
    });
  }, [runWithDiscardConfirmation, refreshDocuments, track, connectionInfoRef]);
  const collectCommands = useCallback(
    (accept: (commands: DocumentCommands) => void) => {
      accept({
        ...queryCommands.current,
        list: () => viewSwitchHandler('List'),
        json: () => viewSwitchHandler('JSON'),
        table: () => viewSwitchHandler('Table'),
        refresh: onClickRefreshDocuments,
        searchLoaded: onSearchLoaded,
        insert:
          !readonly && isWritable
            ? () => insertDataHandler('insert-document')
            : undefined,
      });
    },
    [
      viewSwitchHandler,
      onSearchLoaded,
      onClickRefreshDocuments,
      readonly,
      isWritable,
      insertDataHandler,
    ]
  );

  const enableExplainPlan = usePreference('enableExplainPlan');
  const shouldDisableBulkOp = useMemo(
    () => !canRunBulk || !!bulkWriteBlockedReason || querySkip || queryLimit,
    [canRunBulk, bulkWriteBlockedReason, querySkip, queryLimit]
  );

  const contextMenuRef = useContextMenuGroups(
    () => [
      {
        telemetryLabel: 'Expand all documents',
        items: [
          {
            label: 'Expand all documents',
            onAction: () => {
              onExpandAllClicked();
            },
          },
          {
            label: 'Collapse all documents',
            onAction: () => {
              onCollapseAllClicked();
            },
          },
          isImportExportEnabled
            ? {
                label: 'Import JSON or CSV file',
                onAction: () => {
                  insertDataHandler('import-file');
                },
              }
            : undefined,
          !readonly
            ? {
                label: 'Insert document...',
                onAction: () => {
                  insertDataHandler('insert-document');
                },
              }
            : undefined,
          ...(isImportExportEnabled
            ? [
                {
                  label: 'Export query results...',
                  onAction: () => {
                    openExportFileDialog(false);
                  },
                },
                {
                  label: 'Export full collection...',
                  onAction: () => {
                    openExportFileDialog(true);
                  },
                },
              ]
            : []),
          ...(!readonly && isWritable && !shouldDisableBulkOp
            ? [
                {
                  label: 'Bulk update',
                  onAction: () => {
                    onUpdateButtonClicked();
                  },
                },
                {
                  label: 'Bulk delete',
                  onAction: () => {
                    onDeleteButtonClicked();
                  },
                },
              ]
            : []),
          {
            label: 'Refresh',
            onAction: () => {
              onClickRefreshDocuments();
            },
          },
        ],
      },
    ],
    [
      isImportExportEnabled,
      readonly,
      isWritable,
      shouldDisableBulkOp,
      onCollapseAllClicked,
      onExpandAllClicked,
      insertDataHandler,
      openExportFileDialog,
      onUpdateButtonClicked,
      onDeleteButtonClicked,
      onClickRefreshDocuments,
    ]
  );

  const collectionScan =
    queryCollectionScan === 'all'
      ? 'whole collection scanned'
      : queryCollectionScan
        ? 'collection scan on some shards'
        : undefined;
  const queryFacts =
    queryTimeMS !== undefined && !error
      ? `${queryTimeMS} ms${collectionScan ? ` · ${collectionScan}` : queryIndex ? ` · index ${queryIndex}` : ''}`
      : undefined;
  const scanColor = darkMode ? collectionScanDark : collectionScanLight;

  return (
    <div
      className={cx(crudToolbarStyles, compact && compactToolbarStyles)}
      ref={contextMenuRef}
    >
      <div className={crudQueryBarStyles}>
        <QueryBar
          commandsRef={queryCommands}
          source="crud"
          compact={compact}
          resultId={resultId}
          buttonLabel="Find"
          onApply={onApplyClicked}
          onReset={onResetClicked}
          guard={runWithDiscardConfirmation}
          showExplainButton={enableExplainPlan}
        />
        {/* After the query bar, which provides some of the commands */}
        <DocumentCommandsHandler collect={collectCommands} />
      </div>

      <div
        className={cx(
          crudBarStyles,
          darkMode && darkCrudBarStyles,
          compact && compactCrudBarStyles
        )}
      >
        <div className={toolbarLeftActionStyles}>
          {!readonly && (
            <AddDataMenu
              insertDataHandler={insertDataHandler}
              isWritable={isWritable}
              instanceDescription={instanceDescription}
              isMockDataGeneratorEligible={isMockDataGeneratorEligible}
            />
          )}
          {!readonly && (
            <BulkActionsMenu
              isWritable={isWritable && !shouldDisableBulkOp}
              disabledTooltip={
                isWritable
                  ? (bulkWriteBlockedReason ??
                    'Remove limit and skip in your query to perform a bulk operation')
                  : instanceDescription
              }
              onUpdate={onUpdateButtonClicked}
              onDelete={onDeleteButtonClicked}
            ></BulkActionsMenu>
          )}
          <DropdownMenuButton<ExportDataOption>
            data-testid="crud-export-collection"
            actions={[
              ...(isImportExportEnabled ? exportDataActions : []),
              exportToLanguage,
              openElsewhere,
            ]}
            onAction={(action) => {
              if (action === 'export-to-language') onOpenExportToLanguage();
              else if (action === 'open-elsewhere')
                queryCommands.current?.elsewhere?.();
              else openExportFileDialog(action === 'export-full-collection');
            }}
            buttonText="Export"
            buttonProps={{
              'aria-label': 'Export',
              className: quietButtonStyles,
              size: 'xsmall',
              leftGlyph: (
                <Icon className={compactActionGlyphStyles} glyph="Export" />
              ),
            }}
            narrowBreakpoint="760px"
          />
          {insights && <SignalPopover signals={insights} />}
        </div>
        <div className={toolbarRightActionStyles}>
          <div
            className={pageInfoStyles}
            data-testid="crud-document-count-display"
          >
            <Menu
              data-testid="crud-page-options"
              open={pageOptionsOpen}
              setOpen={setPageOptionsOpen}
              justify="end"
              trigger={
                <button
                  type="button"
                  data-testid="crud-document-per-page-selector"
                  aria-label={`${start} to ${end}${countLabel ? ` of ${countLabel}` : ''} documents, page options`}
                  title="Page options"
                  className={cx(quietButtonStyles, pageButtonStyles)}
                >
                  {`${start}–${end}`}
                  {countLabel && ` of ${countLabel}`}
                </button>
              }
            >
              <li
                className={cx(
                  menuHeadingStyles,
                  darkMode && darkMenuHeadingStyles
                )}
                role="presentation"
              >
                Documents per page
              </li>
              {pageSizes.map((size) => (
                <MenuItem
                  key={size}
                  data-testid={`crud-page-size-${size}`}
                  active={size === docsPerPage}
                  disabled={isFetching}
                  onClick={() => {
                    setPageOptionsOpen(false);
                    if (size === docsPerPage) return;
                    runWithDiscardConfirmation(() =>
                      updateMaxDocumentsPerPage(size)
                    );
                  }}
                >
                  {size}
                </MenuItem>
              ))}
              <MenuSeparator />
              <MenuItem
                data-testid="crud-expand-all-documents"
                disabled={activeDocumentView === 'Table'}
                onClick={() => {
                  setPageOptionsOpen(false);
                  onExpandAllClicked();
                }}
              >
                Expand all documents
              </MenuItem>
              <MenuItem
                data-testid="crud-collapse-all-documents"
                disabled={activeDocumentView === 'Table'}
                onClick={() => {
                  setPageOptionsOpen(false);
                  onCollapseAllClicked();
                }}
              >
                Collapse all documents
              </MenuItem>
            </Menu>
            {!countLabel && (estimatedCount !== undefined || !loadingCount) && (
              <span>
                {'of '}
                {estimatedCount !== undefined ? (
                  <Tooltip
                    trigger={
                      <span className={countUnavailableTextStyles}>
                        about{' '}
                        {compactCountFormat
                          .format(estimatedCount)
                          .replace(/(\d)([KMBT])$/, '$1 $2')}
                      </span>
                    }
                  >
                    {exactCountFormat.format(estimatedCount)}
                  </Tooltip>
                ) : (
                  <CountUnavailable onRetry={onRetryCount} />
                )}
              </span>
            )}
            {remaining > 0 && <small>(loading {remaining} more)</small>}
          </div>
          {queryFacts && (
            <div className={queryFactsContainerStyles} title={queryFacts}>
              <Body
                className={cx(queryFactsStyles, collectionScan && scanColor)}
              >
                <span aria-hidden>· </span>
                {queryFacts}
              </Body>
              <Body
                className={cx(
                  shortQueryFactsStyles,
                  collectionScan && scanColor
                )}
              >
                <span aria-hidden>· </span>
                {collectionScan
                  ? queryCollectionScan === 'all'
                    ? 'full scan'
                    : 'shard scan'
                  : `${queryTimeMS} ms`}
              </Body>
            </div>
          )}
          <div className={toolbarControlStyles}>
            {remaining > 0 && (
              <Button
                size="xsmall"
                aria-label="Stop loading more documents"
                onClick={onStopLoading}
              >
                Stop
              </Button>
            )}
            {loadingCount && (
              <div className={loaderContainerStyles}>
                <SpinLoader size="12px" title="Fetching document count…" />
              </div>
            )}
            {retryingCount && (
              <Button
                size="xsmall"
                aria-label="Stop counting documents"
                onClick={onStopCount}
              >
                Stop
              </Button>
            )}

            <IconButton
              data-testid="docs-toolbar-prev-page-btn"
              aria-label="Previous Page"
              title="Previous Page"
              onClick={() =>
                runWithDiscardConfirmation(() => getPage(page - 1))
              }
              disabled={prevButtonDisabled}
            >
              <Icon glyph="ChevronLeft" />
            </IconButton>
            <IconButton
              data-testid="docs-toolbar-next-page-btn"
              aria-label="Next Page"
              title="Next Page"
              onClick={() =>
                runWithDiscardConfirmation(() => getPage(page + 1))
              }
              disabled={nextButtonDisabled}
            >
              <Icon glyph="ChevronRight" />
            </IconButton>
            {!loadingCount && !isFetching && (
              <IconButton
                aria-label="Refresh documents"
                title="Refresh documents"
                data-testid="refresh-documents-button"
                onClick={onClickRefreshDocuments}
              >
                <Icon glyph="Refresh" />
              </IconButton>
            )}

            {fieldsMenu}
            <div className={viewControlStyles}>
              <ViewSwitcher
                activeView={activeDocumentView}
                onChange={viewSwitchHandler}
              />
            </div>
          </div>
        </div>
      </div>
      {error && (
        <div className={errorActionsStyles}>
          <ErrorSummary
            data-testid="document-list-error-summary"
            errors={timedOut ? 'Operation exceeded time limit.' : error.message}
          />
          {onRetryFind && (
            <Button
              size="xsmall"
              onClick={() => runWithDiscardConfirmation(onRetryFind)}
            >
              Try again with 5 minutes
            </Button>
          )}
          {onExplainFind && enableExplainPlan && (
            <Button size="xsmall" onClick={onExplainFind}>
              Explain
            </Button>
          )}
        </div>
      )}
      {outdated && !error && (
        <WarningSummary
          data-testid="crud-outdated-message-id"
          warnings={[OUTDATED_WARNING]}
        />
      )}
    </div>
  );
};

export { CrudToolbar };
