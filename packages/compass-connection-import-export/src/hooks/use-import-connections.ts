// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { promises as fs } from 'node:fs';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ConnectionStorage,
  type ExportedFolders,
  deserializeFolders,
  useConnectionStorageContext,
} from '@mongodb-js/connection-storage/provider';
// This plugin is an exception from the rule
import {
  useConnectionActions,
  useConnectionsList,
} from '@mongodb-js/compass-connections/provider';
import { getConnectionTitle } from '@mongodb-js/connection-info';
import {
  COMMON_INITIAL_STATE,
  useImportExportConnectionsCommon,
} from './common';
import type {
  ImportExportResult,
  ConnectionShortInfo,
  CommonImportExportState,
} from './common';

type ConnectionImportInfo = ConnectionShortInfo & {
  isExistingConnection: boolean;
};

type ImportConnectionsState = CommonImportExportState<ConnectionImportInfo> & {
  passphraseRequired: boolean;
  inputGeneration: number;
  fileContents: string;
  fileFolders: ExportedFolders;
};

const INITIAL_STATE: Readonly<ImportConnectionsState> = Object.freeze({
  ...COMMON_INITIAL_STATE,
  passphraseRequired: false,
  inputGeneration: 0,
  fileContents: '',
  fileFolders: { folders: [], folderAssignments: {} },
});

async function loadFile(
  {
    filename,
    passphrase,
    existingConnectionIds,
  }: Pick<ImportConnectionsState, 'filename' | 'passphrase'> & {
    existingConnectionIds: string[];
  },
  deserializeConnections: Required<ConnectionStorage>['deserializeConnections']
): Promise<Partial<ImportConnectionsState>> {
  if (!filename) {
    return INITIAL_STATE;
  }
  try {
    const fileContents = await fs.readFile(filename, 'utf8');
    const connectionList: ConnectionImportInfo[] = [];
    const connections = await deserializeConnections({
      content: fileContents,
      options: {
        passphrase,
      },
    });

    for (const info of connections) {
      const title = getConnectionTitle(info);
      const name =
        title === info.connectionOptions?.connectionString
          ? 'Connection'
          : title;
      if (name) {
        const isExistingConnection = existingConnectionIds.includes(info.id);
        connectionList.push({
          name,
          id: info.id,
          selected: !isExistingConnection,
          isExistingConnection,
        });
      }
    }

    if (connectionList.length === 0) {
      throw new Error('File does not contain any connections');
    }
    return {
      fileContents,
      connectionList,
      fileFolders: deserializeFolders(fileContents),
      error: '',
    };
  } catch (err: any) {
    return {
      fileContents: '',
      connectionList: [],
      fileFolders: INITIAL_STATE.fileFolders,
      error: err.message,
      ...(err.passphraseRequired && { passphraseRequired: true }),
    };
  }
}

export function useImportConnections({
  finish,
  open,
  trackingProps,
}: {
  finish: (result: ImportExportResult) => void;
  open: boolean;
  trackingProps?: Record<string, unknown>;
}): {
  onCancel: () => void;
  onSubmit: () => void;
  onChangeFilename: (filename: string) => void;
  onChangePassphrase: (passphrase: string) => void;
  onChangeConnectionList: (connectionInfos: ConnectionShortInfo[]) => void;
  state: ImportConnectionsState;
} {
  const existingConnections = useConnectionsList((conn) => {
    return !conn.isBeingCreated && !conn.isAutoconnectInfo;
  });
  const { importConnections } = useConnectionActions();
  const connectionStorage = useConnectionStorageContext();
  const deserializeConnectionsImpl =
    connectionStorage.deserializeConnections?.bind(connectionStorage);
  if (!deserializeConnectionsImpl) {
    throw new Error(
      'Import Connections feature requires the provided ConnectionStorage to implement importConnections and deserializeConnections'
    );
  }

  const [state, setState] = useState<ImportConnectionsState>(INITIAL_STATE);
  const generation = useRef(0);
  useEffect(() => {
    const inputGeneration = ++generation.current;
    setState({ ...INITIAL_STATE, inputGeneration });
  }, [open]);
  const {
    passphrase,
    filename,
    fileContents,
    connectionList,
    inputGeneration,
    inProgress,
  } = state;

  const existingConnectionIds = existingConnections.map(({ info }) => info.id);
  useEffect(() => {
    // If `existingConnections` changes, update the list of connections that are
    // displayed in our table.
    setState((prevState) => ({
      ...prevState,
      connectionList: prevState.connectionList.map((conn) => ({
        ...conn,
        isExistingConnection: existingConnectionIds.includes(conn.id),
      })),
    }));
  }, [existingConnectionIds.join(',')]);

  const { onChangeConnectionList, onCancel } = useImportExportConnectionsCommon(
    setState,
    finish
  );

  const onSubmit = useCallback(() => {
    if (
      !open ||
      inProgress ||
      inputGeneration !== generation.current ||
      !fileContents ||
      !connectionList.some((connection) => connection.selected)
    ) {
      return;
    }
    setState((prevState) => ({ ...prevState, inProgress: true }));
    void (async () => {
      const filterConnectionIds = connectionList
        .filter((x) => x.selected)
        .map((x) => x.id);
      try {
        await importConnections({
          content: fileContents,
          options: {
            passphrase,
            filterConnectionIds,
            trackingProps: {
              ...trackingProps,
              connection_ids: filterConnectionIds,
            },
          },
        });
      } catch (err: any) {
        setState((prevState) => {
          return {
            ...prevState,
            inProgress: false,
            error: err.message,
          };
        });
        return;
      }
      finish('succeeded');
    })();
  }, [
    open,
    inProgress,
    inputGeneration,
    connectionList,
    fileContents,
    passphrase,
    finish,
    importConnections,
    trackingProps,
  ]);

  const LOAD_CONNECTIONS_FILE_DEBOUNCE_DELAY = 100;
  useEffect(() => {
    if (!open || !filename) {
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      void loadFile(
        { filename, passphrase, existingConnectionIds },
        deserializeConnectionsImpl
      ).then((stateUpdate) => {
        if (active && inputGeneration === generation.current) {
          setState((prevState) =>
            prevState.inputGeneration === inputGeneration
              ? { ...prevState, ...stateUpdate }
              : prevState
          );
        }
      });
    }, LOAD_CONNECTIONS_FILE_DEBOUNCE_DELAY);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    open,
    filename,
    passphrase,
    inputGeneration,
    existingConnectionIds.join(','),
  ]);

  const onChangeFilename = useCallback((filename: string) => {
    const inputGeneration = ++generation.current;
    setState((prevState) => ({
      ...INITIAL_STATE,
      filename,
      passphrase: prevState.passphrase,
      inputGeneration,
    }));
  }, []);

  const onChangePassphrase = useCallback((passphrase: string) => {
    const inputGeneration = ++generation.current;
    setState((prevState) => ({
      ...INITIAL_STATE,
      filename: prevState.filename,
      passphraseRequired: prevState.passphraseRequired,
      passphrase,
      inputGeneration,
    }));
  }, []);

  return {
    onCancel,
    onSubmit,
    onChangeFilename,
    onChangePassphrase,
    onChangeConnectionList,
    state,
  };
}
