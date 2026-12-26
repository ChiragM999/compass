import { isEmpty as isEmptyObject, isEqual } from 'lodash';
import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ObjectId } from 'bson';
import {
  Banner,
  BannerVariant,
  Button,
  CancelLoader,
  css,
  cx,
  DocumentIcon,
  DocumentList as DocumentListComponents,
  type VirtualListRef,
  EmptyContent,
  palette,
  WorkspaceContainer,
  spacing,
  useCurrentValueRef,
  useDarkMode,
} from '@mongodb-js/compass-components';
import type { Document } from '@mongodb-js/hadron-document';
import {
  useIsActiveWorkspaceTab,
  useIsVisibleWorkspaceTab,
  useTabState,
} from '@mongodb-js/compass-workspaces/provider';
import {
  useGetQueryBarFilter,
  useIsLastAppliedQueryOutdated,
  useLastAppliedQuery,
} from '@mongodb-js/compass-query-bar';
import { usePreferences } from '@mongodb-js/compass-preferences-model/provider';
import { useProductionProtection } from '@mongodb-js/compass-connections/provider';
import { useAssistantActions } from '@mongodb-js/compass-assistant';
import type { DOCUMENTS_STATUSES } from '../constants/documents-statuses';
import {
  DOCUMENTS_STATUS_ERROR,
  DOCUMENTS_STATUS_FETCHING,
  DOCUMENTS_STATUS_FETCHED_INITIAL,
  DOCUMENTS_STATUS_INITIAL,
} from '../constants/documents-statuses';
import {
  CONDITION_BULK_WRITE_BLOCK_REASON,
  eligibleBulkQuery,
  type CrudStore,
  type BSONObject,
  type DocumentView,
} from '../stores/crud-store';
import { getToolbarSignal } from '../utils/toolbar-signal';
import {
  useDocumentEditsTelemetry,
  type DocumentEditsMode,
} from '../hooks/use-document-edits-telemetry';
import { useChosenFields } from '../hooks/use-chosen-fields';
import {
  getChosenFields,
  MAX_CHOSEN_FIELDS,
  setChosenFields,
} from '../utils/chosen-fields';
import { useUpdateFieldQuery } from '../hooks/use-update-field-query';
import type { InsertDocumentDialogProps } from './insert-document-dialog';
import InsertDocumentDialog from './insert-document-dialog';
import type { BulkUpdateModalProps } from './bulk-update-modal';
import BulkUpdateModal from './bulk-update-modal';
import type { DocumentListViewProps } from './document-list-view';
import VirtualizedDocumentListView from './virtualized-document-list-view';
import { DocumentCollectionLinks } from './collection-links';
import type { DocumentJsonViewProps } from './document-json-view';
import VirtualizedDocumentJsonView from './virtualized-document-json-view';
import { RetainedView, useViewRetention } from './table-view/retained-view';
import { usePinnedColumns } from './table-view/use-column-pinning';
import type { DocumentTableViewProps } from './table-view/document-table-view';
import type LazyDocumentTableView from './table-view/document-table-view';
import type { CrudToolbarProps } from './crud-toolbar';
import { CrudToolbar } from './crud-toolbar';
import { FieldsMenu } from './fields-menu';
import BulkDeleteModal from './bulk-delete-modal';
import {
  LoadedSearch,
  useLoadedSearch,
  type LoadedSearchTarget,
} from './loaded-search';
import { MARKED_ATTRIBUTE } from './use-loaded-search-highlights';
import { revealLoadedField } from './reveal-loaded-field';
import {
  DocumentCountValuesPanel,
  useDocumentCountValues,
} from './document-count-values';

const DOCUMENT_EDITS_MODES = {
  List: 'list',
  JSON: 'json',
  Table: 'table',
} as const satisfies { [view in DocumentView]: DocumentEditsMode };

const DocumentTableView = React.lazy<typeof LazyDocumentTableView>(
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  () => import('./table-view/document-table-view')
);

// Table has its own scrollable container.
const tableStyles = css({
  paddingTop: 0,
  paddingRight: spacing[400],
  paddingBottom: spacing[800], // avoid double scroll
  paddingLeft: spacing[400],
});

const documentsContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  width: '100%',
  height: '100%',
  flexGrow: 1,
  position: 'relative',
  '& ::highlight(compass-loaded-current)': {
    backgroundColor: palette.yellow.base,
    color: palette.gray.dark4,
  },
});
// The syntax colors are not readable enough on a mark.
const searchMarksLight = css({
  '& ::highlight(compass-loaded-match)': {
    backgroundColor: `color-mix(in srgb, ${palette.yellow.base} 28%, transparent)`,
    color: palette.gray.dark4,
  },
  [`&:not([${MARKED_ATTRIBUTE}]) [data-loaded-search-match]`]: {
    boxShadow: `inset 0 0 0 2px ${palette.yellow.dark2}`,
  },
});
const searchMarksDark = css({
  '& ::highlight(compass-loaded-match)': {
    backgroundColor: `color-mix(in srgb, ${palette.yellow.base} 28%, transparent)`,
    color: palette.gray.light3,
  },
  [`&:not([${MARKED_ATTRIBUTE}]) [data-loaded-search-match]`]: {
    boxShadow: `inset 0 0 0 2px ${palette.yellow.base}`,
  },
});

const loaderContainerStyles = css({
  height: '100%',
  display: 'flex',
  justifyContent: 'center',
});

export type DocumentListProps = {
  store: CrudStore;
  openInsertDocumentDialog?: (doc: BSONObject, cloned: boolean) => void;
  openBulkUpdateModal: () => void;
  updateBulkUpdatePreview: (updateText: string) => void;
  runBulkUpdate: (visibleText: string) => void;
  saveUpdateQuery: (name: string) => void;
  openImportFileDialog?: (origin: 'empty-state' | 'crud-toolbar') => void;
  docs: Document[];
  view: DocumentView;
  insert: Partial<InsertDocumentDialogProps> &
    Required<
      Pick<
        InsertDocumentDialogProps,
        | 'doc'
        | 'csfleState'
        | 'isOpen'
        | 'error'
        | 'mode'
        | 'editorText'
        | 'isCommentNeeded'
        | 'insertView'
      >
    >;
  bulkUpdate: CrudStore['state']['bulkUpdate'];
  bulkDelete: CrudStore['state']['bulkDelete'];
  conditionBulkWriteBlocked?: boolean;
  displayedQuery: CrudStore['state']['displayedQuery'];
  loadingMore: CrudStore['state']['loadingMore'];
  incompleteResult?: boolean;
  isReadonly: CrudStore['state']['isReadonly'];
  isDataLake: CrudStore['state']['isDataLake'];
  status: DOCUMENTS_STATUSES;
  debouncingLoad?: boolean;
  viewChanged: CrudToolbarProps['viewSwitchHandler'];
  isCollectionScan?: boolean;
  canRetryCount?: boolean;
  canRetryFind?: boolean;
  isSearchIndexesSupported: boolean;
  isUpdatePreviewSupported: boolean;
} & Omit<DocumentListViewProps, 'className'> &
  Omit<DocumentTableViewProps, 'className' | 'onUpdateQuery' | 'getFilter'> &
  Omit<DocumentJsonViewProps, 'className'> &
  Pick<
    InsertDocumentDialogProps,
    | 'closeInsertDocumentDialog'
    | 'insertDocument'
    | 'insertMany'
    | 'updateInsertDocText'
    | 'toggleInsertDocumentView'
    | 'version'
    | 'ns'
    | 'updateComment'
  > &
  Pick<BulkUpdateModalProps, 'closeBulkUpdateModal'> &
  Pick<
    CrudToolbarProps,
    | 'error'
    | 'count'
    | 'estimatedCount'
    | 'retryingCount'
    | 'queryTimeMS'
    | 'queryIndex'
    | 'queryCollectionScan'
    | 'loadingCount'
    | 'start'
    | 'end'
    | 'page'
    | 'getPage'
    | 'insertDataHandler'
    | 'openExportFileDialog'
    | 'isWritable'
    | 'isMockDataGeneratorEligible'
    | 'instanceDescription'
    | 'refreshDocuments'
    | 'resultId'
    | 'docsPerPage'
    | 'updateMaxDocumentsPerPage'
  >;

const DocumentViewComponent: React.FunctionComponent<
  DocumentListProps & {
    isEditable: boolean;
    outdated: boolean;
    query: unknown;
    initialScrollTop?: number;
    scrollTriggerRef?: React.Ref<HTMLDivElement>;
    scrollableContainerRef?: React.Ref<HTMLDivElement>;
    linkRoot: React.RefObject<HTMLDivElement>;
    fieldLayout: DocumentListComponents.DocumentFields;
    searchTarget?: LoadedSearchTarget;
  }
