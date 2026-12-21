import { type HadronIpcMain, ipcMain } from '@mongodb-js/hadron-ipc';
import { createLogger } from '@mongodb-js/compass-logging';
import { FileUserData, z } from '@mongodb-js/compass-user-data';
import type { IUserData } from '@mongodb-js/compass-user-data';
import type { FolderOrganization, FolderStorage } from './folder-storage';
import { isFolderNameEqual } from './folder';
import { reconcileFolderOrganization } from './folder-recovery';

const { log, mongoLogId } = createLogger('FOLDER-STORAGE');

export type FolderStorageIPCMain = Pick<HadronIpcMain, 'createHandle'>;

const FolderSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    lastModifiedAt: z.coerce
      .date()
      .optional()
      .catch(undefined)
      .transform((x) => (x !== undefined ? new Date(x) : x)),
    color: z.string().optional(),
  })
  .loose();

const FolderOrganizationSchema: z.Schema<FolderOrganization> = z
  .object({
    folders: z.array(FolderSchema),
    assignments: z.record(z.string(), z.string()),
  })
  .loose();

// The folder organization document is a singleton: there's one per user, so
// it's always read and written under this same fixed id rather than one per
// folder. The id is qualified with "folder" because this value reaches
// FileUserData, where a bare "organization" would read as an Atlas org id.
const FOLDER_ORGANIZATION_ID = 'folder-organization';

const EMPTY_FOLDER_ORGANIZATION: FolderOrganization = {
  folders: [],
  assignments: {},
};

function applyOrganizationChanges(
  current: FolderOrganization,
  previous: FolderOrganization,
  updated: FolderOrganization
): FolderOrganization {
  const folders = new Map(current.folders.map((folder) => [folder.id, folder]));
  const previousFolders = new Map(
    previous.folders.map((folder) => [folder.id, folder])
  );
  const updatedIds = new Set(updated.folders.map(({ id }) => id));

  for (const { id } of previous.folders) {
    if (!updatedIds.has(id)) {
      folders.delete(id);
    }
  }
  for (const updatedFolder of updated.folders) {
    const { id, name, color, lastModifiedAt } = updatedFolder;
    const old = previousFolders.get(id);
    if (
      old?.name !== name &&
      [...folders.values()].some(
        (folder) => folder.id !== id && isFolderNameEqual(folder.name, name)
      )
    ) {
      throw new Error('A folder with this name already exists');
    }
    if (!old) {
      folders.set(id, updatedFolder);
      continue;
    }
    const changes = {
      ...(old.name !== name && { name }),
      ...(old.color !== color && { color }),
      ...(old.lastModifiedAt?.getTime() !== lastModifiedAt?.getTime() && {
        lastModifiedAt,
      }),
    };
    if (Object.keys(changes).length > 0) {
      const currentFolder = folders.get(id);
      if (!currentFolder) {
        throw new Error('The folder was removed in another window');
      }
      folders.set(id, { ...currentFolder, ...changes });
    }
  }

  const assignments = { ...current.assignments };
  for (const [id, oldFolder] of Object.entries(previous.assignments)) {
    if (
      !Object.hasOwn(updated.assignments, id) &&
      (updatedIds.has(oldFolder) || assignments[id] === oldFolder)
    ) {
      delete assignments[id];
    }
  }
  for (const [id, folderId] of Object.entries(updated.assignments)) {
    if (previous.assignments[id] !== folderId) {
      if (!folders.has(folderId)) {
        throw new Error('The destination folder was removed in another window');
      }
      assignments[id] = folderId;
    }
  }
  return reconcileFolderOrganization({
    folders: [...folders.values()],
    assignments,
  }).folderOrganization;
}

class CompassMainFolderStorage implements FolderStorage {
  private pendingSave = Promise.resolve();
  private readonly userData: IUserData<typeof FolderOrganizationSchema>;

  constructor(
    userData: IUserData<typeof FolderOrganizationSchema>,
    ipcMain: FolderStorageIPCMain
  ) {
    this.userData = userData;
    ipcMain.createHandle<FolderStorage>('FolderStorage', this, [
      'load',
      'save',
    ]);
  }

