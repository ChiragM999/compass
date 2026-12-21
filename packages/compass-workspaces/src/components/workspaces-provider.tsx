import React, { useContext } from 'react';
import type {
  WorkspacePlugin as RegisteredWorkspacePlugin,
  AnyWorkspace,
  WorkspacePluginProps,
} from '@mongodb-js/workspace-info';
import { useInitialValue } from '@mongodb-js/compass-components';

// Workspace rendering does not require the eager activation and test
// helpers on a registered plugin. A suspended provider has neither.
type WorkspacePlugin<T extends AnyWorkspace['type']> = Omit<
  RegisteredWorkspacePlugin<T>,
  'provider'
> & {
  provider: React.ComponentType<
    React.PropsWithChildren<WorkspacePluginProps<T>>
  >;
};

export type AnyWorkspacePlugin =
  | WorkspacePlugin<'Welcome'>
  | WorkspacePlugin<'My Queries'>
  | WorkspacePlugin<'Data Modeling'>
  | WorkspacePlugin<'Shell'>
  | WorkspacePlugin<'Performance'>
  | WorkspacePlugin<'Databases'>
  | WorkspacePlugin<'Collections'>
  | WorkspacePlugin<'Collection'>;

const WorkspacesContext = React.createContext<AnyWorkspacePlugin[]>([]);

export const WorkspacesProvider: React.FunctionComponent<{
  value: AnyWorkspacePlugin[];
  children?: React.ReactNode;
}> = ({ value, children }) => {
  const initialValue = useInitialValue(value);
  return (
    <WorkspacesContext.Provider value={initialValue}>
      {children}
    </WorkspacesContext.Provider>
  );
};

export const useWorkspacePlugins = () => {
  const workspaces = useContext(WorkspacesContext);
  const workspacePlugins = useInitialValue({
    hasWorkspacePlugin: <T extends AnyWorkspace['type']>(name: T) => {
      return workspaces.some((ws) => ws.name === name);
    },
    getWorkspacePlugins: (): AnyWorkspacePlugin[] => {
      return workspaces;
    },
    getWorkspacePluginByName: <T extends AnyWorkspace['type']>(name: T) => {
      const plugin = workspaces.find((ws) => ws.name === name);
      if (!plugin) {
        throw new Error(
          `Component for workspace "${name}" is missing in context. Did you forget to set up WorkspacesProvider?`
        );
      }
      return plugin as unknown as WorkspacePlugin<T>;
    },
  });
  return workspacePlugins;
};