> = ({
  initialScrollTop,
  scrollTriggerRef,
  scrollableContainerRef,
  linkRoot,
  fieldLayout,
  searchTarget,
  columnWidths,
  onColumnWidthChange,
  ...props
}) => {
  const updateFieldQuery = useUpdateFieldQuery();
  const getFilter = useGetQueryBarFilter();
  const { retain, invalidate } = useViewRetention(
    props.docs,
    props.isEditable && props.view !== 'JSON'
  );
  const listRef: VirtualListRef = useRef(null);
  const jsonRef: VirtualListRef = useRef(null);
  const { view } = props;
  // Showing more fields of any other document must not scroll back to the match.
  const fieldLayoutRef = useCurrentValueRef(fieldLayout);
  const targetDocument = searchTarget
    ? props.docs[searchTarget.docIndex]
    : undefined;
  useLayoutEffect(() => {
    if (!searchTarget || view === 'Table') return;
    const { docIndex, uuid, path } = searchTarget;
    if (view === 'JSON') {
      if (targetDocument && !targetDocument.expanded) targetDocument.expand();
      jsonRef.current?.scrollToItem(docIndex, 'smart');
      return;
    }
    if (!targetDocument || targetDocument.uuid !== uuid) return;
    const field = revealLoadedField(
      targetDocument,
      path,
      fieldLayoutRef.current
    );
    const selector = `[data-testid="hadron-document"][data-id="${uuid}"]`;
    const root = linkRoot.current;
    if (!root?.querySelector(selector)) {
      listRef.current?.scrollToItem(docIndex, 'start');
    }
    if (!field) return;
    const deadline = performance.now() + 500;
    let frame = 0;
    let marked: HTMLElement | null | undefined;
    function find() {
      const card = root?.querySelector(selector);
      marked = card?.querySelector<HTMLElement>(
        `[data-document-element][data-id="${field?.uuid}"]`
      );
      if (marked) {
        marked.setAttribute('data-loaded-search-match', '');
        marked.scrollIntoView?.({ block: 'center', inline: 'nearest' });
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() =>
            marked?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
          );
        });
      } else if (performance.now() < deadline) {
        frame = requestAnimationFrame(find);
      }
    }
    frame = requestAnimationFrame(find);
    return () => {
      cancelAnimationFrame(frame);
      marked?.removeAttribute('data-loaded-search-match');
    };
  }, [targetDocument, fieldLayoutRef, linkRoot, searchTarget, view]);
  if (props.docs?.length === 0) {
    return null;
  }

  if (props.view === 'List' || props.view === 'Table') {
    return (
      <DocumentCollectionLinks
        root={linkRoot}
        namespace={props.ns}
        docs={props.docs}
        resultId={props.resultId}
        store={props.store}
      >
        <RetainedView visible={props.view === 'List'} retain={retain}>
          <VirtualizedDocumentListView
            {...props}
            fieldLayout={fieldLayout}
            listRef={listRef}
            initialScrollTop={initialScrollTop}
            scrollTriggerRef={scrollTriggerRef}
            scrollableContainerRef={scrollableContainerRef}
          />
        </RetainedView>
        <RetainedView visible={props.view === 'Table'} retain={retain}>
          {/* Keep the outer shadow sentinel visible while the table scrolls. */}
          <div ref={scrollTriggerRef} />
          <DocumentTableView
            {...props}
            found={props.view === 'Table' ? searchTarget : undefined}
            onDraftStart={invalidate}
            onUpdateQuery={updateFieldQuery}
            getFilter={getFilter}
            className={tableStyles}
            columnWidths={columnWidths}
            onColumnWidthChange={onColumnWidthChange}
          />
        </RetainedView>
      </DocumentCollectionLinks>
    );
  }

  return (
    <DocumentCollectionLinks
      root={linkRoot}
      namespace={props.ns}
      docs={props.docs}
      resultId={props.resultId}
      store={props.store}
    >
      <VirtualizedDocumentJsonView
        {...props}
        listRef={jsonRef}
        initialScrollTop={initialScrollTop}
        scrollTriggerRef={scrollTriggerRef}
        scrollableContainerRef={scrollableContainerRef}
      />
    </DocumentCollectionLinks>
  );
};

