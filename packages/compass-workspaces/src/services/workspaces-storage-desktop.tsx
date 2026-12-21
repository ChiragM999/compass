import React from 'react';
import { FileUserData, type IUserData } from '@mongodb-js/compass-user-data';
import { WorkspacesStateSchema } from '@mongodb-js/workspace-info';
import { Double, EJSON, Int32, Long } from 'bson';
import { useInitialValue } from '@mongodb-js/compass-components';
import { WorkspacesStorageServiceContext } from './workspaces-storage';

function asWorkspaceNumber(value: unknown): unknown {
  if (value instanceof Long) {
    return value.toNumber();
  }
  if (value instanceof Int32 || value instanceof Double) {
    return value.valueOf();
  }
  return value;
}

function deserializeWorkspaceState(content: string): unknown {
  const value: unknown = EJSON.parse(content, { relaxed: false });
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if ('timestamp' in value) {
    value.timestamp = asWorkspaceNumber(value.timestamp);
  }
  if ('tabs' in value && Array.isArray(value.tabs)) {
    const tabs: unknown[] = value.tabs;
    for (const tab of tabs) {
      if (
        typeof tab !== 'object' ||
        tab === null ||
        !('initialQuery' in tab) ||
        typeof tab.initialQuery !== 'object' ||
        tab.initialQuery === null
      ) {
        continue;
      }
      const query = tab.initialQuery;
      if ('skip' in query) query.skip = asWorkspaceNumber(query.skip);
      if ('limit' in query) query.limit = asWorkspaceNumber(query.limit);
      if ('maxTimeMS' in query)
        query.maxTimeMS = asWorkspaceNumber(query.maxTimeMS);
      if ('sort' in query)
        query.sort = EJSON.deserialize(EJSON.serialize(query.sort));
      if ('hint' in query)
        query.hint = EJSON.deserialize(EJSON.serialize(query.hint));
      if ('collation' in query)
        query.collation = EJSON.deserialize(EJSON.serialize(query.collation));
    }
  }
  return value;
}

export const WorkspacesStorageServiceProviderDesktop: React.FunctionComponent<{
  children?: React.ReactNode;
}> = ({ children }) => {
  const storageRef = useInitialValue<IUserData<typeof WorkspacesStateSchema>>(
    new FileUserData(WorkspacesStateSchema, 'WorkspacesState', {
      serialize: (content) =>
        EJSON.stringify(content, {
          relaxed: false,
        }),
      deserialize: deserializeWorkspaceState,
    })
  );
  return (
    <WorkspacesStorageServiceContext.Provider value={storageRef}>
      {children}
    </WorkspacesStorageServiceContext.Provider>
  );
};
