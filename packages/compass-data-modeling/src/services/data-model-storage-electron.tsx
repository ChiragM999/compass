import React from 'react';
import { FileUserData } from '@mongodb-js/compass-user-data';
import { DataModelStorageServiceProvider } from '../provider';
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
    return (await this.getUserData()).write(description.id, description);
  }
  async delete(id: MongoDBDataModelDescription['id']) {
    return (await this.getUserData()).delete(id);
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

export const DataModelStorageServiceProviderElectron: React.FunctionComponent<{
  children?: React.ReactNode;
}> = ({ children }) => {
  return (
    <DataModelStorageServiceProvider storage={storage}>
      {children}
    </DataModelStorageServiceProvider>
  );
};

export default storage;