/**
 * Encapsulates the logic for preserving / restoring scroll top for the current
 * view.
 */
const useViewScrollTop = (view: DocumentView, isFetching: boolean) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [listViewScrollTop, setListViewScrollTop] = useTabState(
    'list-view-initial-scroll-top',
    0
  );
  const [jsonViewScrollTop, setJsonViewScrollTop] = useTabState(
    'json-view-initial-scroll-top',
    0
  );

  const currentViewInitialScrollTop = useMemo(() => {
    if (view === 'List') {
      return listViewScrollTop;
    }
    if (view === 'JSON') {
      return jsonViewScrollTop;
    }
  }, [view, listViewScrollTop, jsonViewScrollTop]);

  const currentViewInitialScrollTopRef = useCurrentValueRef(
    currentViewInitialScrollTop
  );

  const setCurrentViewInitialScrollTop = useCallback(
    (scrollTop: number) => {
      if (view === 'List') {
        setListViewScrollTop(scrollTop);
      } else if (view === 'JSON') {
        setJsonViewScrollTop(scrollTop);
      }
    },
    [view, setListViewScrollTop, setJsonViewScrollTop]
  );

  const setCurrentViewInitialScrollTopRef = useCurrentValueRef(
    setCurrentViewInitialScrollTop
  );

  // Preserve the scroll top for the current view when the entire component is
  // being unmounted
  useLayoutEffect(() => {
    if (
      scrollRef.current &&
      currentViewInitialScrollTopRef.current !== undefined
    ) {
      scrollRef.current.scrollTop = currentViewInitialScrollTopRef.current;
    }

    return () => {
      setCurrentViewInitialScrollTopRef.current(
        scrollRef.current?.scrollTop ?? 0
      );
    };
  }, [currentViewInitialScrollTopRef, setCurrentViewInitialScrollTopRef]);

  // Preserve the scroll top when documents are refreshed and loading List /
  // JSON view unmounts in between
  useLayoutEffect(() => {
    if (
      scrollRef.current &&
      currentViewInitialScrollTopRef.current !== undefined &&
      !isFetching
    ) {
      scrollRef.current.scrollTop = currentViewInitialScrollTopRef.current;
    }
  }, [currentViewInitialScrollTopRef, isFetching]);

  return {
    scrollRef,
    currentViewInitialScrollTop,
    setCurrentViewInitialScrollTop,
  };
};

// Bind each page separately so other callbacks in DocumentList don't retain its props.
function usePageContent(
  props: DocumentListProps,
  render: (
    viewProps: DocumentListProps,
    ref: React.Ref<HTMLDivElement>
  ) => React.ReactElement | null
) {
  return useMemo(() => render.bind(null, props), [render, props]);
}

