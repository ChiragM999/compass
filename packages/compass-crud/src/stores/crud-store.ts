import type { Listenable, Store } from 'reflux';
import Reflux from 'reflux';
import toNS from '@mongodb-js/mongodb-ns';
import { isEmpty, isEqual, isPlainObject } from 'lodash';
import semver from 'semver';
import StateMixin from '@mongodb-js/reflux-state-mixin';
import type { Element } from '@mongodb-js/hadron-document';
import HadronDocument, { Document } from '@mongodb-js/hadron-document';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model/provider';
import { capMaxTimeMSAtPreferenceLimit } from '@mongodb-js/compass-preferences-model/provider';
import { ParseMode, toJSString, parse } from '@mongodb-js/shell-bson-parser';
import type { Stage } from '@mongodb-js/explain-plan-helper';
import { ExplainPlan } from '@mongodb-js/explain-plan-helper';
import {
  BSONSymbol,
  calculateObjectSize,
  Decimal128,
  Double,
  EJSON,
  Int32,
  Long,
  serialize,
} from 'bson';
import type {
  FavoriteQueryStorage,
  FavoriteQueryStorageAccess,
  RecentQueryStorage,
  RecentQueryStorageAccess,
} from '@mongodb-js/my-queries-storage/provider';

import type { UpdatePreview } from '@mongodb-js/mongodb-data-service';
import type { TypeCastMap } from '@mongodb-js/hadron-type-checker';
import type AppRegistry from '@mongodb-js/compass-app-registry';
import type { ActivateHelpers } from '@mongodb-js/compass-app-registry';
import type { WorkspacesService } from '@mongodb-js/compass-workspaces/provider';
import { openToast, showConfirmation } from '@mongodb-js/compass-components';
import type {
  Collection,
  MongoDBInstance,
} from '@mongodb-js/compass-app-stores/provider';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import { mongoLogId } from '@mongodb-js/compass-logging/provider';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import type { FieldStoreService } from '@mongodb-js/compass-field-store';
import type {
  ConnectionInfoRef,
  ConnectionScopedAppRegistry,
} from '@mongodb-js/compass-connections/provider';
import type { Query, QueryBarService } from '@mongodb-js/compass-query-bar';
import type { TrackFunction } from '@mongodb-js/compass-telemetry';
import type { CollationOptions, MongoServerError } from 'mongodb';
import configureActions from '../actions';
import type { DataService } from '../utils/data-service';
import {
  openBulkDeleteFailureToast,
  openBulkDeleteProgressToast,
  openBulkDeleteSuccessToast,
  openBulkUpdateFailureToast,
  openBulkUpdateProgressToast,
  openBulkUpdateSuccessToast,
} from '../components/bulk-actions-toasts';
import {
  DOCUMENTS_STATUS_ERROR,
  DOCUMENTS_STATUS_FETCHED_CUSTOM,
  DOCUMENTS_STATUS_FETCHED_INITIAL,
  DOCUMENTS_STATUS_FETCHED_PAGINATION,
  DOCUMENTS_STATUS_FETCHING,
  DOCUMENTS_STATUS_INITIAL,
} from '../constants/documents-statuses';
import type { DOCUMENTS_STATUSES } from '../constants/documents-statuses';
import {
  countDocuments,
  fetchShardingKeys,
  objectContainsRegularExpression,
  validateSort,
} from '../utils';
import { BaseRefluxStore } from './base-reflux-store';
import configureGridStore from './grid-store';
import type { GridStore, TableHeaderType } from './grid-store';

export type BSONObject = TypeCastMap['Object'];
export type BSONArray = TypeCastMap['Array'];
type Mutable<T> = { -readonly [P in keyof T]: T[P] };
export type CopyDocumentFormat = 'ejson' | 'shell-syntax';

export type EmittedAppRegistryEvents =
  | 'open-import'
  | 'open-export'
  | 'document-deleted'
  | 'documents-deleted' //Added new type for handling bulk deletion
  | 'document-inserted'
  | 'documents-refreshed';

export type CrudActions = {
  drillDown(
    doc: Document,
    element: Element,
    editParams?: {
      colId: string;
      rowIndex: number;
    }
  ): void;
  updateDocument(doc: Document): Promise<void>;
  removeDocument(doc: Document): Promise<void>;
  replaceDocument(
    doc: Document,
    options?: { replacement: BSONObject; force: boolean }
  ): Promise<void>;
  openInsertDocumentDialog(doc: BSONObject, cloned: boolean): Promise<void>;
  copyToClipboard(doc: Document, format?: CopyDocumentFormat): void; //XXX
  openBulkDeleteDialog(): void;
  runBulkUpdate(): Promise<void>;
  closeBulkDeleteDialog(): void;
  runBulkDelete(): Promise<void>;
  openQueryExportToLanguageDialog(): void;
  openDeleteQueryExportToLanguageDialog(): void;
  saveUpdateQuery(name: string): Promise<void>;
};

const DOCUMENT_VIEWS = ['List', 'JSON', 'Table'] as const;
export type DocumentView = (typeof DOCUMENT_VIEWS)[number];

export type InsertDocumentView = 'list' | 'json' | 'shell';

const INITIAL_BULK_UPDATE_TEXT = `{
  $set: {

  },
}`;

function documentIdKey(value: unknown) {
  return value === undefined
    ? undefined
    : Buffer.from(serialize({ _id: value })).toString('base64');
}

function appendDocuments(
  visible: Document[],
  incoming: Document[],
  savedIds: ReadonlySet<string>
) {
  if (savedIds.size === 0) return visible.concat(incoming);
  return visible.concat(
    incoming.filter((doc) => {
      const key = documentIdKey(doc.doc._id);
      return key === undefined || !savedIds.has(key);
    })
  );
}

type PageBatch = {
  docs: HadronDocument[];
  first: boolean;
  remaining: number;
};

function yieldToFrame(): Promise<void> {
  return new Promise((resolve) => {
    // Hidden tabs may stop getting animation frames altogether.
    const timer = setTimeout(() => {
      cancelAnimationFrame(frame);
      resolve();
    }, 100);
    const frame = requestAnimationFrame(() => {
      clearTimeout(timer);
      setTimeout(resolve, 0);
    });
  });
}

