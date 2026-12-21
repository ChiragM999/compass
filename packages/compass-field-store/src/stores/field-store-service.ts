import { type Schema } from '@mongodb-js/mongodb-schema';
import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import {
  useConnectionInfoRef,
  type ConnectionInfoRef,
} from '@mongodb-js/compass-connections/provider';
import { documentsUpdated, schemaUpdated } from '../modules';
import type { ConnectionNamespacesState } from '../modules';
import type { SchemaFieldSubset } from '../modules/fields';
import { useDispatch, useStore } from './context';

export type SchemaFields = Readonly<Record<string, SchemaFieldSubset>>;

export type FieldStoreService = {
  updateFieldsFromDocuments(
    ns: string,
    documents: Record<string, unknown>[]
  ): Promise<void>;
  updateFieldsFromSchema(ns: string, schema: Schema): void;
  /**
   * Returns the field store's fields record for the given namespace.
   * Used to preserve field types when inserting new documents.
   * Returns undefined if no schema is available.
   */
  getSchemaFieldsForNamespace(ns: string): SchemaFields | undefined;
};

function createFieldStoreService(
  dispatch: ReturnType<typeof useDispatch>,
  getState: () => ConnectionNamespacesState,
  connectionInfoRef: ConnectionInfoRef,
  connectionSignal: AbortSignal
): FieldStoreService {
  return {
    async updateFieldsFromDocuments(
      ns: string,
      documents: Record<string, unknown>[]
    ) {
      if (connectionSignal.aborted) {
        return;
      }
      await dispatch(
        documentsUpdated(connectionInfoRef.current.id, ns, documents)
      );
    },
    updateFieldsFromSchema(ns: string, schema: Schema) {
      if (!connectionSignal.aborted) {
        dispatch(schemaUpdated(connectionInfoRef.current.id, ns, schema));
      }
    },
    getSchemaFieldsForNamespace(ns: string): SchemaFields | undefined {
      if (!connectionSignal.aborted) {
        return getState()[connectionInfoRef.current.id]?.[ns]?.fields;
      }
    },
  };
}

/**
 * @internal exported for test purposes only
 */
export function useFieldStoreService(): FieldStoreService {
  const dispatch = useDispatch();
  const store = useStore();
  const connectionInfoRef = useConnectionInfoRef();
  return createFieldStoreService(
    dispatch,
    store.getState.bind(store),
    connectionInfoRef,
    store.getConnectionSignal(connectionInfoRef.current.id)
  );
}

export const fieldStoreServiceLocator: () => FieldStoreService =
  createServiceLocator(useFieldStoreService, 'fieldStoreServiceLocator');
