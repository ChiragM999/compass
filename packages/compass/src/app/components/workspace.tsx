import React, { useCallback, useEffect } from 'react';
import { ipcRenderer } from '@mongodb-js/hadron-ipc';
import type {
  WorkspaceTab,
  CollectionTabInfo,
} from '@mongodb-js/workspace-info';

import WorkspacesPlugin, {
  WorkspacesProvider,
} from '@mongodb-js/compass-workspaces';
import { DesktopWorkspaceTab as WelcomeWorkspace } from '@mongodb-js/compass-welcome';
import { CompassSidebarPlugin } from '@mongodb-js/compass-sidebar';
import { preloadConnectionImportExportModals } from '@mongodb-js/compass-connection-import-export';
import updateTitle from '../utils/update-title';
import { preloadConnectionForm } from '../lazy-connection-form';
import { getConnectionTitle } from '@mongodb-js/connection-info';
import {
  prepareToConnect,
  useConnectionActions,
  useConnectionsListRef,
} from '@mongodb-js/compass-connections/provider';
import { CompassAssistantDrawerWithConnections } from './compass-assistant-drawer';

import {
  CollectionWorkspace,
  DatabasesWorkspaceTab,
  CollectionsWorkspaceTab,
  MyQueriesWorkspace,
  CreateNamespacePlugin,
  DropNamespacePlugin,
  RenameCollectionPlugin,
  ShellWorkspace,
  PerformanceWorkspace,
  DataModelingWorkspaceTab,
  CreateViewPlugin,
  ImportPlugin,
  ExportPlugin,
} from './lazy-plugins';

function registerBeforeUnload(canClose: () => boolean) {
  function onBeforeUnload(event: BeforeUnloadEvent) {
    if (!canClose()) {
      event.preventDefault();
      event.returnValue = false;
    }
  }
  window.addEventListener('beforeunload', onBeforeUnload);
  return () => window.removeEventListener('beforeunload', onBeforeUnload);
}

export default function Workspace({
  appName,
  onActiveWorkspaceTabChange,
}: {
  appName: string;
  onActiveWorkspaceTabChange: React.ComponentProps<
    typeof WorkspacesPlugin
  >['onActiveWorkspaceTabChange'];
}): React.ReactElement {
  const { getConnectionById } = useConnectionsListRef();

  const { createNewConnection } = useConnectionActions();
  useEffect(() => {
    ipcRenderer?.on('window:new-connection', createNewConnection);
    return () => {
      ipcRenderer?.off('window:new-connection', createNewConnection);
    };
  }, [createNewConnection]);

  const onWorkspaceTabChange = useCallback(
    (ws: WorkspaceTab | null, collectionInfo: CollectionTabInfo | null) => {
      onActiveWorkspaceTabChange(ws, collectionInfo);

      const namespace = ws && 'namespace' in ws ? ws.namespace : undefined;
      const connectionInfo =
        ws && 'connectionId' in ws
          ? getConnectionById(ws.connectionId)?.info
          : undefined;
      updateTitle(
        appName,
        connectionInfo ? getConnectionTitle(connectionInfo) : undefined,
        ws?.type,
        namespace
      );
    },
    [appName, getConnectionById, onActiveWorkspaceTabChange]
  );

  // Almost every session needs these. Loading them in the first pause after the
  // window is drawn keeps the start short and their first use just as fast
  useEffect(() => {
    let handle: number;
    const preload = [
      prepareToConnect,
      preloadConnectionForm,
      DatabasesWorkspaceTab.preload,
      CollectionWorkspace.preload,
      preloadConnectionImportExportModals,
    ];
    const loadNext = () => {
      preload.shift()?.();
      if (preload.length) {
        handle = requestIdleCallback(loadNext);
      }
    };
    const timer = setTimeout(() => {
      handle = requestIdleCallback(loadNext);
    }, 500);
    return () => {
      clearTimeout(timer);
      cancelIdleCallback(handle);
    };
  }, []);

  return (
    <WorkspacesProvider
      value={[
        WelcomeWorkspace,
        MyQueriesWorkspace,
        ShellWorkspace,
        PerformanceWorkspace,
        DatabasesWorkspaceTab,
        CollectionsWorkspaceTab,
        CollectionWorkspace,
        DataModelingWorkspaceTab,
      ]}
    >
      <WorkspacesPlugin
        initialWorkspaceTabs={[{ type: 'Welcome' }]}
        onBeforeUnloadCallbackRequest={registerBeforeUnload}
        onActiveWorkspaceTabChange={onWorkspaceTabChange}
        renderSidebar={() => <CompassSidebarPlugin />}
        renderModals={() => (
          <>
            <ImportPlugin></ImportPlugin>
            <ExportPlugin></ExportPlugin>
            <CreateViewPlugin></CreateViewPlugin>
            <CreateNamespacePlugin></CreateNamespacePlugin>
            <DropNamespacePlugin></DropNamespacePlugin>
            <RenameCollectionPlugin></RenameCollectionPlugin>
            {process.env.COMPASS_DISABLE_AI !== '1' && (
              <CompassAssistantDrawerWithConnections appName="Compass" />
            )}
          </>
        )}
      ></WorkspacesPlugin>
    </WorkspacesProvider>
  );
}
