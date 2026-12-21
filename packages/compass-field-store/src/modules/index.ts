import type { Action, Reducer } from 'redux';
import { uniq, omit } from 'lodash';
import type { SchemaField, Schema } from '@mongodb-js/mongodb-schema';
import { parseSchema } from '@mongodb-js/mongodb-schema';
import type { ConnectionInfo } from '@mongodb-js/compass-connections/provider';
import type { ThunkAction } from 'redux-thunk';
import type { Logger } from '@mongodb-js/compass-logging/provider';
import type { SchemaFieldSubset } from './fields';
import { mergeSchema } from './fields';

function isAction<A extends Action>(
  action: Action,
  type: A['type']
): action is A {
  return action.type === type;
}

export const CONNECTION_DISCONNECTED =
  'field-store/CONNECTION_DISCONNECTED' as const;
export const DOCUMENTS_UPDATED = 'field-store/DOCUMENTS_UPDATED' as const;
export const SCHEMA_UPDATED = 'field-store/SCHEMA_UPDATED' as const;

type Namespace = string;
const MAX_NAMESPACES_PER_CONNECTION = 32;
const MAX_FIELDS_PER_NAMESPACE = 4096;

export type FieldStoreThunkServices = {
  logger: Logger;
  getConnectionSignal(connectionId: string): AbortSignal;
};

export type NamespacesFieldsState = Record<
  Namespace,
  { fields: Record<string, SchemaFieldSubset>; topLevelFields: string[] }
>;

export type ConnectionNamespacesState = Record<
  ConnectionInfo['id'],
  NamespacesFieldsState
>;

const reducer: Reducer<ConnectionNamespacesState, Action> = (
  state = {},
  action
) => {
  if (
    isAction<DocumentsUpdatedAction>(action, DOCUMENTS_UPDATED) ||
    isAction<SchemaUpdatedAction>(action, SCHEMA_UPDATED)
  ) {
    const currentConnectionNamespaces = state[action.connectionInfoId] ?? {};
    const { [action.namespace]: currentNamespaceFields, ...otherNamespaces } =
      currentConnectionNamespaces;
    const { fields, topLevelFields } = mergeSchema(
      currentNamespaceFields?.fields ?? {},
      action.schemaFields
    );

    for (const field of Object.keys(fields).slice(MAX_FIELDS_PER_NAMESPACE)) {
      delete fields[field];
    }
    const namespaces = Object.keys(otherNamespaces);
    for (const namespace of namespaces.slice(
      0,
      Math.max(0, namespaces.length - MAX_NAMESPACES_PER_CONNECTION + 1)
    )) {
      delete otherNamespaces[namespace];
    }
    return {
      ...state,
      [action.connectionInfoId]: {
        ...otherNamespaces,
        [action.namespace]: {
          fields,
          topLevelFields: uniq(
            (currentNamespaceFields?.topLevelFields ?? []).concat(
              topLevelFields
            )
          ).slice(0, MAX_FIELDS_PER_NAMESPACE),
        },
      },
    };
  } else if (
    isAction<ConnectionDisconnectedAction>(action, CONNECTION_DISCONNECTED)
  ) {
    return omit(state, action.connectionInfoId);
  }
  return state;
};

interface DocumentsUpdatedAction {
  type: typeof DOCUMENTS_UPDATED;
  connectionInfoId: ConnectionInfo['id'];
  namespace: Namespace;
  schemaFields: SchemaField[];
}

export const documentsUpdated = (
  connectionInfoId: ConnectionInfo['id'],
  namespace: string,
  documents: Array<Record<string, unknown>>
): ThunkAction<
  Promise<void>,
  ConnectionNamespacesState,
  FieldStoreThunkServices,
  DocumentsUpdatedAction
> => {
  return async (
    dispatch,
    _getState,
    { logger: { mongoLogId, log }, getConnectionSignal }
  ) => {
    const signal = getConnectionSignal(connectionInfoId);
    if (signal.aborted) {
      return;
    }
    try {
      const { fields } = await parseSchema(documents, { storeValues: false });
      if (signal.aborted) {
        return;
      }
      dispatch({
        type: DOCUMENTS_UPDATED,
        connectionInfoId,
        namespace,
        schemaFields: fields,
      });
    } catch (err) {
      log.warn(
        mongoLogId(1_001_000_328),
        'Field Store',
        'Failed to generate schema for documents',
        { error: (err as Error).message }
      );
    }
  };
};

interface SchemaUpdatedAction {
  type: typeof SCHEMA_UPDATED;
  connectionInfoId: ConnectionInfo['id'];
  namespace: Namespace;
  schemaFields: SchemaField[];
}

export const schemaUpdated = (
  connectionInfoId: ConnectionInfo['id'],
  namespace: string,
  schema: Schema
): SchemaUpdatedAction => ({
  type: SCHEMA_UPDATED,
  connectionInfoId,
  namespace,
  schemaFields: schema.fields,
});

interface ConnectionDisconnectedAction {
  type: typeof CONNECTION_DISCONNECTED;
  connectionInfoId: ConnectionInfo['id'];
}

export const connectionDisconnected = (
  connectionInfoId: ConnectionInfo['id']
): ConnectionDisconnectedAction => ({
  type: CONNECTION_DISCONNECTED,
  connectionInfoId,
});

export default reducer;
