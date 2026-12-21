import React, {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useState,
} from 'react';
import { useInitialValue } from '@mongodb-js/compass-components';
import { useOpenModalThroughIpc } from './hooks/common';

const loadImportModal = () => import('./components/import-modal.js');
const loadExportModal = () => import('./components/export-modal.js');
const ImportConnectionsModal = lazy(async () => ({
  default: (await loadImportModal()).ImportConnectionsModal,
}));
const ExportConnectionsModal = lazy(async () => ({
  default: (await loadExportModal()).ExportConnectionsModal,
}));

export function preloadConnectionImportExportModals(): void {
  void Promise.all([loadImportModal(), loadExportModal()]).catch(() => {
    // Opening either dialog retries loading its code.
  });
}

type ConnectionImportExportService = {
  getHandlers(): {
    openConnectionImportModal(trackingProps?: Record<string, unknown>): void;
    openConnectionExportModal(trackingProps?: Record<string, unknown>): void;
  };
};

const ConnectionImportExportServiceContext =
  React.createContext<ConnectionImportExportService | null>(null);

export const ConnectionImportExportProvider: React.FC<{
  children?: React.ReactNode;
}> = ({ children }) => {
  const [importModalState, setImportModalState] = useState<{
    opened: boolean;
    // trackingProps are passed to deserializeConnections implementation in
    // compass-main-storage. Known props passed are:
    // { context: 'CLI' | 'connectionsList' | 'menuBar' }
    trackingProps?: Record<string, unknown>;
  }>();
  const [exportModalState, setExportModalState] = useState<{
    opened: boolean;
    // trackingProps are passed to serializeConnections implementation in
    // compass-main-storage. Known props passed are:
    // { context: 'CLI' | 'connectionsList' | 'menuBar' }
    trackingProps?: Record<string, unknown>;
  }>();

  const setImportModalOpen = useCallback(
    (isOpened: boolean, trackingProps?: Record<string, unknown>) => {
      setImportModalState({
        opened: isOpened,
        trackingProps,
      });
    },
    []
  );

  const openConnectionImportModal = useCallback(
    (trackingProps?: Record<string, unknown>) => {
      setImportModalState({
        opened: true,
        trackingProps,
      });
    },
    []
  );

  const setExportModalOpen = useCallback(
    (isOpened: boolean, trackingProps?: Record<string, unknown>) => {
      setExportModalState({
        opened: isOpened,
        trackingProps,
      });
    },
    []
  );

  const openConnectionExportModal = useCallback(
    (trackingProps?: Record<string, unknown>) => {
      setExportModalState({
        opened: true,
        trackingProps,
      });
    },
    []
  );

  const openImportFromMenu = useCallback(() => {
    openConnectionImportModal({ context: 'menuBar' });
  }, [openConnectionImportModal]);
  const openExportFromMenu = useCallback(() => {
    openConnectionExportModal({ context: 'menuBar' });
  }, [openConnectionExportModal]);
  useOpenModalThroughIpc(
    importModalState?.opened ?? false,
    openImportFromMenu,
    'compass:open-import-connections'
  );
  useOpenModalThroughIpc(
    exportModalState?.opened ?? false,
    openExportFromMenu,
    'compass:open-export-connections'
  );

  const connectionImportExportServiceRef =
    useInitialValue<ConnectionImportExportService>({
      getHandlers() {
        return {
          openConnectionImportModal,
          openConnectionExportModal,
        };
      },
    });

  return (
    <ConnectionImportExportServiceContext.Provider
      value={connectionImportExportServiceRef}
    >
      {children}
      {importModalState && (
        <Suspense fallback={null}>
          <ImportConnectionsModal
            open={importModalState.opened}
            setOpen={setImportModalOpen}
            trackingProps={importModalState.trackingProps}
          />
        </Suspense>
      )}
      {exportModalState && (
        <Suspense fallback={null}>
          <ExportConnectionsModal
            open={exportModalState.opened}
            setOpen={setExportModalOpen}
            trackingProps={exportModalState.trackingProps}
          />
        </Suspense>
      )}
    </ConnectionImportExportServiceContext.Provider>
  );
};

export type ConnectionImportExportAction =
  'import-saved-connections' | 'export-saved-connections';

export const useOpenConnectionImportExportModal = (
  trackingProps?: Record<string, unknown>
): {
  supportsConnectionImportExport: boolean;
  openConnectionImportExportModal: (
    action: ConnectionImportExportAction
  ) => void;
} => {
  const service = useContext(ConnectionImportExportServiceContext);
  if (!service) {
    return {
      supportsConnectionImportExport: false,
      openConnectionImportExportModal() {
        // noop
      },
    };
  }

  return {
    supportsConnectionImportExport: true,
    openConnectionImportExportModal(action: ConnectionImportExportAction) {
      if (action === 'import-saved-connections') {
        service.getHandlers().openConnectionImportModal(trackingProps);
      } else if (action === 'export-saved-connections') {
        service.getHandlers().openConnectionExportModal(trackingProps);
      } else {
        throw new Error(`Unidentified action ${action} passed to handler`);
      }
    },
  };
};
