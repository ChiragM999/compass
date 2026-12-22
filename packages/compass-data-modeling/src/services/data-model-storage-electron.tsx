import React from 'react';
import { FileUserData } from '@mongodb-js/compass-user-data';
import {
  CollectionLinkProvider,
  CollectionLinkService,
} from '@mongodb-js/compass-components';
import { DataModelStorageServiceProvider } from '../provider';
import type { createCollectionLinkFileStorage } from './collection-link-storage';
import type {
  DataModelStorage,
  MongoDBDataModelDescription,
  MongoDBDataModelDescriptionSchema,
} from './data-model-storage';

class DataModelStorageElectron implements DataModelStorage {
  private userData:
    FileUserData<typeof MongoDBDataModelDescriptionSchema> | undefined;

  private readonly basePath?: string;

  constructor(basePath?: string) {
    this.basePath = basePath;
  }

  private async getUserData() {
    if (!this.userData) {
      const { MongoDBDataModelDescriptionSchema } =
        await import('./data-model-storage.js');
      this.userData ??= new FileUserData(
        MongoDBDataModelDescriptionSchema,
        'DataModelDescriptions',
        { basePath: this.basePath }
      );
    }
    return this.userData;
  }

  async save(description: MongoDBDataModelDescription) {
    const saved = await (
      await this.getUserData()
    ).write(description.id, description);
    if (saved) refreshLinks();
    return saved;
  }
  async delete(id: MongoDBDataModelDescription['id']) {
    const deleted = await (await this.getUserData()).delete(id);
    if (deleted) refreshLinks();
    return deleted;
  }
  async loadAll(): Promise<MongoDBDataModelDescription[]> {
    try {
      const userData = await this.getUserData();
      const res = await userData.readAll();
      return res.data;
    } catch {
      return [];
    }
  }
  async load(id: string): Promise<MongoDBDataModelDescription | null> {
    return (
      (await this.loadAll()).find((item) => {
        return item.id === id;
      }) ?? null
    );
  }
}

const storage = new DataModelStorageElectron();
// Loaded with the first document: it needs zod, which would slow the start
const loadLinkStorage = async () => {
  const { createCollectionLinkFileStorage, getDiagramCollectionLinks } =
    await import('./collection-link-storage.js');
  linkFiles ??= createCollectionLinkFileStorage();
  return { files: linkFiles, getDiagramCollectionLinks };
};
let linkFiles: ReturnType<typeof createCollectionLinkFileStorage> | undefined;
let linksRead = false;
const links = new CollectionLinkService(
  async () => {
    linksRead = true;
    const { files, getDiagramCollectionLinks } = await loadLinkStorage();
    const [remembered, fileLinks, diagrams] = await Promise.all([
      files.readChoices(),
      files.readFiles(),
      storage.loadAll().then(getDiagramCollectionLinks),
    ]);
    return { remembered, files: fileLinks, diagrams };
  },
  async (choices) => (await loadLinkStorage()).files.writeChoices(choices)
);

// A diagram is saved after every edit
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
function refreshLinks() {
  if (!linksRead) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    void links.reload().catch(() => undefined);
  }, 1000);
}

export const DataModelStorageServiceProviderElectron: React.FunctionComponent<{
  children?: React.ReactNode;
}> = ({ children }) => {
  return (
    <DataModelStorageServiceProvider storage={storage}>
      <CollectionLinkProvider value={links}>{children}</CollectionLinkProvider>
    </DataModelStorageServiceProvider>
  );
};

export default storage;