  async load(): Promise<FolderOrganization> {
    let folderOrganization: FolderOrganization;
    try {
      folderOrganization =
        (await this.userData.readOne(FOLDER_ORGANIZATION_ID, {
          ignoreErrors: true,
        })) ?? EMPTY_FOLDER_ORGANIZATION;
    } catch (err) {
      log.error(
        mongoLogId(1_001_000_456),
        'Folder Storage',
        'Failed to load folder organization',
        { message: (err as Error).message }
      );
      return EMPTY_FOLDER_ORGANIZATION;
    }

    const { folderOrganization: reconciled, danglingAssignments } =
      reconcileFolderOrganization(folderOrganization);
    const danglingCount = Object.keys(danglingAssignments).length;
    if (danglingCount > 0) {
      log.warn(
        mongoLogId(1_001_000_461),
        'Folder Storage',
        'Dropped assignments pointing at a folder that no longer exists',
        { count: danglingCount }
      );
    }
    return reconciled;
  }

  save(options: Parameters<FolderStorage['save']>[0]): Promise<void> {
    const pending = this.pendingSave.then(() => this.commit(options));
    this.pendingSave = pending.catch(() => undefined);
    return pending;
  }

  private async commit({
    folderOrganization,
    previousOrganization,
  }: Parameters<FolderStorage['save']>[0]): Promise<void> {
    try {
      if (previousOrganization) {
        const current = await this.userData
          .readOne(FOLDER_ORGANIZATION_ID, {
            ignoreErrors: false,
          })
          .catch((error: unknown) => {
            if (
              error instanceof Error &&
              'code' in error &&
              error.code === 'ENOENT'
            ) {
              return EMPTY_FOLDER_ORGANIZATION;
            }
            throw error;
          });
        folderOrganization = applyOrganizationChanges(
          current ?? EMPTY_FOLDER_ORGANIZATION,
          previousOrganization,
          folderOrganization
        );
      }
      const ok = await this.userData.write(
        FOLDER_ORGANIZATION_ID,
        folderOrganization
      );
      // write() reports file system / network failures by returning false
      // rather than throwing, so a failed save has to be checked explicitly
      // or it looks identical to a successful one to the caller.
      if (!ok) {
        throw new Error('Failed to write folder organization');
      }
    } catch (err) {
      log.error(
        mongoLogId(1_001_000_457),
        'Folder Storage',
        'Failed to save folder organization',
        { message: (err as Error).message }
      );
      throw err;
    }
  }
}

// Exported as a value, not just a type, so the injected-userData constructor
// can be exercised directly in tests without going through the
// IPC-registering singleton factory below.
export { CompassMainFolderStorage };

let mainFolderStorage: CompassMainFolderStorage | null = null;

export const initCompassMainFolderStorage = (
  basePath?: string,
  __TEST_IPC_MAIN?: FolderStorageIPCMain,
  __TEST_IGNORE_SINGLETON?: boolean
): CompassMainFolderStorage => {
  let ipcMainToBeUsed: FolderStorageIPCMain | undefined = ipcMain;
  if (process.env.NODE_ENV === 'test' && __TEST_IPC_MAIN) {
    ipcMainToBeUsed = __TEST_IPC_MAIN;
  }

  if (!ipcMainToBeUsed) {
    throw new Error(
      'Cannot initialize CompassFolderStorage outside of main process'
    );
  }

  if (!mainFolderStorage || __TEST_IGNORE_SINGLETON) {
    mainFolderStorage = new CompassMainFolderStorage(
      new FileUserData(FolderOrganizationSchema, 'Folders', { basePath }),
      ipcMainToBeUsed
    );
  }

  return mainFolderStorage;
};

export const getCompassMainFolderStorage = (): CompassMainFolderStorage => {
  if (!mainFolderStorage) {
    throw new Error(
      'FolderStorage not initialized, did you forget to call initCompassMainFolderStorage'
    );
  }
  return mainFolderStorage;
};