export async function fetchDocuments(
  dataService: DataService,
  track: TrackFunction | undefined,
  serverVersion: string,
  isDataLake: boolean,
  ns: string,
  filter: Parameters<DataService['find']>[1],
  options?: Parameters<DataService['find']>[2],
  executionOptions?: Parameters<DataService['find']>[3],
  onBatch?: (batch: PageBatch) => void | Promise<void>
): Promise<HadronDocument[]> {
  const canCalculateDocSize =
    // $bsonSize is only supported for mongodb >= 4.4.0
    semver.gte(serverVersion, '4.4.0') &&
    // ADF doesn't support $bsonSize
    !isDataLake &&
    // Accessing $$ROOT is not possible with CSFLE
    ['disabled', 'unavailable', undefined].includes(
      dataService?.getCSFLEMode?.()
    ) &&
    // User provided their own projection, we can handle this in some cases, but
    // it's hard to get right, so we will just skip this case
    isEmpty(options?.projection);

  const signal = executionOptions?.abortSignal;
  const limit = options?.limit ?? 0;
  const modifiedOptions = {
    ...options,
    projection: canCalculateDocSize
      ? { _id: 0, __doc: '$$ROOT', __size: { $bsonSize: '$$ROOT' } }
      : options?.projection,
  };

  let published = false;
  async function read(withSize: boolean, queryOptions: typeof options) {
    let uuidSubtype3Count = 0;
    let uuidSubtype4Count = 0;
    const docs: HadronDocument[] = [];
    let raw: Awaited<ReturnType<DataService['find']>> = [];
    async function publish(last: boolean) {
      signal?.throwIfAborted();
      const batch = raw.map((doc) => {
        let hadronDoc: HadronDocument;
        if (withSize && isPlainDocument(doc.__doc) && doc.__size) {
          hadronDoc = new HadronDocument(doc.__doc);
          hadronDoc.size = Number(doc.__size);
        } else {
          hadronDoc = new HadronDocument(doc);
        }
        if (track) {
          const { subtype3Count, subtype4Count } = hadronDoc.findUUIDs();
          uuidSubtype3Count += subtype3Count;
          uuidSubtype4Count += subtype4Count;
        }
        return hadronDoc;
      });
      const first = docs.length === 0;
      docs.push(...batch);
      raw = [];
      if (onBatch) published = true;
      await onBatch?.({
        docs: batch,
        first,
        remaining: last ? 0 : limit - docs.length,
      });
      if (!last) {
        signal?.throwIfAborted();
        await yieldToFrame();
        signal?.throwIfAborted();
      }
    }
    if (
      limit > DEFAULT_NUM_PAGE_DOCS &&
      dataService.findCursor &&
      !executionOptions?.fallbackReadPreference
    ) {
      const cursorOptions = {
        ...queryOptions,
        // The driver locks batchSize after find. Allow one getMore so large
        // documents can paint before the whole page arrives.
        batchSize: Math.max(DEFAULT_NUM_PAGE_DOCS, Math.ceil(limit / 2)),
        prefetch: true,
        signal,
      };
      for await (const doc of dataService.findCursor(
        ns,
        filter,
        cursorOptions
      )) {
        signal?.throwIfAborted();
        raw.push(doc);
        if (!docs.length && raw.length === DEFAULT_NUM_PAGE_DOCS) {
          // A small page costs more to render twice than to decode in full.
          // Use the server's size projection without serializing user data.
          const bytes = withSize
            ? raw.reduce((sum, item) => sum + Number(item.__size), 0)
            : NaN;
          if (!(bytes > 0 && bytes * limit <= raw.length * 8 * 1024 * 1024)) {
            await publish(false);
          }
        }
      }
    } else {
      raw = await dataService.find(ns, filter, queryOptions, executionOptions);
    }
    await publish(true);
    if (uuidSubtype3Count > 0) {
      track?.('UUID Encountered', { subtype: 3, count: uuidSubtype3Count });
    }
    if (uuidSubtype4Count > 0) {
      track?.('UUID Encountered', { subtype: 4, count: uuidSubtype4Count });
    }
    return docs;
  }

  async function fetchPage() {
    try {
      return await read(canCalculateDocSize, modifiedOptions);
    } catch (err) {
      // Retrying after publication would overwrite edits to the visible rows.
      if (
        !published &&
        canCalculateDocSize &&
        !signal?.aborted &&
        err instanceof Error &&
        err.name === 'MongoServerError'
      ) {
        return await read(false, options);
      }
      throw err;
    }
  }

  if (!signal || limit <= DEFAULT_NUM_PAGE_DOCS) return fetchPage();
  // The RPC generator waits for the remote cursor to close on return().
  // Drop cancelled work immediately while the reader finishes its cleanup.
  signal.throwIfAborted();
  const { promise: cancelled, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([fetchPage(), cancelled]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

type CollectionStats = Pick<
  Collection,
  | 'status'
  | 'document_count'
  | 'storage_size'
  | 'free_storage_size'
  | 'avg_document_size'
>;
const extractCollectionStats = (collection: Collection): CollectionStats => {
  const coll = collection.toJSON();
  return {
    status: coll.status,
    document_count: coll.document_count,
    storage_size: coll.storage_size,
    free_storage_size: coll.free_storage_size,
    avg_document_size: coll.avg_document_size,
  };
};

/**
 * Default number of docs per page.
 */
const DEFAULT_NUM_PAGE_DOCS = 25;
const MAX_NUM_PAGE_DOCS = 100;

/**
 * Error constant.
 */
const ERROR = 'error';

/**
 * Modifying constant.
 */
const MODIFYING = 'modifying';

/**
 * The delete error message.
 */
const DELETE_ERROR = new Error(
  'Cannot delete documents that do not have an _id field.'
);

/**
 * The empty update error message.
 */
const EMPTY_UPDATE_ERROR = new Error(
  'Unable to update, no changes have been made.'
);

/**
 * Default max time ms for the first query which is not getting the value from
 * the query bar.
 */
const DEFAULT_INITIAL_MAX_TIME_MS = 60000;

/**
 * A cap for the maxTimeMS used for countDocuments. This value is used
 * in place of the query maxTimeMS unless that is smaller.
 *
 * Due to the limit of 20 documents the batch of data for the query is usually
 * ready sooner than the count.
 *
 * We want to make sure `count` does not hold back the query results for too
 * long after docs are returned.
 */
export const COUNT_MAX_TIME_MS_CAP = 5000;

/**
 * The key we use to persist the user selected maximum documents per page for
 * other tabs or for the next application start.
 * Exported only for test purpose
 */
export const MAX_DOCS_PER_PAGE_STORAGE_KEY = 'compass_crud-max_docs_per_page';

/**
 * The key we use to persist the user selected document view for other tabs or
 * for the next application start.
 * Exported only for test purpose
 */
export const DOCUMENT_VIEW_STORAGE_KEY = 'compass_crud-document_view';

export type CrudStoreOptions = Pick<
  CollectionTabPluginMetadata,
  | 'query'
  | 'isReadonly'
  | 'namespace'
  | 'isTimeSeries'
  | 'isSearchIndexesSupported'
  | 'sourceName'
> & {
  noRefreshOnConfigure?: boolean;
};

export type InsertCSFLEState = {
  state:
    | 'none'
    | 'no-known-schema'
    | 'incomplete-schema-for-cloned-doc'
    | 'has-known-schema'
    | 'csfle-disabled';
  encryptedFields?: string[];
};

export type WriteError = {
  message: string;
  info?: Record<string, unknown>;
  retryDisabled?: boolean;
};

type InsertState = {
  doc: null | Document;
  editorText: null | string;
  error?: WriteError;
  csfleState: InsertCSFLEState;
  mode: 'modifying' | 'error';
  insertView: InsertDocumentView;
  isOpen: boolean;
  isCommentNeeded: boolean;
  inProgress?: boolean;
};

type BulkUpdateState = {
  isOpen: boolean;
  updateText: string;
  preview: UpdatePreview;
  syntaxError?: Error;
  serverError?: Error;
  previewAbortController?: AbortController;
  isValidating: boolean;
  affected?: number;
  query?: Query;
};

export type TableState = {
  doc: Document | null;
  path: (string | number)[];
  types: TableHeaderType[];
  editParams: null | {
    colId: string | number;
    rowIndex: number;
  };
};

export type BulkDeleteState = {
  previews: Document[];
  status: 'open' | 'closed' | 'in-progress';
  affected?: number;
  query?: Query;
};

export function eligibleBulkQuery(
  displayed: Query | null,
  status: DOCUMENTS_STATUSES,
  applied: Query
): Query | undefined {
  if (
    !displayed ||
    status === DOCUMENTS_STATUS_FETCHING ||
    status === DOCUMENTS_STATUS_ERROR ||
    displayed.skip ||
    displayed.limit ||
    !isEmpty(displayed.project) ||
    !isEqual(displayed, applied)
  ) {
    return;
  }
  return displayed;
}

type CrudState = {
  displayedQuery: Query | null;
  ns: string;
  collection: string;
  abortController: AbortController | null;
  error: Error | null;
  docs: Document[] | null;
  start: number;
  end: number;
  page: number;
  version: string;
  view: DocumentView;
  count: number | null;
  insert: InsertState;
  bulkUpdate: BulkUpdateState;
  table: TableState;
  isDataLake: boolean;
  isReadonly: boolean;
  isTimeSeries: boolean;
  status: DOCUMENTS_STATUSES;
  lastCountRunMaxTimeMS: number;
  debouncingLoad: boolean;
  loadingCount: boolean;
  loadingMore: number;
  incompleteResult: boolean;
  shardKeys: null | BSONObject;
  resultId: number;
  isWritable: boolean;
  instanceDescription: string;
  isCollectionScan?: boolean;
  isSearchIndexesSupported: boolean;
  isUpdatePreviewSupported: boolean;
  bulkDelete: BulkDeleteState;
  docsPerPage: number;
  collectionStats: CollectionStats | null;
};

type CrudStoreActionsOptions = {
  actions: {
    [key in keyof CrudActions]: Listenable;
  };
};

class CrudStoreImpl
  extends BaseRefluxStore<CrudStoreOptions & CrudStoreActionsOptions>
  implements CrudActions
{
  mixins = [StateMixin.store<CrudState>()];
  listenables: unknown[];
  private savedIds = new Set<string>();

  // Should this be readonly? The existence of setState would imply that...
  // readonly state: Readonly<CrudState>
  declare state: CrudState;
  declare setState: (newState: Partial<CrudState>) => void;
  dataService: DataService;
  preferences: PreferencesAccess;
  localAppRegistry: Pick<AppRegistry, 'on' | 'emit' | 'removeListener'>;
  favoriteQueriesStorage?: FavoriteQueryStorage;
  recentQueriesStorage?: RecentQueryStorage;
  fieldStoreService: FieldStoreService;
  logger: Logger;
  track: TrackFunction;
  connectionInfoRef: ConnectionInfoRef;
  instance: MongoDBInstance;
  connectionScopedAppRegistry: ConnectionScopedAppRegistry<EmittedAppRegistryEvents>;
  queryBar: QueryBarService;
  collectionModel: Collection;
  insertViewRequestId = 0;
  insertDialogRequestId = 0;
  insertPending = false;
  refreshController?: AbortController;
  displayedSort?: Query['sort'];
  disposed = false;

  constructor(
    options: CrudStoreOptions & CrudStoreActionsOptions,
    services: Pick<
      DocumentsPluginServices,
      | 'instance'
      | 'dataService'
      | 'localAppRegistry'
      | 'preferences'
      | 'logger'
      | 'track'
      | 'connectionInfoRef'
      | 'fieldStoreService'
      | 'connectionScopedAppRegistry'
      | 'queryBar'
      | 'collection'
    > & {
      favoriteQueryStorage?: FavoriteQueryStorage;
      recentQueryStorage?: RecentQueryStorage;
    }
  ) {
    super(options);
    this.listenables = options.actions as any; // TODO: The types genuinely mismatch here
    this.favoriteQueriesStorage = services.favoriteQueryStorage;
    this.recentQueriesStorage = services.recentQueryStorage;
    this.dataService = services.dataService;
    this.localAppRegistry = services.localAppRegistry;
    this.preferences = services.preferences;
    this.logger = services.logger;
    this.track = services.track;
    this.connectionInfoRef = services.connectionInfoRef;
    this.instance = services.instance;
    this.fieldStoreService = services.fieldStoreService;
    this.connectionScopedAppRegistry = services.connectionScopedAppRegistry;
    this.queryBar = services.queryBar;
    this.collectionModel = services.collection;
  }

  getInitialState(): CrudState {
    const isDataLake = !!this.instance.dataLake.isDataLake;
    const isReadonly = !!this.options.isReadonly;

    return {
      ns: this.options.namespace,
      collection: toNS(this.options.namespace).collection,
      abortController: null,
      error: null,
      docs: [],
      start: 0,
      version: this.instance.build.version,
      end: 0,
      page: 0,
      view: this.getInitialDocumentView(),
      count: null,
      insert: this.getInitialInsertState(),
      bulkUpdate: this.getInitialBulkUpdateState(),
      bulkDelete: this.getInitialBulkDeleteState(),
      table: this.getInitialTableState(),
      isDataLake,
      isReadonly,
      isTimeSeries: !!this.options.isTimeSeries,
      status: DOCUMENTS_STATUS_INITIAL,
      displayedQuery: null,
      debouncingLoad: false,
      loadingCount: false,
      loadingMore: 0,
      incompleteResult: false,
      lastCountRunMaxTimeMS: COUNT_MAX_TIME_MS_CAP,
      shardKeys: null,
      resultId: resultId(),
      isWritable: this.instance.isWritable,
      instanceDescription: this.instance.description,
      isCollectionScan: false,
      isSearchIndexesSupported:
        this.options.isSearchIndexesSupported ||
        (!this.collectionModel.isView &&
          !!this.instance.isSearchIndexesSupported),
      isUpdatePreviewSupported:
        this.instance.topologyDescription.type !== 'Single',
      docsPerPage: this.getInitialDocsPerPage(),
      collectionStats: extractCollectionStats(this.collectionModel),
    };
  }

  getInitialDocumentView(): DocumentView {
    const view = localStorage.getItem(DOCUMENT_VIEW_STORAGE_KEY);
    if (DOCUMENT_VIEWS.includes(view as DocumentView)) {
      return view as DocumentView;
    }
    return 'List';
  }

  getInitialDocsPerPage(): number {
    const lastUsedDocsPerPageString = localStorage.getItem(
      MAX_DOCS_PER_PAGE_STORAGE_KEY
    );
    const lastUsedDocsPerPage = lastUsedDocsPerPageString
      ? parseInt(lastUsedDocsPerPageString)
      : null;
    return Math.min(
      lastUsedDocsPerPage ?? DEFAULT_NUM_PAGE_DOCS,
      MAX_NUM_PAGE_DOCS
    );
  }

  /**
   * Get the initial insert state.
   *
   * @returns {Object} The initial insert state.
   */
  getInitialInsertState(): InsertState {
    return {
      doc: null,
      editorText: null,
      csfleState: { state: 'none' },
      mode: MODIFYING,
      insertView: 'shell',
      isOpen: false,
      isCommentNeeded: true,
    };
  }

  getInitialBulkUpdateState(): BulkUpdateState {
    return {
      isOpen: false,
      updateText: INITIAL_BULK_UPDATE_TEXT,
      preview: {
        changes: [],
      },
      syntaxError: undefined,
      serverError: undefined,
      isValidating: false,
    };
  }

  getInitialBulkDeleteState(): BulkDeleteState {
    return {
      previews: [],
      status: 'closed',
      affected: 0,
    };
  }

  /**
   * Get the initial table state.
   *
   * @returns {Object} The initial table state.
   */
  getInitialTableState(): TableState {
    return {
      doc: null,
      path: [],
      types: [],
      editParams: null,
    };
  }

  /**
   * Returns the current view in the format used for telemetry
   * ('list', 'json', 'table'). Grouped here so that this is easy
   * to update if the labels change at some point.
   */
  modeForTelemetry() {
    return this.state.view.toLowerCase() as Lowercase<DocumentView>;
  }

  copyToClipboard(doc: Document, format: CopyDocumentFormat = 'ejson') {
    this.track(
      'Document Copied',
      { mode: this.modeForTelemetry(), format },
      this.connectionInfoRef.current
    );
    const str =
      format === 'ejson'
        ? canonicalEJSON(doc.generateObject())
        : doc.toShellSyntax();
    void navigator.clipboard.writeText(str);
  }

  getWriteError(error: Error): WriteError {
    return {
      message: error.message,
      info: (error as MongoServerError).errInfo,
    };
  }

  updateMaxDocumentsPerPage(requested: number) {
    const docsPerPage = Math.min(requested, MAX_NUM_PAGE_DOCS);
    const previousDocsPerPage = this.state.docsPerPage;
    localStorage.setItem(MAX_DOCS_PER_PAGE_STORAGE_KEY, String(docsPerPage));
    this.setState({
      docsPerPage,
    });
    if (previousDocsPerPage !== docsPerPage) {
      void this.refreshDocuments();
    }
  }

  /**
   * Remove the provided document from the collection.
   *
   * @param {Document} doc - The hadron document.
   */
  async removeDocument(doc: Document) {
    if (doc.writePending || doc.isJSONEditing) return;
    this.track(
      'Document Deleted',
      { mode: this.modeForTelemetry() },
      this.connectionInfoRef.current
    );
    const { resultId, shardKeys, ns } = this.state;
    if (doc.get('_id')) {
      doc.onRemoveStart();
      try {
        const query = doc.getQueryForOriginalKeysAndValuesForSpecifiedKeys({
          alwaysIncludeKeys: [
            ['_id'],
            ...Object.keys(shardKeys ?? {}).map((key) => key.split('.')),
          ],
        });
        const result = await this.dataService.deleteOne(
          ns,
          Object.fromEntries(
            Object.entries(query).map(([key, value]) => [
              key,
              key === '$expr' ? value : { $eq: value },
            ])
          ),
          { collation: { locale: 'simple' } }
        );
        if (!result.acknowledged) {
          throw new Error('The delete was not acknowledged.');
        }
        if (result.deletedCount === 0) {
          throw new Error('The document was modified or deleted.');
        }
        // emit on the document(list view) and success state(json view)
        doc.onRemoveSuccess();
        const payload = { view: this.state.view, ns: this.state.ns };
        this.localAppRegistry.emit('document-deleted', payload);
        this.connectionScopedAppRegistry.emit('document-deleted', payload);
        const docs = this.replaceVisibleDocument(doc, resultId);
        if (docs) {
          this.setState({
            docs,
            count:
              this.state.count === null
                ? null
                : Math.max(this.state.count - 1, 0),
            start: docs.length ? this.state.start : 0,
            end: docs.length ? this.state.end - 1 : 0,
          });
        }
      } catch (error) {
        // emit on the document(list view) and success state(json view)
        doc.onRemoveError(error as Error);
        this.trigger(this.state);
      }
    } else {
      doc.onRemoveError(DELETE_ERROR);
      this.trigger(this.state);
    }
  }

  /**
   * Ensure that updating the given document is allowed
   * (currently only in the sense that for CSFLE-enabled clients,
   * there is no risk of writing back unencrypted data).
   * If this is not the case, returns false and emit `update-error`
   * on the document object.
   *
   * @param {string} ns The collection namespace
   * @param {Document} doc A HadronDocument instance
   * @returns {boolean} Whether updating is allowed.
   */
  async _verifyUpdateAllowed(ns: string, doc: Document) {
    if (this.dataService.getCSFLEMode?.() === 'enabled') {
      // Editing the document and then being informed that
      // doing so is disallowed might not be great UX, but
      // since we are mostly targeting typical FLE2 use cases,
      // it's probably not worth spending too much time on this.
      const isAllowed = await this.dataService.isUpdateAllowed?.(
        ns,
        doc.generateOriginalObject()
      );
      if (!isAllowed) {
        doc.onUpdateError(
          new Error(
            'Update blocked as it could unintentionally write unencrypted data due to a missing or incomplete schema.'
          )
        );
        return false;
      }
    }
    return true;
  }

  private recordSavedDocument(
    doc: Document,
    result: number,
    saved: BSONObject
  ) {
    const {
      displayedQuery,
      docs,
      isDataLake,
      isReadonly,
      isTimeSeries,
      loadingMore,
      resultId: current,
      shardKeys,
    } = this.state;
    if (
      current !== result ||
      !loadingMore ||
      !docs?.includes(doc) ||
      isDataLake ||
      isReadonly ||
      isTimeSeries ||
      this.options.sourceName ||
      !shardKeys ||
      !isEmpty(shardKeys) ||
      !isEmpty(displayedQuery?.project)
    ) {
      return;
    }
    const key = documentIdKey(saved._id);
    if (key !== undefined) this.savedIds.add(key);
  }

  /**
   * Update the provided document unless the elements being changed were
   * changed in the background. If the elements being changed were changed
   * in the background, block the update.
   *
   * @param {Document} doc - The hadron document.
   */
  async updateDocument(doc: Document) {
    if (doc.writePending || doc.isJSONEditing || doc.markedForDeletion) return;
    doc.completeEdits();
    if (doc.getInvalidElements().size) {
      doc.onUpdateError(new Error('The document contains invalid fields.'));
      return;
    }
    this.track(
      'Document Updated',
      { mode: this.modeForTelemetry() },
      this.connectionInfoRef.current
    );
    const { resultId } = this.state;
    try {
      doc.onUpdateStart();
      // We add the shard keys here, if there are any, because that is
      // required for updated documents in sharded collections.
      const { query, updateDoc } =
        doc.generateUpdateUnlessChangedInBackgroundQuery(
          // '.' in shard keys means nested doc
          {
            alwaysIncludeKeys: Object.keys(this.state.shardKeys || {}).map(
              (key) => key.split('.')
            ),
          }
        );
      this.logger.debug('Performing findOneAndUpdate', { query, updateDoc });

      if (Object.keys(updateDoc).length === 0) {
        doc.onUpdateError(EMPTY_UPDATE_ERROR);
        return;
      }

      if (!(await this._verifyUpdateAllowed(this.state.ns, doc))) {
        // _verifyUpdateAllowed emitted update-error
        return;
      }
      const [error, d] = await findAndModifyWithFLEFallback(
        this.dataService,
        this.state.ns,
        query,
        updateDoc,
        'update'
      );

      if (error) {
        if (
          error.codeName === 'InvalidPipelineOperator' &&
          error.message.match(/\$[gs]etField/)
        ) {
          const nbsp = '\u00a0';
          error.message += ` (Updating fields whose names contain dots or start with $ require MongoDB${nbsp}5.0 or above.)`;
        }
        doc.onUpdateError(error as Error);
      } else if (d) {
        this.recordSavedDocument(doc, resultId, d);
        doc.onUpdateSuccess(d);
        this.connectionScopedAppRegistry.emit('documents-refreshed', {
          ns: this.state.ns,
        });
        const docs = this.replaceVisibleDocument(doc, resultId, d);
        if (docs) {
          this.setState({ docs });
        }
      } else {
        doc.onUpdateBlocked();
      }
    } catch (err: any) {
      doc.onUpdateError(
        new Error(
          `An error occured when attempting to update the document: ${String(
            err.message
          )}`
        )
      );
    }
  }

  /**
   * Replace the document in the database with the provided document.
   *
   * @param {Document} doc - The hadron document.
   */
  async replaceDocument(
    doc: Document,
    options?: { replacement: BSONObject; force: boolean }
  ) {
    if (
      doc.writePending ||
      doc.markedForDeletion ||
      (doc.isJSONEditing && !options)
    )
      return;
    doc.completeEdits();
    if (doc.getInvalidElements().size) {
      doc.onUpdateError(new Error('The document contains invalid fields.'));
      return;
    }
    this.track(
      'Document Updated',
      { mode: this.modeForTelemetry() },
      this.connectionInfoRef.current
    );
    const { resultId } = this.state;
    try {
      doc.onUpdateStart();

      if (!(await this._verifyUpdateAllowed(this.state.ns, doc))) {
        // _verifyUpdateAllowed emitted update-error
        return;
      }

      const guarded = options && !options.force;
      const object = options
        ? { ...options.replacement }
        : doc.generateObject();
      const original = doc.doc;
      const queryKeyInclusionOptions: Mutable<
        Parameters<
          typeof doc.getQueryForOriginalKeysAndValuesForSpecifiedKeys
        >[0]
      > = {
        alwaysIncludeKeys: [
          ['_id'],
          // '.' in shard keys means nested doc
          ...Object.keys(this.state.shardKeys || {}).map((key) =>
            key.split('.')
          ),
        ],
      };

      const csfleEnabled = this.dataService.getCSFLEMode?.() === 'enabled';
      if (csfleEnabled) {
        const knownSchemaForCollection =
          await this.dataService.knownSchemaForCollection(this.state.ns);

        if (
          guarded &&
          knownSchemaForCollection.encryptedFields.encryptedFields.length
        ) {
          throw new Error(
            'Cannot verify the original document for a JSON replacement on this encrypted collection.'
          );
        }

        // The find/query portion will typically exclude encrypted fields,
        // because those cannot be queried to make sure that the original
        // value matches the current one; however, if we know that the
        // field is equality-searchable, we can (and should) still include it.
        queryKeyInclusionOptions.includableEncryptedKeys =
          knownSchemaForCollection.encryptedFields.equalityQueryableEncryptedFields;

        if (
          object.__safeContent__ &&
          isEqual(
            object.__safeContent__,
            doc.generateOriginalObject().__safeContent__
          ) &&
          knownSchemaForCollection.hasSchema
        ) {
          // SERVER-66662 blocks writes of __safeContent__ for queryable-encryption-enabled
          // collections. We remove it unless it was edited, in which case we assume that the
          // user really knows what they are doing.
          delete object.__safeContent__;
        }
      }

      const identity = doc.getQueryForOriginalKeysAndValuesForSpecifiedKeys(
        queryKeyInclusionOptions
      );
      let error: ErrorOrResult[0];
      let d: BSONObject | null | undefined;
      if (options && (!csfleEnabled || guarded)) {
        if (!Object.hasOwn(original, '_id')) {
          throw new Error(
            'Cannot replace documents that do not have an _id field.'
          );
        }
        const { $expr, ...keys } = identity;
        const identityQuery = Object.fromEntries(
          Object.entries(keys).map(([key, value]) => [key, { $eq: value }])
        );
        if (guarded && depthOf(original) > MAX_GUARDED_DEPTH) {
          doc.onUpdateBlocked('guard-unavailable');
          return;
        }
        const precondition = guarded ? unchangedDocument(original) : undefined;
        if (precondition && !canSendWith(precondition, object)) {
          doc.onUpdateBlocked('guard-unavailable');
          return;
        }
        const expression =
          $expr && precondition
            ? { $and: [$expr, precondition] }
            : ($expr ?? precondition);
        const query = {
          ...identityQuery,
          ...(expression ? { $expr: expression } : {}),
        };
        d = await this.dataService.findOneAndReplace(
          this.state.ns,
          query,
          object,
          {
            returnDocument: 'after',
            promoteValues: false,
            bsonRegExp: true,
            collation: { locale: 'simple' },
          }
        );
      } else {
        this.logger.debug('Performing findOneAndReplace', {
          query: identity,
          object,
        });
        [error, d] = await findAndModifyWithFLEFallback(
          this.dataService,
          this.state.ns,
          identity,
          object,
          'replace'
        );
      }
      if (error) {
        doc.onUpdateError(error as Error);
      } else if (d) {
        this.recordSavedDocument(doc, resultId, d);
        doc.onUpdateSuccess(d);
        this.connectionScopedAppRegistry.emit('documents-refreshed', {
          ns: this.state.ns,
        });
        const docs = this.replaceVisibleDocument(doc, resultId, d);
        if (docs) {
          this.setState({ docs });
        }
      } else {
        doc.onUpdateBlocked(
          guarded && hasReorderedKeys(original)
            ? 'guard-unavailable'
            : 'conflict'
        );
      }
    } catch (error) {
      doc.onUpdateError(
        error instanceof Error ? error : new Error(String(error))
      );
    }
  }

  /**
   * Set if the default comment should be displayed.
   *
   * @param {Boolean} isCommentNeeded - Is a comment needed or not.
   */
  updateComment(isCommentNeeded: boolean) {
    const insert = { ...this.state.insert, isCommentNeeded };
    this.setState({ insert });
  }

  replaceVisibleDocument(
    doc: Document,
    resultId: number,
    replacement?: BSONObject
  ): Document[] | undefined {
    if (
      this.state.resultId !== resultId ||
      this.state.status === DOCUMENTS_STATUS_FETCHING ||
      !this.state.docs
    ) {
      return;
    }
    const index = this.state.docs.indexOf(doc);
    if (index === -1) {
      return;
    }
    const docs = [...this.state.docs];
    docs.splice(
      index,
      1,
      ...(replacement ? [new HadronDocument(replacement)] : [])
    );
    return docs;
  }

  publishBatch(
    batch: PageBatch,
    page: number,
    status: DOCUMENTS_STATUSES,
    shardKeys = this.state.shardKeys,
    displayedQuery = this.state.displayedQuery
  ) {
    const { first, remaining } = batch;
    // Merge into the live page so an edit or deletion during getMore survives.
    if (first) this.savedIds.clear();
    const visible = this.state.docs ?? [];
    const docs = first
      ? batch.docs
      : batch.docs.length
        ? appendDocuments(visible, batch.docs, this.savedIds)
        : visible;
    const offset = page * this.state.docsPerPage;
    this.setState({
      ...(first
        ? {
            status,
            displayedQuery,
            page,
            shardKeys,
            table: this.getInitialTableState(),
            resultId: resultId(),
            debouncingLoad: false,
          }
        : {}),
      docs,
      start: docs.length ? offset + 1 : 0,
      end: docs.length ? offset + docs.length : 0,
      loadingMore: remaining,
      ...(!remaining ? { incompleteResult: false } : {}),
      abortController: remaining
        ? this.state.abortController
        : this.state.loadingCount
          ? (this.refreshController ?? null)
          : null,
    });
    if (first) this.updateFieldsFromResult(this.state.ns, docs[0]);
  }

  /**
   * When the next page button is clicked, need to load the next 20 documents.
   *
   * @param {Number} page - The page that is being shown.
   */
  async getPage(page: number) {
    const { ns, status, docsPerPage } = this.state;

    if (page < 0) {
      return;
    }

    if (
      status === DOCUMENTS_STATUS_FETCHING ||
      status === DOCUMENTS_STATUS_ERROR
    ) {
      return;
    }

    const {
      filter,
      limit,
      sort,
      hint,
      project: projection,
      collation,
      maxTimeMS,
      skip: _skip = 0,
    } = this.state.displayedQuery ?? this.queryBar.getLastAppliedQuery('crud');

    const offset = page * docsPerPage;
    const skip = _skip + offset;

    // nextPageCount will be the number of docs to load
    let nextPageCount = docsPerPage;

    // Make sure we don't go past the limit if a limit is set
    if (limit) {
      const remaining = limit - offset;
      if (remaining < 1) {
        return;
      }
      if (remaining < nextPageCount) {
        nextPageCount = remaining;
      }
    }

    if (this.state.loadingMore) this.state.abortController?.abort();
    const abortController = new AbortController();
    const signal = abortController.signal;

    const opts = {
      skip,
      limit: nextPageCount,
      hint: hint ?? undefined,
      sort: this.state.displayedQuery
        ? (this.displayedSort ?? undefined)
        : (sort ?? undefined),
      projection: projection ?? undefined,
      collation: queryCollation(collation),
      maxTimeMS: capMaxTimeMSAtPreferenceLimit(this.preferences, maxTimeMS),
      promoteValues: false,
      bsonRegExp: true,
    };

    this.setState({
      loadingMore: 0,
      status: DOCUMENTS_STATUS_FETCHING,
      abortController,
      error: null,
      debouncingLoad: true,
    });

    const cancelDebounceLoad = this.debounceLoading(abortController);

    let published = false;
    try {
      await fetchDocuments(
        this.dataService,
        this.preferences.getPreferences().trackUsageStatistics
          ? this.track
          : undefined,
        this.state.version,
        this.state.isDataLake,
        ns,
        filter ?? {},
        opts,
        { abortSignal: signal },
        (batch) => {
          if (signal.aborted) return;
          cancelDebounceLoad();
          published = true;
          this.publishBatch(batch, page, DOCUMENTS_STATUS_FETCHED_PAGINATION);
        }
      );
    } catch (error) {
      if (signal.aborted) return;
      if (published) {
        this.keepIncompleteResult(
          this.state.loadingCount ? (this.refreshController ?? null) : null
        );
        return;
      }
      this.setState({
        error: error instanceof Error ? error : new Error(String(error)),
        debouncingLoad: false,
        loadingMore: 0,
        status: DOCUMENTS_STATUS_ERROR,
        docs: [],
        start: 0,
        end: 0,
        page,
        table: this.getInitialTableState(),
        resultId: resultId(),
        abortController: this.state.loadingCount
          ? (this.refreshController ?? null)
          : null,
      });
    } finally {
      cancelDebounceLoad();
    }
  }

  /**
   * Closing the insert document dialog just resets the state to the default.
   */
  closeInsertDocumentDialog() {
    ++this.insertDialogRequestId;
    this.track(
      'Document Insert Cancelled',
      { mode: insertModeForTelemetry(this.state.insert.insertView) },
      this.connectionInfoRef.current
    );
    this.setState({
      insert: this.getInitialInsertState(),
    });
  }

  /**
   * Closing the bulk update dialog just resets the state to the default.
   */
  closeBulkUpdateModal() {
    this.state.bulkUpdate.previewAbortController?.abort();
    this.setState({ bulkUpdate: this.getInitialBulkUpdateState() });
  }

  /**
   * Open the insert document dialog.
   *
   * @param {Object} doc - The document to insert.
   * @param {Boolean} clone - Whether this is a clone operation.
   */
  async openInsertDocumentDialog(doc: BSONObject, clone = false) {
    this.localAppRegistry.emit('collection-tab-interacted');
    const requestId = ++this.insertDialogRequestId;
    const hadronDoc = new HadronDocument(doc);

    if (clone) {
      this.track(
        'Document Cloned',
        { mode: this.modeForTelemetry() },
        this.connectionInfoRef.current
      );
      // We need to remove the _id or we will get an duplicate key error on
      // insert, and we currently do not allow editing of the _id field.
      for (const element of hadronDoc.elements) {
        if (element.currentKey === '_id') {
          hadronDoc.elements.remove(element);
          break;
        }
      }
    }

    const csfleState: InsertState['csfleState'] = { state: 'none' };
    const dataServiceCSFLEMode = this.dataService.getCSFLEMode?.();
    if (dataServiceCSFLEMode === 'enabled') {
      // Show a warning if this is a CSFLE-enabled connection but this
      // collection does not have a schema.
      const {
        hasSchema,
        encryptedFields: { encryptedFields },
      } = await this.dataService.knownSchemaForCollection(this.state.ns);
      if (encryptedFields.length > 0) {
        // This is for displaying encrypted fields to the user. We do not really
        // need to worry about the distinction between '.' as a nested-field
        // indicator and '.' as a literal part of a field name here, esp. since
        // automatic Queryable Encryption does not support '.' in field names at all.
        csfleState.encryptedFields = encryptedFields.map((field) =>
          field.join('.')
        );
      }
      if (!hasSchema) {
        csfleState.state = 'no-known-schema';
      } else if (
        !(await this.dataService.isUpdateAllowed?.(this.state.ns, doc))
      ) {
        csfleState.state = 'incomplete-schema-for-cloned-doc';
      } else {
        csfleState.state = 'has-known-schema';
      }
    } else if (dataServiceCSFLEMode === 'disabled') {
      csfleState.state = 'csfle-disabled';
    }

    if (requestId !== this.insertDialogRequestId || this.disposed) {
      return;
    }
    const insertView = 'shell';

    this.setState({
      insert: {
        doc: hadronDoc,
        editorText: serializeInsertDocument(insertView, hadronDoc),
        insertView,
        error: undefined,
        csfleState,
        mode: MODIFYING,
        isOpen: true,
        ...(this.insertPending ? { inProgress: true } : {}),
        isCommentNeeded: true,
      },
    });
  }

  getBulkQuery(): Query | undefined {
    if (this.disposed || this.state.incompleteResult) return;
    return eligibleBulkQuery(
      this.state.displayedQuery,
      this.state.status,
      this.queryBar.getLastAppliedQuery('crud')
    );
  }

  async openBulkUpdateModal(updateText?: string) {
    const query = this.getBulkQuery();
    if (!query) {
      return;
    }
    this.track(
      'Bulk Update Opened',
      {
        isUpdatePreviewSupported: this.state.isUpdatePreviewSupported,
      },
      this.connectionInfoRef.current
    );

    this.state.bulkUpdate.previewAbortController?.abort();
    const text = updateText ?? INITIAL_BULK_UPDATE_TEXT;
    this.setState({
      bulkUpdate: {
        ...this.getInitialBulkUpdateState(),
        updateText: text,
        query,
        affected: this.state.count ?? undefined,
        isOpen: true,
        isValidating: true,
      },
    });
    await this.updateBulkUpdatePreview(text);
  }

  async updateBulkUpdatePreview(updateText: string) {
    const { query, isOpen } = this.state.bulkUpdate;
    if (!query || !isOpen) {
      return;
    }
    this.state.bulkUpdate.previewAbortController?.abort();
    const abortController = new AbortController();

    // Store the text and abort controller before awaiting anything so that
    // other calls can see them and runBulkUpdate is blocked until this settles
    this.setState({
      bulkUpdate: {
        ...this.state.bulkUpdate,
        updateText,
        previewAbortController: abortController,
        isValidating: true,
      },
    });

    // Don't try and calculate the update preview if we know it won't work. Just
    // see if the update will parse.
    if (!this.state.isUpdatePreviewSupported) {
      try {
        await parseShellBSON(updateText);
      } catch (err: any) {
        if (abortController.signal.aborted) {
          return;
        }

        this.setState({
          bulkUpdate: {
            ...this.state.bulkUpdate,
            updateText,
            preview: {
              changes: [],
            },
            serverError: undefined,
            syntaxError: err,
            previewAbortController: undefined,
            isValidating: false,
          },
        });
        return;
      }

      if (abortController.signal.aborted) {
        return;
      }

      // if there's no syntax error, then just clear it
      this.setState({
        bulkUpdate: {
          ...this.state.bulkUpdate,
          updateText,
          preview: {
            changes: [],
          },
          serverError: undefined,
          syntaxError: undefined,
          previewAbortController: undefined,
          isValidating: false,
        },
      });

      return;
    }

    let update: BSONObject | BSONObject[];
    try {
      update = await parseShellBSON(updateText);
    } catch (err: any) {
      if (abortController.signal.aborted) {
        // ignore this result because it is stale
        return;
      }

      this.setState({
        bulkUpdate: {
          ...this.state.bulkUpdate,
          updateText,
          preview: {
            changes: [],
          },
          serverError: undefined,
          syntaxError: err,
          previewAbortController: undefined,
          isValidating: false,
        },
      });

      return;
    }

    if (abortController.signal.aborted) {
      // don't kick off an expensive query if we're already aborted anyway
      return;
    }

    const { ns } = this.state;
    const { filter = {}, collation, hint } = query;

    let preview;
    try {
      preview = await this.dataService.previewUpdate(ns, filter, update, {
        sample: 3,
        collation: queryCollation(collation),
        hint: hint ?? undefined,
        abortSignal: abortController.signal,
      });
    } catch (err: any) {
      if (abortController.signal.aborted) {
        // ignore this result because it is stale
        return;
      }

      this.setState({
        bulkUpdate: {
          ...this.state.bulkUpdate,
          updateText,
          preview: {
            changes: [],
          },
          serverError: err,
          syntaxError: undefined,
          previewAbortController: undefined,
          isValidating: false,
        },
      });

      return;
    }

    if (abortController.signal.aborted) {
      // ignore this result because it is stale
      return;
    }

    this.setState({
      bulkUpdate: {
        ...this.state.bulkUpdate,
        updateText,
        preview,
        serverError: undefined,
        syntaxError: undefined,
        previewAbortController: undefined,
        isValidating: false,
      },
    });
  }

  async runBulkUpdate() {
    const {
      isOpen,
      isValidating,
      syntaxError,
      serverError,
      query,
      updateText,
      affected,
    } = this.state.bulkUpdate;
    if (
      this.disposed ||
      this.state.incompleteResult ||
      !isOpen ||
      !query ||
      isValidating ||
      syntaxError ||
      serverError
    ) {
      return;
    }

    const { ns } = this.state;
    const { filter = {}, collation, hint } = query;
    const writeOptions = {
      collation: queryCollation(collation),
      hint: hint ?? undefined,
    };
    this.track(
      'Bulk Update Executed',
      {
        isUpdatePreviewSupported: this.state.isUpdatePreviewSupported,
        has_filter: Object.keys(filter).length > 0,
      },
      this.connectionInfoRef.current
    );
    this.closeBulkUpdateModal();

    let update;
    try {
      update = await parseShellBSON(updateText);
    } catch {
      return;
    }

    if (this.disposed) {
      return;
    }
    openBulkUpdateProgressToast({ affectedDocuments: affected });

    try {
      const result = await this.dataService.updateMany(
        ns,
        filter,
        update,
        writeOptions
      );
      void this.recentQueriesStorage
        ?.saveQuery({
          _ns: ns,
          filter,
          ...(collation && { collation }),
          ...(hint && { hint }),
          update,
        })
        .catch(() => {});
      this.connectionScopedAppRegistry.emit('documents-refreshed', { ns });
      openBulkUpdateSuccessToast({
        affectedDocuments: result.acknowledged
          ? result.modifiedCount
          : undefined,
        matchedDocuments: result.acknowledged ? result.matchedCount : undefined,
        onRefresh: this.disposed ? undefined : refreshToastAction(this),
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      openBulkUpdateFailureToast({ error });

      this.logger.log.error(
        mongoLogId(1_001_000_269),
        'Bulk Update Documents',
        `Update operation failed: ${error.message}`,
        error
      );
    }
  }

  /**
   * Open an import file dialog from compass-import-export-plugin.
   * Emits a global app registry event the plugin listens to.
   */
  openImportFileDialog() {
    this.connectionScopedAppRegistry.emit('open-import', {
      namespace: this.state.ns,
      origin: 'empty-state',
    });
  }

  /**
   * Open an export file dialog from compass-import-export-plugin.
   * Emits a global app registry event the plugin listens to.
   */
  openExportFileDialog(exportFullCollection?: boolean) {
    const { filter, project, collation, limit, skip, sort } =
      this.queryBar.getLastAppliedQuery('crud');

    this.connectionScopedAppRegistry.emit('open-export', {
      namespace: this.state.ns,
      query: { filter, project, collation, limit, skip, sort },
      exportFullCollection,
      origin: 'crud-toolbar',
    });
  }

  /**
   * Switch between the list, JSON, and shell views when inserting through the
   * Insert Document modal.
   *
   * The `list` (Hadron Document) view is only available for a single document,
   * so it converts between the structured `doc` and the editor text. For the
   * text views it just converts `editorText` between EJSON and shell syntax.
   *
   * @param {String} view - view we are switching to.
   */
  async toggleInsertDocumentView(view: InsertDocumentView) {
    if (this.insertPending) {
      return;
    }
    const { insertView: from, doc, editorText } = this.state.insert;
    const requestId = ++this.insertViewRequestId;
    // Conversion is async, so the dialog may have been closed, edited or
    // switched again by the time it finishes, and writing the result would undo that
    const hasInsertChanged = () => {
      const current = this.state.insert;
      return (
        requestId !== this.insertViewRequestId ||
        this.insertPending ||
        !current.isOpen ||
        current.insertView !== from ||
        current.editorText !== editorText ||
        current.doc !== doc
      );
    };
    const common: Pick<
      InsertState,
      'error' | 'csfleState' | 'mode' | 'isOpen' | 'isCommentNeeded'
    > = {
      error: undefined,
      csfleState: this.state.insert.csfleState,
      mode: MODIFYING,
      isOpen: true,
      isCommentNeeded: this.state.insert.isCommentNeeded,
    };

    const converted = await this.convertInsertDocument(
      from,
      view,
      doc,
      editorText
    );
    if (hasInsertChanged()) {
      return;
    }
    this.setState({
      insert: { ...common, insertView: view, ...converted },
    });
  }

  async convertInsertDocument(
    from: InsertDocumentView,
    to: InsertDocumentView,
    doc: InsertState['doc'],
    editorText: InsertState['editorText']
  ): Promise<Pick<InsertState, 'doc' | 'editorText'>> {
    if (to === 'list') {
      return {
        doc: editorText ? await parseInsertDocument(from, editorText) : doc,
        editorText,
      };
    }
    return {
      doc,
      editorText:
        from === 'list'
          ? serializeInsertDocument(to, doc)
          : await convertInsertText(from, to, editorText ?? ''),
    };
  }

  /**
   * As we are editing a document in the Insert Document Dialog, update the
   * state with the inputted text (EJSON or shell syntax).
   *
   * @param {String} value - text we are updating.
   */
  updateInsertDocText(value: string | null) {
    if (this.insertPending) {
      return;
    }
    this.setState({
      insert: {
        doc: new Document({}),
        editorText: value,
        insertView: this.state.insert.insertView,
        error: undefined,
        csfleState: this.state.insert.csfleState,
        mode: MODIFYING,
        isOpen: true,
        isCommentNeeded: this.state.insert.isCommentNeeded,
      },
    });
  }

  insertMany() {
    return this.performInsert(true);
  }

  insertDocument() {
    return this.performInsert(false);
  }

  async performInsert(multiple: boolean) {
    const draft = this.state.insert;
    if (this.disposed || this.insertPending || draft.error?.retryDisabled) {
      return;
    }
    const { ns, view } = this.state;
    const { insertView, editorText, doc } = draft;
    const requestId = this.insertDialogRequestId;
    const insertMode = insertModeForTelemetry(insertView);
    const currentDialog = () =>
      requestId === this.insertDialogRequestId && !this.disposed;
    this.insertPending = true;
    this.setState({ insert: { ...draft, inProgress: true } });

    let docs: BSONObject[] = [];
    let inserted = 0;
    let refresh = false;
    let writeStarted = false;
    try {
      if (insertView === 'list') {
        if (!doc) {
          throw new Error('The provided definition is not a valid document.');
        }
        doc.completeEdits();
        docs = [doc.generateObject()];
      } else {
        const text = editorText ?? '';
        const parsed = multiple
          ? await parseInsertDocumentArray(insertView, text)
          : [
              new HadronDocument(
                assertPlainDocument(
                  await parseInsertDocumentText(insertView, text)
                )
              ),
            ];
        const schemaFields =
          this.fieldStoreService.getSchemaFieldsForNamespace(ns);
        const raw: unknown =
          insertView === 'json' && schemaFields ? JSON.parse(text) : undefined;
        docs = parsed.map((document, index) => {
          if (schemaFields) {
            const source: unknown =
              insertView === 'shell'
                ? document.doc
                : Array.isArray(raw)
                  ? raw[index]
                  : raw;
            if (isPlainDocument(source)) {
              document.preserveTypesFromSchema(schemaFields, source);
            }
          }
          return document.generateObject();
        });
      }
      if (!currentDialog()) {
        return;
      }
      writeStarted = true;
      refresh = multiple;
      const { acknowledged } = multiple
        ? await this.dataService.insertMany(ns, docs)
        : await this.dataService.insertOne(ns, docs[0]);
      refresh = true;
      if (acknowledged) {
        inserted = docs.length;
      } else {
        openToast('insert-document-unconfirmed', {
          title: 'Insert was sent',
          description: 'The server did not confirm the result.',
          variant: 'note',
          dismissible: true,
        });
      }
      this.track(
        'Document Inserted',
        { mode: insertMode, multiple: docs.length > 1 },
        this.connectionInfoRef.current
      );
      if (currentDialog()) {
        this.setState({ insert: this.getInitialInsertState() });
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.track(
        'Document Insert Failed',
        { mode: insertMode, multiple: docs.length > 1 },
        this.connectionInfoRef.current
      );

      const result = 'result' in error ? error.result : undefined;
      const count: unknown =
        result && typeof result === 'object' && 'insertedCount' in result
          ? result.insertedCount
          : undefined;
      const knownCount =
        typeof count === 'number' &&
        Number.isInteger(count) &&
        count >= 0 &&
        count <= docs.length;
      const canResume =
        knownCount &&
        'writeErrors' in error &&
        Array.isArray(error.writeErrors) &&
        error.writeErrors.length > 0 &&
        !('err' in error && error.err);
      if (canResume) {
        inserted = count;
      }
      const writeError = this.getWriteError(error);
      let remainingText = editorText;
      if (canResume && inserted > 0) {
        const remaining = docs.slice(inserted);
        remainingText =
          insertView === 'shell'
            ? (toJSString(remaining) ?? editorText)
            : canonicalEJSON(remaining);
        writeError.message = `${inserted} of ${docs.length} documents were inserted. ${writeError.message}`;
      } else if (
        writeStarted &&
        !canResume &&
        [
          'MongoBulkWriteError',
          'MongoNetworkError',
          'MongoNetworkTimeoutError',
          'MongoWriteConcernError',
        ].includes(error.name)
      ) {
        writeError.message = `${
          multiple
            ? 'The number of inserted documents'
            : 'Whether the document was inserted'
        } could not be confirmed. ${writeError.message}`;
        writeError.retryDisabled = true;
      }

      if (currentDialog()) {
        this.setState({
          insert: {
            ...draft,
            doc: multiple ? new Document({}) : draft.doc,
            editorText: remainingText,
            error: writeError,
            mode: ERROR,
            isOpen: true,
          },
        });
      } else if (!this.disposed) {
        openToast('insert-document-failed', {
          title: 'Insert failed',
          description: writeError.message,
          variant: 'warning',
          dismissible: true,
        });
      }
    } finally {
      this.insertPending = false;
      if (!this.disposed && this.state.insert.inProgress) {
        const { inProgress: _inProgress, ...insert } = this.state.insert;
        this.setState({ insert });
      }
    }

    if (!this.disposed && inserted > 0) {
      const insertedDocs = docs.slice(0, inserted);
      void this.fieldStoreService.updateFieldsFromDocuments(ns, insertedDocs);
      this.connectionScopedAppRegistry.emit('document-inserted', {
        ns,
        view,
        mode: insertView === 'list' ? 'default' : 'json',
        multiple: docs.length > 1,
        docs: insertedDocs,
      });
    }
    if (refresh) {
      this.refreshUnlessEditing();
    }
  }

  /** Whether loading the documents again would drop something */
  hasUnsavedEdits(includeUnchanged = true): boolean {
    // An error hides the documents, so nothing can be saved or cancelled
    if (this.state.status === DOCUMENTS_STATUS_ERROR) return false;
    return !!this.state.docs?.some(
      (doc) =>
        (includeUnchanged && doc.editing) ||
        doc.isModified() ||
        doc.modifiedEJSONString !== null
    );
  }

  /** For reloads that the user did not ask for in this tab */
  refreshUnlessEditing(refreshStats = false) {
    if (!this.hasUnsavedEdits()) {
      void this.refreshDocuments(false, refreshStats);
      return;
    }
    openToast(`documents-not-reloaded-${this.state.ns}`, {
      title: 'Documents were not reloaded',
      description: `You have unsaved edits in ${this.state.ns}. Save or cancel them, then refresh.`,
      variant: 'note',
      dismissible: true,
    });
  }

  /**
   * The user has drilled down into a new element.
   *
   * @param {HadronDocument} doc - The parent document.
   * @param {Element} element - The element being drilled into.
   * @param {Object} editParams - If we need to open a cell for editing, the coordinates.
   */
  drillDown(
    doc: Document,
    element: Element,
    editParams: TableState['editParams'] = null
  ) {
    this.setState({
      table: {
        path: this.state.table.path.concat([element.currentKey]),
        types: this.state.table.types.concat([element.currentType]),
        doc,
        editParams,
      },
    });
  }

  /**
   * The path of the table view has changed.
   *
   * @param {Array} path - A list of fieldnames and indexes.
   * @param {Array} types - A list of the types of each path segment.
   */
  pathChanged(path: (string | number)[], types: TableHeaderType[]) {
    this.setState({
      table: {
        doc: this.state.table.doc,
        editParams: this.state.table.editParams,
        path: path,
        types: types,
      },
    });
  }

  /**
   * The view has changed.
   */
  viewChanged(view: DocumentView) {
    if (view !== this.state.view) {
      this.track(
        'Document View Changed',
        { view: view.toLowerCase() as Lowercase<DocumentView> },
        this.connectionInfoRef.current
      );
    }
    localStorage.setItem(DOCUMENT_VIEW_STORAGE_KEY, view);
    this.setState({ view: view });
  }

  /**
   * Detect if it is safe to perform the count query optimisation where we
   * specify the _id_ index as the hint.
   */
  isCountHintSafe(query: { filter?: unknown }) {
    const { isTimeSeries } = this.state;

    if (isTimeSeries) {
      // timeseries collections don't have the _id_ filter, so we can't use the hint speedup
      return false;
    }

    if (query.filter && Object.keys(query.filter).length) {
      // we can't safely use the hint speedup if there's a filter
      return false;
    }

    return true;
  }

  /**
   * Checks if the initial query was not modified.
   *
   * @param {Object} query - The query to check.
   *
   * @returns {Boolean}
   */
  isInitialQuery(query: Query = {}): boolean {
    return (
      isEmpty(query.filter) &&
      isEmpty(query.project) &&
      isEmpty(query.collation)
    );
  }

  collectionStatsChanged(model: Collection) {
    this.setState({
      collectionStats: extractCollectionStats(model),
    });
  }

  /**
   * This function is called when the collection filter changes.
   */
  async refreshDocuments(onApply = false, refreshStats = false) {
    if (this.disposed) {
      return;
    }
    if (this.dataService && !this.dataService.isConnected()) {
      this.logger.log.warn(
        mongoLogId(1_001_000_072),
        'Documents',
        'Trying to refresh documents but dataService is disconnected'
      );
      return;
    }

    const { ns, docsPerPage } = this.state;
    const query = { ...this.queryBar.getLastAppliedQuery('crud') };
    this.state.abortController?.abort();
    this.refreshController?.abort();

    if (onApply) {
      const { isTimeSeries, isReadonly } = this.state;
      const { defaultSortOrder } = this.preferences.getPreferences();
      this.track(
        'Query Executed',
        {
          has_filter: !!query.filter && Object.keys(query.filter).length > 0,
          has_projection:
            !!query.project && Object.keys(query.project).length > 0,
          has_skip: (query.skip ?? 0) > 0,
          has_sort: !!query.sort && Object.keys(query.sort).length > 0,
          default_sort: !defaultSortOrder
            ? 'none'
            : /_id/.test(defaultSortOrder)
              ? '_id'
              : 'natural',
          has_limit: (query.limit ?? 0) > 0,
          has_collation: !!query.collation,
          changed_maxtimems: query.maxTimeMS !== DEFAULT_INITIAL_MAX_TIME_MS,
          collection_type: isTimeSeries
            ? 'time-series'
            : isReadonly
              ? 'readonly'
              : 'collection',
          used_regex: objectContainsRegularExpression(query.filter ?? {}),
          mode: this.modeForTelemetry(),
        },
        this.connectionInfoRef.current
      );
    }

    // pass the signal so that the queries can close their own cursors and
    // reject their promises
    const abortController = new AbortController();
    const signal = abortController.signal;
    this.refreshController = abortController;

    // Paging can cancel a partial result without cancelling its count.
    const pageController = new AbortController();
    const fetchShardingKeysOptions = {
      maxTimeMS: capMaxTimeMSAtPreferenceLimit(
        this.preferences,
        query.maxTimeMS
      ),
      signal,
    };

    const countOptions: Parameters<typeof countDocuments>[4] = {
      skip: query.skip,
      collation: queryCollation(query.collation),
      maxTimeMS: capMaxTimeMSAtPreferenceLimit(
        this.preferences,
        (query.maxTimeMS ?? 0) > COUNT_MAX_TIME_MS_CAP
          ? COUNT_MAX_TIME_MS_CAP
          : query.maxTimeMS
      ),
      signal,
      ...(query.hint
        ? {
            hint: query.hint,
          }
        : {}),
    };

    if (!countOptions.hint && this.isCountHintSafe(query)) {
      countOptions.hint = '_id_';
    }

    const isView = this.options.isReadonly && this.options.sourceName;
    // Default sort options that we allow to choose from in settings will have a
    // massive negative effect on the query performance for views and view-like
    // collections in all cases. To avoid that, we're not applying default sort
    // for those
    const allowDefaultSort = !isView && !this.options.isTimeSeries;

    const { defaultSortOrder } = this.preferences.getPreferences();

    this.setState({
      lastCountRunMaxTimeMS: countOptions.maxTimeMS,
      status: DOCUMENTS_STATUS_FETCHING,
      abortController: pageController,
      loadingMore: 0,
      error: null,
      count: null,
      loadingCount: true,
      debouncingLoad: true,
      isCollectionScan: false,
    });
    const cancelDebounceLoad = this.debounceLoading(pageController);

    let sort = query.sort;

    if (!sort && allowDefaultSort && defaultSortOrder) {
      sort = await validateSort(defaultSortOrder);
    }

    if (signal.aborted) {
      cancelDebounceLoad();
      return;
    }

    const findOptions = {
      sort: sort ?? undefined,
      projection: query.project ?? undefined,
      skip: query.skip,
      limit: docsPerPage,
      collation: queryCollation(query.collation),
      hint: query.hint ?? undefined,
      maxTimeMS: capMaxTimeMSAtPreferenceLimit(
        this.preferences,
        query.maxTimeMS
      ),
      promoteValues: false,
      bsonRegExp: true,
    };

    // only set limit if it's > 0, read-only views cannot handle 0 limit.
    if (query.limit && query.limit > 0) {
      countOptions.limit = query.limit;
      findOptions.limit = Math.min(docsPerPage, query.limit);
    }

    this.logger.log.info(
      mongoLogId(1_001_000_073),
      'Documents',
      'Refreshing documents',
      {
        ns,
        withFilter: !isEmpty(query.filter),
        findOptions,
        countOptions,
      }
    );

    // Only check if index was used if query filter or sort is not empty
    if (
      process.env.COMPASS_DISABLE_INSIGHTS !== '1' &&
      (!isEmpty(query.filter) || !isEmpty(query.sort))
    ) {
      void this.dataService
        .explainFind(ns, query.filter ?? {}, findOptions, {
          explainVerbosity: 'queryPlanner',
          abortSignal: signal,
        })
        .then((rawExplainPlan) => {
          if (signal.aborted || this.refreshController !== abortController) {
            return;
          }
          const explainPlan = new ExplainPlan(rawExplainPlan as Stage);
          this.setState({
            isCollectionScan: explainPlan.isCollectionScan,
          });
        })
        .catch(() => {
          // We are only fetching this to get information about index usage for
          // insight badge, if this fails for any reason, server, cancel, or
          // error parsing explan, we don't care and ignore it
        });
    }

    const finishCount = (count: number | null) => {
      if (signal.aborted) {
        return;
      }
      this.setState({
        count,
        loadingCount: false,
        ...(this.state.abortController === abortController &&
        this.state.status !== DOCUMENTS_STATUS_FETCHING
          ? { abortController: null }
          : {}),
      });
    };

    void countDocuments(
      this.dataService,
      this.preferences,
      ns,
      query.filter ?? {},
      countOptions,
      (err) => {
        this.logger.log.warn(
          mongoLogId(1_001_000_288),
          'Documents',
          'Failed to count documents',
          err
        );
      }
    ).then(finishCount, (err: unknown) => {
      if (!this.dataService.isCancelError(err)) {
        this.logger.log.warn(
          mongoLogId(1_001_000_288),
          'Documents',
          'Failed to count documents',
          err
        );
      }
      finishCount(null);
    });

    if (signal.aborted) {
      cancelDebounceLoad();
      return;
    }

    let published = false;
    let shardKeysKnown = true;
    const shardKeys = fetchShardingKeys(
      this.dataService,
      ns,
      fetchShardingKeysOptions,
      (err) => {
        shardKeysKnown = false;
        this.logger.log.warn(
          mongoLogId(1_001_000_075),
          'Documents',
          'Failed to fetch sharding keys',
          err
        );
      }
    );
    try {
      await Promise.all([
        shardKeys,
        fetchDocuments(
          this.dataService,
          this.preferences.getPreferences().trackUsageStatistics
            ? this.track
            : undefined,
          this.state.version,
          this.state.isDataLake,
          ns,
          query.filter ?? {},
          findOptions,
          { abortSignal: pageController.signal },
          async (batch) => {
            const keys = await shardKeys;
            if (signal.aborted || pageController.signal.aborted) return;
            if (batch.first) {
              cancelDebounceLoad();
              this.displayedSort = sort;
            }
            published = true;
            this.publishBatch(
              batch,
              0,
              this.isInitialQuery(query)
                ? DOCUMENTS_STATUS_FETCHED_INITIAL
                : DOCUMENTS_STATUS_FETCHED_CUSTOM,
              shardKeysKnown ? keys : null,
              query
            );
          }
        ),
      ]);
    } catch (error) {
      if (signal.aborted || pageController.signal.aborted) return;
      pageController.abort();
      abortController.abort();
      this.logger.log.error(
        mongoLogId(1_001_000_074),
        'Documents',
        'Failed to refresh documents',
        error
      );
      if (published) {
        this.keepIncompleteResult(null);
        return;
      }
      this.setState({
        error: error instanceof Error ? error : new Error(String(error)),
        status: DOCUMENTS_STATUS_ERROR,
        loadingMore: 0,
        abortController: null,
        count: null,
        loadingCount: false,
        debouncingLoad: false,
      });
    } finally {
      cancelDebounceLoad();
      // Paging can stop the tail without cancelling this refresh's stats.
      if (refreshStats && !signal.aborted) {
        this.connectionScopedAppRegistry.emit('documents-refreshed', { ns });
      }
    }
  }

  private keepIncompleteResult(abortController: AbortController | null) {
    this.state.bulkUpdate.previewAbortController?.abort();
    this.setState({
      incompleteResult: true,
      loadingMore: 0,
      debouncingLoad: false,
      abortController,
      ...(!abortController ? { loadingCount: false } : {}),
      bulkUpdate: this.getInitialBulkUpdateState(),
      bulkDelete: this.getInitialBulkDeleteState(),
    });
  }

  updateFieldsFromResult(ns: string, doc: Document | undefined) {
    if (doc) {
      const source = doc.elements.untouchedSource;
      void this.fieldStoreService.updateFieldsFromDocuments(ns, [
        source && !Array.isArray(source) ? source : doc.generateObject(),
      ]);
    }
  }

  cancelOperation() {
    if (this.state.loadingMore && !this.disposed) {
      this.state.abortController?.abort();
      this.setState({
        loadingMore: 0,
        abortController: this.state.loadingCount
          ? (this.refreshController ?? null)
          : null,
      });
      return;
    }
    const error = new Error('This operation was aborted');
    this.state.abortController?.abort(error);
    this.refreshController?.abort(error);
    this.refreshController = undefined;
    this.setState({
      abortController: null,
      loadingCount: false,
      debouncingLoad: false,
      loadingMore: 0,
      ...(this.state.status === DOCUMENTS_STATUS_FETCHING
        ? { status: DOCUMENTS_STATUS_ERROR, error }
        : {}),
    });
  }

  debounceLoading(controller: AbortController) {
    const timer = setTimeout(() => {
      if (this.state.abortController === controller) {
        this.setState({ debouncingLoad: false });
      }
    }, 200);
    return () => clearTimeout(timer);
  }

  hasProjection(query: BSONObject) {
    return !!(query.project && Object.keys(query.project).length > 0);
  }

  openCreateIndexModal() {
    this.localAppRegistry.emit('open-create-index-modal', {
      query: EJSON.serialize(this.queryBar.getLastAppliedQuery('crud')?.filter),
    });
  }

  openCreateSearchIndexModal() {
    this.localAppRegistry.emit('open-create-search-index-modal');
  }

  openBulkDeleteDialog() {
    const query = this.getBulkQuery();
    if (!query) {
      return;
    }
    this.track('Bulk Delete Opened', {}, this.connectionInfoRef.current);

    const previews = (this.state.docs ?? []).slice(0, 5).map((doc) => {
      const source = doc.elements.untouchedSource;
      return new Document(
        source && !Array.isArray(source) ? source : doc.generateOriginalObject()
      );
    });
    this.setState({
      bulkDelete: {
        query,
        previews,
        status: 'open',
        affected: this.state.count ?? undefined,
      },
    });
  }

  closeBulkDeleteDialog() {
    this.setState({ bulkDelete: this.getInitialBulkDeleteState() });
  }

  async runBulkDelete() {
    const { query, affected, status } = this.state.bulkDelete;
    if (
      this.disposed ||
      this.state.incompleteResult ||
      !query ||
      status !== 'open'
    ) {
      return;
    }
    const { ns, view } = this.state;
    const { filter = {}, collation, hint } = query;
    this.closeBulkDeleteDialog();

    const confirmation = await showConfirmation({
      title: 'Are you absolutely sure?',
      buttonText: `Delete ${affected ? `${affected} ` : ''} document${affected !== 1 ? 's' : ''}`,
      description: `This action can not be undone. This will permanently delete ${
        affected ?? 'an unknown number of'
      } document${affected !== 1 ? 's' : ''}.${collation ? ` Collation ${toJSString(collation)}.` : ''}`,
      warning:
        'The document list and count may not always reflect the latest updates in real time. This action will apply to all relevant documents, including those not currently visible, so please ensure they are handled safely.',
      variant: 'danger',
    });

    if (!confirmation || this.disposed || this.state.incompleteResult) {
      return;
    }
    openBulkDeleteProgressToast({ affectedDocuments: affected });
    try {
      const writeOptions = {
        collation: queryCollation(collation),
        hint: hint ?? undefined,
      };
      const result = await this.dataService.deleteMany(
        ns,
        filter,
        writeOptions
      );
      this.track(
        'Bulk Delete Executed',
        { has_filter: Object.keys(filter).length > 0 },
        this.connectionInfoRef.current
      );
      openBulkDeleteSuccessToast({
        affectedDocuments: result.acknowledged
          ? result.deletedCount
          : undefined,
        onRefresh: this.disposed ? undefined : refreshToastAction(this),
      });
      const payload = { view, ns };
      this.localAppRegistry.emit('documents-deleted', payload);
      this.connectionScopedAppRegistry.emit('documents-deleted', payload);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      openBulkDeleteFailureToast({ error });
      this.logger.log.error(
        mongoLogId(1_001_000_268),
        'Bulk Delete Documents',
        `Delete operation failed: ${error.message}`,
        error
      );
    }
  }

  openQueryExportToLanguageDialog(): void {
    const query = this.queryBar.getLastAppliedQuery('crud');
    this.localAppRegistry.emit(
      'open-query-export-to-language',
      {
        filter: toJSString(query.filter) || '{}',
        project: query.project ? toJSString(query.project) : undefined,
        sort: query.sort ? toJSString(query.sort) : undefined,
        collation: query.collation ? toJSString(query.collation) : undefined,
        skip: query.skip ? String(query.skip) : undefined,
        limit: query.limit ? String(query.limit) : undefined,
        maxTimeMS: query.maxTimeMS ? String(query.maxTimeMS) : undefined,
      },
      'Query'
    );
  }

  openDeleteQueryExportToLanguageDialog(): void {
    const { filter = {}, collation } = this.state.bulkDelete.query ?? {};
    this.localAppRegistry.emit(
      'open-query-export-to-language',
      {
        filter: toJSString(filter) || '{}',
        ...(collation && { collation: toJSString(collation) }),
      },
      'Delete Query'
    );
  }

  async saveUpdateQuery(name: string): Promise<void> {
    this.track(
      'Bulk Update Favorited',
      {
        isUpdatePreviewSupported: this.state.isUpdatePreviewSupported,
      },
      this.connectionInfoRef.current
    );

    const { query, updateText } = this.state.bulkUpdate;
    if (!query) {
      return;
    }
    const { filter, collation, hint } = query;
    let update;
    try {
      update = await parseShellBSON(updateText);
    } catch {
      // If this couldn't parse then the update button should have been
      // disabled. So if we get here it is a race condition and ignoring is
      // probably OK - the button will soon appear disabled to the user anyway.
      return;
    }

    try {
      await this.favoriteQueriesStorage?.saveQuery({
        _name: name,
        _ns: this.state.ns,
        filter,
        ...(collation && { collation }),
        ...(hint && { hint }),
        update,
      });
    } catch {
      openToast('saved-favorite-update-query', {
        title: 'Could not save the query',
        variant: 'warning',
        dismissible: true,
        description: `${name} was not added to "My Queries".`,
      });
      return;
    }
    openToast('saved-favorite-update-query', {
      title: '',
      variant: 'success',
      dismissible: true,
      timeout: 6_000,
      description: `${name} added to "My Queries".`,
    });
  }
}

export type CrudStore = Store & CrudStoreImpl & { gridStore: GridStore };
export type DocumentsPluginServices = {
  dataService: DataService;
  instance: MongoDBInstance;
  localAppRegistry: Pick<AppRegistry, 'on' | 'emit' | 'removeListener'>;
  globalAppRegistry: Pick<AppRegistry, 'on' | 'emit' | 'removeListener'>;
  preferences: PreferencesAccess;
  logger: Logger;
  track: TrackFunction;
  favoriteQueryStorageAccess?: FavoriteQueryStorageAccess;
  recentQueryStorageAccess?: RecentQueryStorageAccess;
  fieldStoreService: FieldStoreService;
  connectionInfoRef: ConnectionInfoRef;
  connectionScopedAppRegistry: ConnectionScopedAppRegistry<EmittedAppRegistryEvents>;
  queryBar: QueryBarService;
  collection: Collection;
  workspaces?: Pick<WorkspacesService, 'onTabClose' | 'onTabReplace'>;
};

export function activateDocumentsPlugin(
  options: CrudStoreOptions,
  {
    dataService,
    instance,
    localAppRegistry,
    globalAppRegistry,
    preferences,
    logger,
    track,
    favoriteQueryStorageAccess,
    recentQueryStorageAccess,
    fieldStoreService,
    connectionInfoRef,
    connectionScopedAppRegistry,
    queryBar,
    collection,
    workspaces,
  }: DocumentsPluginServices,
  { on, addCleanup, cleanup }: ActivateHelpers
) {
  const actions = configureActions();
  const store = Reflux.createStore(
    new CrudStoreImpl(
      { ...options, actions },
      {
        instance,
        dataService,
        localAppRegistry,
        preferences,
        logger,
        track,
        connectionInfoRef,
        favoriteQueryStorage: favoriteQueryStorageAccess?.getStorage(),
        recentQueryStorage: recentQueryStorageAccess?.getStorage(),
        fieldStoreService,
        connectionScopedAppRegistry,
        queryBar,
        collection,
      }
    )
  ) as CrudStore;

  on(
    localAppRegistry,
    'favorites-open-bulk-update-favorite',
    (query: { update: BSONObject }) => {
      if (store.hasUnsavedEdits()) {
        store.refreshUnlessEditing();
        return;
      }
      const refresh = store.refreshDocuments();
      const controller = store.refreshController;
      void refresh.then(() => {
        if (!controller?.signal.aborted) {
          void store.openBulkUpdateModal(
            toJSString(query.update) || INITIAL_BULK_UPDATE_TEXT
          );
        }
      });
    }
  );

  const canDestroyTab = () =>
    !store.hasUnsavedEdits(false) &&
    !store.state.insert.isOpen &&
    !store.state.bulkUpdate.isOpen;
  addCleanup(workspaces?.onTabClose?.(canDestroyTab));
  addCleanup(workspaces?.onTabReplace?.(canDestroyTab));

  // these can change later
  on(instance, 'change:isSearchIndexesSupported', () => {
    if (!collection.isView) {
      store.setState({
        isSearchIndexesSupported: !!instance.isSearchIndexesSupported,
      });
    }
  });

  on(instance, 'change:isWritable', () => {
    store.setState({ isWritable: instance.isWritable });
  });

  on(instance, 'change:description', () => {
    store.setState({ instanceDescription: instance.description });
  });

  on(globalAppRegistry, 'refresh-data', () => {
    store.refreshUnlessEditing(true);
  });

  on(
    globalAppRegistry,
    'import-finished',
    (
      { ns }: { ns: string },
      { connectionId }: { connectionId?: string } = {}
    ) => {
      const { id: currentConnectionId } = connectionInfoRef.current;
      if (currentConnectionId === connectionId && ns === store.state.ns) {
        store.refreshUnlessEditing();
      }
    }
  );

  on(collection, 'change:status', (model: Collection) => {
    store.collectionStatsChanged(model);
  });

  const initialUpdate = isPlainDocument(options.query)
    ? options.query.update
    : undefined;
  if (!options.noRefreshOnConfigure || initialUpdate) {
    queueMicrotask(() => {
      const refresh = store.refreshDocuments();
      const controller = store.refreshController;
      if (initialUpdate) {
        void refresh.then(() => {
          if (!controller?.signal.aborted) {
            void store.openBulkUpdateModal(toJSString(initialUpdate));
          }
        });
      }
    });
  }

  const gridStore = configureGridStore({ actions });
  store.gridStore = gridStore;

  return {
    store,
    actions,
    deactivate() {
      store.disposed = true;
      store.cancelOperation();
      store.closeBulkUpdateModal();
      store.closeBulkDeleteDialog();
      cleanup();
    },
  };
}

// Less than the 16 MB and the 200 levels that the server accepts: the command
// has more parts, and the precondition needs about four levels for each one
const MAX_REPLACE_SIZE = 15 * 1024 * 1024;
const MAX_GUARDED_DEPTH = 40;

function canSendWith(
  precondition: BSONObject,
  replacement: BSONObject
): boolean {
  return (
    calculateObjectSize(precondition) + calculateObjectSize(replacement) <=
    MAX_REPLACE_SIZE
  );
}

function depthOf(value: unknown): number {
  if (!Array.isArray(value) && !isPlainDocument(value)) {
    return 0;
  }
  let deepest = 0;
  for (const entry of Object.values(value)) {
    deepest = Math.max(deepest, depthOf(entry));
  }
  return deepest + 1;
}

/**
 * JavaScript moves keys that look like array indexes to the front. The order in
 * the database is lost then, and comparing with it finds a difference.
 */
function hasReorderedKeys(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasReorderedKeys);
  if (!isPlainDocument(value)) return false;
  const keys = Object.keys(value);
  return (
    (keys.length > 1 && keys.some((key) => /^(0|[1-9]\d{0,9})$/.test(key))) ||
    Object.values(value).some(hasReorderedKeys)
  );
}

function unchangedDocument(original: BSONObject): BSONObject {
  const equal = { $eq: ['$$ROOT', { $literal: original }] };
  const types = sameAmbiguousBSONTypes(original, '$$ROOT');
  // The equality check establishes the shape and field order before any
  // positional access. MongoDB equality alone can equate different BSON types.
  return types ? { $cond: [equal, types, false] } : equal;
}

function sameAmbiguousBSONTypes(
  value: unknown,
  expression: unknown
): BSONObject | undefined {
  if (Array.isArray(value) || isPlainDocument(value)) {
    const isArray = Array.isArray(value);
    const values: unknown[] = isArray ? value : Object.values(value);
    const checks = values.flatMap((entry, index) => {
      const check = sameAmbiguousBSONTypes(entry, {
        $arrayElemAt: ['$$values', index],
      });
      return check ? [check] : [];
    });
    if (!checks.length) {
      return;
    }
    return {
      $let: {
        vars: {
          values: isArray
            ? expression
            : {
                $map: { input: { $objectToArray: expression }, in: '$$this.v' },
              },
        },
        in: { $and: checks },
      },
    };
  }

  let type: string;
  if (value instanceof Int32) {
    type = 'int';
  } else if (value instanceof Double) {
    type = 'double';
  } else if (value instanceof Decimal128) {
    type = 'decimal';
  } else if (value instanceof Long && value._bsontype === 'Long') {
    type = 'long';
  } else if (value instanceof BSONSymbol) {
    type = 'symbol';
  } else if (typeof value === 'string') {
    type = 'string';
  } else if (value === null) {
    type = 'null';
  } else {
    return;
  }
  return { $eq: [{ $type: expression }, type] };
}

function queryCollation(
  collation: Query['collation']
): CollationOptions | undefined {
  if (collation) {
    return { ...collation, locale: collation.locale };
  }
}

function refreshToastAction(store: CrudStoreImpl) {
  const storeRef = new WeakRef(store);
  return () => {
    const current = storeRef.deref();
    if (current && !current.disposed) {
      current.refreshUnlessEditing(true);
    }
  };
}

function resultId() {
  return Math.floor(Math.random() * 2 ** 53);
}

type ErrorOrResult =
  | [
      error: { message: string; code?: number; codeName?: string },
      result: undefined,
    ]
  | [error: undefined | null, result: BSONObject | undefined];

export async function findAndModifyWithFLEFallback(
  ds: DataService,
  ns: string,
  query: BSONObject,
  object: { $set?: BSONObject; $unset?: BSONObject } | BSONObject | BSONArray,
  modificationType: 'update' | 'replace'
): Promise<ErrorOrResult> {
  let error: (Error & { codeName?: string; code?: any }) | undefined;

  const options = {
    returnDocument: 'after',
    promoteValues: false,
  } as const;
  try {
    return [
      undefined,
      await (modificationType === 'update'
        ? ds.findOneAndUpdate(ns, query, object, options)
        : ds.findOneAndReplace(ns, query, object, options)),
    ] as ErrorOrResult;
  } catch (e) {
    error = e as Error;
  }

  if (
    error.codeName === 'ShardKeyNotFound' ||
    +(error?.code ?? 0) === 63714_02 // 6371402 is "'findAndModify with encryption only supports new: false'"
  ) {
    try {
      const result = await (modificationType === 'update'
        ? ds.updateOne(ns, query, object)
        : ds.replaceOne(ns, query, object));
      if (!result.acknowledged) {
        return [
          new Error(
            'The server did not confirm the update. Refresh to see whether it was saved.'
          ),
          undefined,
        ];
      }
      if (result.matchedCount === 0) {
        // Changed in the background: nothing was written
        return [undefined, undefined];
      }
    } catch (e) {
      // Return the modifyOneMethod error here
      // since we already know the original error from findOneAndModifyMethod
      // and want to know what went wrong with the fallback method,
      // e.g. return the `Found indexed encrypted fields but could not find __safeContent__` error.
      return [e, undefined] as ErrorOrResult;
    }

    try {
      const docs = await ds.find(
        ns,
        { _id: query._id as any },
        { promoteValues: false }
      );
      return [undefined, docs[0]] as ErrorOrResult;
    } catch {
      /* fallthrough */
    }
  }

  // Race condition -- most likely, somebody else
  // deleted the document between the findAndModify command
  // and the find command. Just return the original error.
  return [error, undefined] as ErrorOrResult;
}

export async function parseShellBSON(
  source: string
): Promise<BSONObject | BSONObject[]> {
  const parsed = await parse(source, {
    mode: ParseMode.Strict,
    allowComments: true,
    allowMethods: true,
  });
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('The provided definition is invalid.');
  }
  return parsed as BSONObject | BSONObject[];
}

/**
 * Shell syntax accepts any object-valued expression (`new Date()`, `/foo/`,
 * ...), not only document literals. Passing one of those to HadronDocument
 * would enumerate no fields and silently insert an empty document, so we
 * reject anything that isn't a plain object.
 */
function isPlainDocument(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

function assertPlainDocument(parsed: unknown): BSONObject {
  if (!isPlainDocument(parsed)) {
    throw new Error('The provided definition is not a valid document.');
  }
  return parsed;
}

function insertModeForTelemetry(
  view: InsertDocumentView
): 'field-by-field' | 'json' | 'shell' {
  return view === 'list'
    ? 'field-by-field'
    : view === 'shell'
      ? 'shell'
      : 'json';
}

/**
 * Parse the insert editor text into its plain value, using shell syntax or
 * EJSON depending on the active insert view.
 */
export async function parseInsertDocumentText(
  view: InsertDocumentView,
  text: string
): Promise<unknown> {
  return view === 'shell' ? await parseShellBSON(text) : parseInsertEJSON(text);
}

export function parseInsertEJSON(text: string): unknown {
  return EJSON.parse(text, { relaxed: false });
}

/**
 * Wrap an already parsed insert editor value into a single HadronDocument,
 * rejecting values that could not be inserted as a document.
 */
export function toInsertHadronDocument(parsed: unknown): HadronDocument {
  return new HadronDocument(
    Array.isArray(parsed)
      ? (parsed as unknown as BSONObject)
      : assertPlainDocument(parsed)
  );
}

/**
 * Parse the insert editor text into a single HadronDocument, using shell
 * syntax or EJSON depending on the active insert view.
 */
export async function parseInsertDocument(
  view: InsertDocumentView,
  text: string
): Promise<HadronDocument> {
  return toInsertHadronDocument(await parseInsertDocumentText(view, text));
}

/**
 * Parse the insert editor text into an array of HadronDocuments (for the
 * multiple-document case), using shell syntax or EJSON.
 */
export async function parseInsertDocumentArray(
  view: InsertDocumentView,
  text: string
): Promise<HadronDocument[]> {
  if (view === 'shell') {
    const parsed = await parseShellBSON(text);
    return (Array.isArray(parsed) ? parsed : [parsed]).map(
      (doc) => new HadronDocument(assertPlainDocument(doc))
    );
  }
  const parsed: unknown = parseInsertEJSON(text);
  return (Array.isArray(parsed) ? parsed : [parsed]).map(
    (doc: unknown) => new HadronDocument(assertPlainDocument(doc))
  );
}

function canonicalEJSON(value: unknown): string {
  return EJSON.stringify(value, null, 2, { relaxed: false });
}

function serializeInsertDocument(
  view: InsertDocumentView,
  doc: Document | null
): string {
  if (!doc) {
    return '';
  }
  return view === 'shell'
    ? (toJSString(doc.generateObject()) ?? '')
    : canonicalEJSON(doc.generateObject());
}

/**
 * Convert insert editor text between EJSON and shell syntax when switching
 * views.
 */
async function convertInsertText(
  from: InsertDocumentView,
  to: InsertDocumentView,
  text: string
): Promise<string> {
  if (from === to || from === 'list' || to === 'list' || !text.trim()) {
    return text;
  }
  try {
    const value =
      from === 'shell'
        ? await parseShellBSON(text)
        : EJSON.parse(text, { relaxed: false });
    return to === 'shell' ? (toJSString(value) ?? text) : canonicalEJSON(value);
  } catch {
    // This shouldn't happen as switching is disabled in
    // the UI when parsing fails.
    return text;
  }
}
