import React, { useCallback, useMemo, useLayoutEffect, useRef } from 'react';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';

import {
  Body,
  Button,
  DropdownMenuButton,
  Icon,
  IconButton,
  SpinLoader,
  css,
  cx,
  spacing,
  WarningSummary,
  ErrorSummary,
  Select,
  Option,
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
import { type DocumentView } from '../stores/crud-store';
import {
  DOCUMENT_NARROW_ICON_BREAKPOINT,
  getIconBreakpoint,
} from '../constants/document-narrow-icon-breakpoint';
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
  gap: spacing[200],
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  rowGap: spacing[100],
});

const toolbarLeftActionStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const toolbarRightActionStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const prevNextStyles = css({
  display: 'flex',
  alignItems: 'center',
});

const exportCollectionButtonStyles = css({
  whiteSpace: 'nowrap',
});

const exportCodeButtonTextStyles = css({
  [`@container ${WorkspaceContainer.toolbarContainerQueryName} (width < ${DOCUMENT_NARROW_ICON_BREAKPOINT})`]:
    {
      display: 'none',
    },
});

const outputOptionsButtonStyles = css({
  whiteSpace: 'nowrap',
});

const docsPerPageOptionStyles = css({
  width: spacing[1600] + spacing[300],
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

type ExportDataOption = 'export-query' | 'export-full-collection';
const exportDataActions: MenuAction<ExportDataOption>[] = [
  { action: 'export-query', label: 'Export query results' },
  { action: 'export-full-collection', label: 'Export the full collection' },
];

type ExpandControlsOption = 'expand-all' | 'collapse-all';
const expandControlsOptions: MenuAction<ExpandControlsOption>[] = [
  { action: 'expand-all', label: 'Expand all documents' },
  { action: 'collapse-all', label: 'Collapse all documents' },
];

const OUTDATED_WARNING = `The content is outdated and no longer in sync
with the current query. Press "Find" again to see the results for
the current query.`;

// From https://github.com/mongodb/mongo/blob/master/src/mongo/base/error_codes.yml#L86
const ERROR_CODE_OPERATION_TIMED_OUT = 50;

const INCREASE_MAX_TIME_MS_HINT =
  'Operation exceeded time limit. Please try increasing the maxTimeMS for the query in the expanded filter options.';

const countUnavailableTooltipText = (maxTimeMS: number) =>
  `The count is not available for this query. This can happen when the count operation fails or exceeds the maxTimeMS of ${maxTimeMS}.`;

type ErrorWithPossibleCode = Error & {
  code?: {
    value: number;
  };
};

function isOperationTimedOutError(err: ErrorWithPossibleCode) {
  return (
    err.name === 'MongoServerError' &&
    err.code?.value === ERROR_CODE_OPERATION_TIMED_OUT
  );
}

export type CrudToolbarProps = {
  activeDocumentView: DocumentView;
  count?: number;
  end: number;
  error?: ErrorWithPossibleCode | null;
  getPage: (page: number) => void;
  insertDataHandler: (openInsertKey: 'insert-document' | 'import-file') => void;
  instanceDescription: string;
  isWritable: boolean;
  isFetching: boolean;
  isMockDataGeneratorEligible?: boolean;
  lastCountRunMaxTimeMS: number;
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
  refreshDocuments: (onApply?: boolean, refreshStats?: boolean) => void;
  hasUnsavedEdits?: () => boolean;
  resultId: string;
  start: number;
  viewSwitchHandler: (view: DocumentView) => void;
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
  lastCountRunMaxTimeMS,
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
  refreshDocuments,
  hasUnsavedEdits,
  resultId,
  start,
  viewSwitchHandler,
  insights,
  queryLimit,
  querySkip,
  docsPerPage,
  updateMaxDocumentsPerPage,
}) => {
  const track = useTelemetry();
  const connectionInfoRef = useConnectionInfoRef();
  const compact = usePreference('compactDocuments');
  const isImportExportEnabled = usePreference('enableImportExport');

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
        insert:
          !readonly && isWritable
            ? () => insertDataHandler('insert-document')
            : undefined,
      });
    },
    [
      viewSwitchHandler,
      onClickRefreshDocuments,
      readonly,
      isWritable,
      insertDataHandler,
    ]
  );

  const enableExplainPlan = usePreference('enableExplainPlan');
  const shouldDisableBulkOp = useMemo(
    () => !canRunBulk || querySkip || queryLimit,
    [canRunBulk, querySkip, queryLimit]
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

      <div className={cx(crudBarStyles, compact && compactCrudBarStyles)}>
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
                  ? 'Remove limit and skip in your query to perform a bulk operation'
                  : instanceDescription
              }
              onUpdate={onUpdateButtonClicked}
              onDelete={onDeleteButtonClicked}
            ></BulkActionsMenu>
          )}
          {isImportExportEnabled && (
            <DropdownMenuButton<ExportDataOption>
              data-testid="crud-export-collection"
              actions={exportDataActions}
              onAction={(action: ExportDataOption) =>
                openExportFileDialog(action === 'export-full-collection')
              }
              buttonText="Export Data"
              buttonProps={{
                className: exportCollectionButtonStyles,
                size: 'xsmall',
                leftGlyph: <Icon glyph="Export" />,
              }}
              narrowBreakpoint={getIconBreakpoint(compact)}
            />
          )}
          <Button
            onClick={onOpenExportToLanguage}
            title="Export query to language"
            aria-label="Export query to language"
            data-testid="crud-export-to-language-button"
            className={exportCollectionButtonStyles}
            size="xsmall"
            leftGlyph={<Icon glyph="Code" />}
          >
            {!compact && (
              <span className={exportCodeButtonTextStyles}>Export Code</span>
            )}
          </Button>
          {insights && <SignalPopover signals={insights} />}
        </div>
        <div className={toolbarRightActionStyles}>
          <Select
            data-testid="crud-document-per-page-selector"
            size="xsmall"
            disabled={isFetching}
            allowDeselect={false}
            dropdownWidthBasis="option"
            aria-label="Update number of documents per page"
            value={`${docsPerPage}`}
            onChange={(value: string) =>
              runWithDiscardConfirmation(() =>
                updateMaxDocumentsPerPage(parseInt(value))
              )
            }
          >
            {['25', '50', '75', '100'].map((value) => (
              <Option
                className={docsPerPageOptionStyles}
                key={value}
                value={value}
              >
                {value}
              </Option>
            ))}
          </Select>
          <Body data-testid="crud-document-count-display">
            {start} – {end}{' '}
            {!loadingCount && (
              <span>
                {'of '}
                {count ?? (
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
                    <Body>
                      {countUnavailableTooltipText(lastCountRunMaxTimeMS)}
                    </Body>
                  </Tooltip>
                )}
              </span>
            )}
            {remaining > 0 && <small> (loading {remaining} more)</small>}
          </Body>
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

          <div className={prevNextStyles}>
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
          </div>

          <DropdownMenuButton<ExpandControlsOption>
            data-testid="crud-export-collection"
            actions={expandControlsOptions}
            onAction={(action: ExpandControlsOption) =>
              action === 'expand-all'
                ? onExpandAllClicked()
                : onCollapseAllClicked()
            }
            buttonText=""
            buttonProps={{
              className: outputOptionsButtonStyles,
              size: 'xsmall',
              title: 'Output Options',
              ['aria-label']: 'Output Options',
              disabled: activeDocumentView === 'Table',
            }}
          />

          <ViewSwitcher
            activeView={activeDocumentView}
            onChange={viewSwitchHandler}
          />
        </div>
      </div>
      {error && (
        <ErrorSummary
          data-testid="document-list-error-summary"
          errors={
            isOperationTimedOutError(error)
              ? INCREASE_MAX_TIME_MS_HINT
              : error.message
          }
        />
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