const DocumentList: React.FunctionComponent<DocumentListProps> = (props) => {
  const {
    view,
    error,
    count,
    estimatedCount,
    canRetryCount,
    retryingCount,
    canRetryFind,
    queryTimeMS,
    queryIndex,
    queryCollectionScan,
    loadingCount,
    start,
    end,
    page,
    getPage,
    store,
    openExportFileDialog,
    viewChanged,
    isWritable,
    isMockDataGeneratorEligible,
    instanceDescription,
    refreshDocuments,
    resultId,
    isCollectionScan,
    isSearchIndexesSupported,
    openInsertDocumentDialog,
    openImportFileDialog,
    openBulkUpdateModal,
    docs,
    status,
    debouncingLoad,
    closeInsertDocumentDialog,
    insertDocument,
    insertMany,
    updateInsertDocText,
    toggleInsertDocumentView,
    version,
    ns,
    updateComment,
    insert,
    bulkUpdate,
    bulkDelete,
    conditionBulkWriteBlocked,
    displayedQuery,
    loadingMore,
    incompleteResult,
    isReadonly,
    isDataLake,
    isUpdatePreviewSupported,
    closeBulkUpdateModal,
    updateBulkUpdatePreview,
    runBulkUpdate,
    docsPerPage,
    updateMaxDocumentsPerPage,
  } = props;

  const connectionInfo = store.connectionInfoRef?.current;
  const productionProtection = useProductionProtection(connectionInfo?.id);
  const productionConnectionName =
    productionProtection === 'off' ? undefined : connectionInfo?.title;

  useDocumentEditsTelemetry(docs, DOCUMENT_EDITS_MODES[view]);

  const onOpenInsert = useCallback(
    (key: 'insert-document' | 'import-file') => {
      if (key === 'insert-document') {
        openInsertDocumentDialog?.({ _id: new ObjectId() }, false);
      } else if (key === 'import-file') {
        openImportFileDialog?.('crud-toolbar');
      }
    },
    [openImportFileDialog, openInsertDocumentDialog]
  );

  const hasUnsavedEdits = useCallback(() => store.hasUnsavedEdits(), [store]);

  const onApplyClicked = useCallback(() => {
    void store.refreshDocuments(true);
  }, [store]);

  const onResetClicked = useCallback(() => {
    void store.refreshDocuments();
  }, [store]);

  const onCancelClicked = useCallback(() => {
    void store.cancelOperation();
  }, [store]);

  const onStopLoading = useCallback(() => store.stopLoadingPage(), [store]);

  const onRetryCount = useCallback(() => {
    void store.retryCount();
  }, [store]);
  const onStopCount = useCallback(() => {
    store.stopCountRetry();
  }, [store]);
  const onRetryFind = useCallback(() => {
    void store.retryTimedOutFind();
  }, [store]);
  const onExplainFind = useCallback(() => {
    store.explainTimedOutFind();
  }, [store]);

  const onUpdateButtonClicked = useCallback(() => {
    openBulkUpdateModal();
  }, [openBulkUpdateModal]);

  const onDeleteButtonClicked = useCallback(() => {
    store.openBulkDeleteDialog();
  }, [store]);

  const onSaveUpdateQuery = useCallback(
    (name: string) => {
      void store.saveUpdateQuery(name);
    },
    [store]
  );

  const onCancelBulkDeleteDialog = useCallback(() => {
    store.closeBulkDeleteDialog();
  }, [store]);

  const onConfirmBulkDeleteDialog = useCallback(() => {
    void store.runBulkDelete();
  }, [store]);

  const onExportToLanguageDeleteQuery = useCallback(() => {
    store.openDeleteQueryExportToLanguageDialog();
  }, [store]);

  const query = useLastAppliedQuery('crud');
  const queryIsOutdated = useIsLastAppliedQueryOutdated('crud');
  // While a new query is loading, the documents on screen still belong to the
  // previous one and are not editable. The toolbar does not warn about that: the
  // first load has no previous query, and a fast one would only flash the warning
  const outdated =
    queryIsOutdated ||
    (status === DOCUMENTS_STATUS_FETCHING && !isEqual(query, displayedQuery));

  const {
    readOnly: preferencesReadOnly,
    readWrite: preferencesReadWrite,
    enableImportExport: isImportExportEnabled,
  } = usePreferences(['readOnly', 'readWrite', 'enableImportExport']);

  const isEditable =
    !preferencesReadOnly &&
    !isDataLake &&
    !isReadonly &&
    Object.keys(query.project ?? {}).length === 0;

  const isEmpty = docs.length === 0;

  const isInitialFetch = status === DOCUMENTS_STATUS_FETCHED_INITIAL;

  const isFirstFetch =
    status === DOCUMENTS_STATUS_INITIAL ||
    (status === DOCUMENTS_STATUS_FETCHING && isEmpty);

  const isFetching =
    isFirstFetch || (status === DOCUMENTS_STATUS_FETCHING && !debouncingLoad);

  const isError = status === DOCUMENTS_STATUS_ERROR;

  const {
    scrollRef,
    currentViewInitialScrollTop,
    setCurrentViewInitialScrollTop,
  } = useViewScrollTop(view, isFetching);

  const handleMaxDocsPerPageChanged = useCallback(
    (newDocsPerPage: number) => {
      const scrollTop = scrollRef.current?.scrollTop ?? 0;
      updateMaxDocumentsPerPage(newDocsPerPage);
      // When new documents are added to the list we would like to preserve the
      // scroll position
      if (newDocsPerPage > docsPerPage) {
        setCurrentViewInitialScrollTop(scrollTop);
      } else {
        // When we decrease the number of documents per page, we would like to
        // scroll all the way to the top
        setCurrentViewInitialScrollTop(0);
      }
    },
    [
      scrollRef,
      docsPerPage,
      setCurrentViewInitialScrollTop,
      updateMaxDocumentsPerPage,
    ]
  );

  const [columnWidths, setColumnWidths] = useTabState<Record<string, number>>(
    'columnWidths',
    {}
  );

  const choice = useChosenFields(ns);
  const hasProjection = !isEmptyObject(displayedQuery?.project);
  const only = choice.only && !hasProjection;
  const [revealState, setRevealState] = useState<{
    resultId: typeof resultId;
    documents: ReadonlySet<Document>;
  }>();
  const revealed =
    revealState?.resultId === resultId ? revealState?.documents : undefined;
  if (revealState && revealState.resultId !== resultId) {
    setRevealState(undefined);
  }
  const setRevealed = useCallback(
    (document: Document, shouldReveal: boolean) => {
      setRevealState((current) => {
        const previous =
          current?.resultId === resultId ? current?.documents : undefined;
        if ((previous?.has(document) ?? false) === shouldReveal) return current;
        const documents = new Set(previous);
        if (shouldReveal) documents.add(document);
        else documents.delete(document);
        return { resultId, documents };
      });
    },
    [resultId]
  );
  const fieldLayout = useMemo<DocumentListComponents.DocumentFields>(
    () => ({
      fields: choice.fields,
      only,
      canPin: choice.fields.length < MAX_CHOSEN_FIELDS,
      revealed,
      setRevealed,
      toggle(field) {
        const current = getChosenFields(ns);
        const fields = current.fields.includes(field)
          ? current.fields.filter((key) => key !== field)
          : [...current.fields, field];
        setChosenFields(ns, { ...current, fields });
      },
    }),
    [choice.fields, ns, only, revealed, setRevealed]
  );
  const root = props.table.path.length === 0;
  const nestedPins = usePinnedColumns(props.table.path);
  const pinnedColumns = useMemo(
    () => (root ? [...choice.fields] : nestedPins.pinnedColumns),
    [root, choice.fields, nestedPins.pinnedColumns]
  );
  const changeRootPins = useCallback(
    (keys: (string | number)[]) => {
      setChosenFields(ns, {
        ...getChosenFields(ns),
        fields: keys.filter((key): key is string => typeof key === 'string'),
      });
    },
    [ns]
  );
  const onPinnedColumnsChange = root
    ? changeRootPins
    : nestedPins.onPinnedColumnsChange;

  const onColumnWidthChange = useCallback(
    (newColumnWidths: Record<string, number>) => {
      setColumnWidths((columnWidths) => {
        return {
          ...columnWidths,
          ...newColumnWidths,
        };
      });
    },
    [setColumnWidths]
  );

  const darkMode = useDarkMode();
  const linkRoot = useRef<HTMLDivElement>(null);
  const active = useIsActiveWorkspaceTab();
  const visible = useIsVisibleWorkspaceTab();
  const search = useLoadedSearch({
    docs,
    resultId,
    view,
    active: active && visible,
  });
  const countValues = useDocumentCountValues(
    store,
    resultId,
    visible &&
      !isDataLake &&
      !isEmpty &&
      !!displayedQuery &&
      status !== DOCUMENTS_STATUS_FETCHING &&
      status !== DOCUMENTS_STATUS_INITIAL &&
      status !== DOCUMENTS_STATUS_ERROR,
    linkRoot
  );
  const renderPage = useCallback(
    (
      viewProps: DocumentListProps,
      scrollTriggerRef: React.Ref<HTMLDivElement>
    ) => {
      let content = null;
      if (isFetching) {
        content = (
          <div className={loaderContainerStyles}>
            <CancelLoader
              data-testid="fetching-documents"
              progressText="Fetching Documents"
              cancelText="Stop"
              onCancel={onCancelClicked}
            />
          </div>
        );
      } else if (!isError) {
        if (isEmpty) {
          if (isInitialFetch) {
            content = (
              <div data-testid="document-list-zero-state">
                <EmptyContent
                  icon={DocumentIcon}
                  title="This collection has no data"
                  subTitle="It only takes a few seconds to import data from a JSON or CSV file."
                  callToAction={
                    isImportExportEnabled && (
                      <Button
                        disabled={!isEditable}
                        onClick={() => {
                          openImportFileDialog?.('empty-state');
                        }}
                        data-testid="import-data-button"
                        variant="primary"
                        size="small"
                      >
                        Import data
                      </Button>
                    )
                  }
                />
              </div>
            );
          } else {
            content = (
              <div data-testid="document-list-zero-state">
                <EmptyContent
                  icon={DocumentIcon}
                  title="No results"
                  subTitle="Try modifying your query to get results."
                />
              </div>
            );
          }
        } else {
          content = (
            <DocumentViewComponent
              {...viewProps}
              isEditable={isEditable && !outdated}
              outdated={outdated}
              query={query}
              initialScrollTop={currentViewInitialScrollTop}
              scrollableContainerRef={scrollRef}
              linkRoot={linkRoot}
              searchTarget={search.target}
              scrollTriggerRef={scrollTriggerRef}
              fieldLayout={fieldLayout}
              onlyChosen={root ? only : undefined}
              pinnedColumns={pinnedColumns}
              onPinnedColumnsChange={onPinnedColumnsChange}
              columnWidths={columnWidths}
              onColumnWidthChange={onColumnWidthChange}
            />
          );
        }
      }
      return content;
    },
    [
      isFetching,
      isError,
      onCancelClicked,
      isEmpty,
      isInitialFetch,
      isImportExportEnabled,
      isEditable,
      openImportFileDialog,
      outdated,
      query,
      scrollRef,
      currentViewInitialScrollTop,
      search.target,
      fieldLayout,
      only,
      root,
      pinnedColumns,
      onPinnedColumnsChange,
      columnWidths,
      onColumnWidthChange,
    ]
  );

  const renderContent = usePageContent(props, renderPage);

  const handleViewChanged = useCallback(
    (newView: DocumentView) => {
      if (view === 'List' || view === 'JSON') {
        setCurrentViewInitialScrollTop(scrollRef.current?.scrollTop ?? 0);
      }
      // Commit before React can delay the switch for the newly hidden view.
      flushSync(() => viewChanged(newView));
    },
    [view, setCurrentViewInitialScrollTop, scrollRef, viewChanged]
  );

  const docsRef = useCurrentValueRef(docs);
  const onExpandAllClicked = useCallback(() => {
    docsRef.current.forEach((doc) => !doc.expanded && doc.expand());
  }, [docsRef]);

  const onCollapseAllClicked = useCallback(() => {
    docsRef.current.forEach((doc) => doc.expanded && doc.collapse());
  }, [docsRef]);

  const { tellMoreAboutInsight } = useAssistantActions();

  return (
    <div
      className={cx(
        documentsContainerStyles,
        darkMode ? searchMarksDark : searchMarksLight
      )}
      data-testid="compass-crud"
      ref={linkRoot}
    >
      {incompleteResult && (
        <Banner
          variant={BannerVariant.Warning}
          data-testid="incomplete-result-banner"
        >
          Incomplete result. Some documents couldn&apos;t load. Reload to
          re-enable bulk actions.
        </Banner>
      )}
      <WorkspaceContainer
        scrollableContainerRef={scrollRef}
        initialTopInView={currentViewInitialScrollTop === 0}
        overlay={
          <>
            {visible && search.open && (
              <LoadedSearch
                docs={docs}
                resultId={resultId}
                view={view}
                loadingMore={loadingMore}
                chosenFields={only && root ? choice.fields : undefined}
                contentRef={linkRoot}
                target={search.target}
                inputRef={search.inputRef}
                close={search.close}
                reveal={search.reveal}
              />
            )}
            {countValues.session && (
              <DocumentCountValuesPanel count={countValues} store={store} />
            )}
          </>
        }
        toolbar={
          <>
            <CrudToolbar
              activeDocumentView={view}
              onSearchLoaded={isEmpty ? undefined : search.openSearch}
              error={error}
              count={count}
              isFetching={isFetching}
              isMockDataGeneratorEligible={isMockDataGeneratorEligible}
              estimatedCount={estimatedCount}
              retryingCount={retryingCount}
              onRetryCount={canRetryCount && !error ? onRetryCount : undefined}
              onStopCount={onStopCount}
              onRetryFind={canRetryFind ? onRetryFind : undefined}
              onExplainFind={canRetryFind ? onExplainFind : undefined}
              queryTimeMS={queryTimeMS}
              queryIndex={queryIndex}
              queryCollectionScan={queryCollectionScan}
              loadingCount={loadingCount}
              loadingMore={loadingMore}
              onStopLoading={onStopLoading}
              start={start}
              end={end}
              page={page}
              getPage={getPage}
              insertDataHandler={onOpenInsert}
              onApplyClicked={onApplyClicked}
              onResetClicked={onResetClicked}
              onUpdateButtonClicked={onUpdateButtonClicked}
              onDeleteButtonClicked={onDeleteButtonClicked}
              onExpandAllClicked={onExpandAllClicked}
              onCollapseAllClicked={onCollapseAllClicked}
              openExportFileDialog={openExportFileDialog}
              onOpenExportToLanguage={store.openQueryExportToLanguageDialog.bind(
                store
              )}
              outdated={queryIsOutdated}
              readonly={!isEditable}
              bulkWriteBlockedReason={
                conditionBulkWriteBlocked
                  ? CONDITION_BULK_WRITE_BLOCK_REASON
                  : undefined
              }
              canRunBulk={
                !incompleteResult &&
                !!eligibleBulkQuery(displayedQuery, status, query)
              }
              fieldsMenu={
                <FieldsMenu
                  namespace={ns}
                  docs={docs}
                  view={view}
                  choice={choice}
                  hasProjection={hasProjection}
                  hasUnsavedEdits={hasUnsavedEdits}
                />
              }
              viewSwitchHandler={handleViewChanged}
              isWritable={isWritable}
              instanceDescription={instanceDescription}
              refreshDocuments={refreshDocuments}
              hasUnsavedEdits={hasUnsavedEdits}
              resultId={resultId}
              querySkip={query.skip}
              queryLimit={query.limit}
              insights={getToolbarSignal({
                query: JSON.stringify(query.filter ?? {}),
                isCollectionScan: Boolean(isCollectionScan),
                isSearchIndexesSupported,
                canCreateIndexes: !preferencesReadOnly && !preferencesReadWrite,
                onCreateIndex: store.openCreateIndexModal.bind(store),
                onCreateSearchIndex:
                  store.openCreateSearchIndexModal.bind(store),
                onAssistantButtonClick: tellMoreAboutInsight
                  ? () =>
                      tellMoreAboutInsight({
                        id: 'query-executed-without-index',
                        query: JSON.stringify(query),
                      })
                  : undefined,
              })}
              docsPerPage={docsPerPage}
              updateMaxDocumentsPerPage={handleMaxDocsPerPageChanged}
            />
          </>
        }
      >
        {(sentinel) => (
          <DocumentListComponents.FieldValueCountContext.Provider
            value={countValues.menuItem}
          >
            {renderContent(sentinel)}
          </DocumentListComponents.FieldValueCountContext.Provider>
        )}
      </WorkspaceContainer>

      {/* An open dialog keeps its text when the collection turns read-only */}
      {(isEditable || insert.isOpen) && (
        <InsertDocumentDialog
          closeInsertDocumentDialog={closeInsertDocumentDialog}
          insertDocument={insertDocument}
          insertMany={insertMany}
          updateInsertDocText={updateInsertDocText}
          toggleInsertDocumentView={toggleInsertDocumentView}
          version={version}
          ns={ns}
          updateComment={updateComment}
          {...insert}
          writesBlocked={!isEditable}
        />
      )}
      {(isEditable || bulkUpdate.isOpen) && (
        <BulkUpdateModal
          ns={ns}
          productionConnectionName={productionConnectionName}
          filter={bulkUpdate.query?.filter ?? {}}
          collation={bulkUpdate.query?.collation}
          count={bulkUpdate.affected}
          enablePreview={isUpdatePreviewSupported}
          {...bulkUpdate}
          writesBlocked={!isEditable}
          closeBulkUpdateModal={closeBulkUpdateModal}
          updateBulkUpdatePreview={updateBulkUpdatePreview}
          runBulkUpdate={runBulkUpdate}
          saveUpdateQuery={onSaveUpdateQuery}
        />
      )}
      {isEditable && (
        <BulkDeleteModal
          open={bulkDelete.status === 'open'}
          writeBlockedReason={bulkDelete.writeBlockedReason}
          namespace={ns}
          productionConnectionName={productionConnectionName}
          documentCount={bulkDelete.affected}
          filter={bulkDelete.query?.filter ?? {}}
          collation={bulkDelete.query?.collation}
          onCancel={onCancelBulkDeleteDialog}
          onConfirmDeletion={onConfirmBulkDeleteDialog}
          sampleDocuments={bulkDelete.previews}
          onExportToLanguage={onExportToLanguageDeleteQuery}
        />
      )}
    </div>
  );
};

export default DocumentList;
