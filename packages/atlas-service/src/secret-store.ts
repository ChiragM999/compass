import { FileUserData, z } from '@mongodb-js/compass-user-data';
import { safeStorage } from 'electron';

const AtlasPluginStateSchema = z.string().optional();

export class SecretStore {
  private readonly userData: FileUserData<typeof AtlasPluginStateSchema>;
  private readonly fileName = 'AtlasPluginState';
  private pendingWrite = Promise.resolve();
  constructor(basePath?: string) {
    this.userData = new FileUserData(AtlasPluginStateSchema, 'AtlasState', {
      basePath,
    });
  }

  async getState(): Promise<string | undefined> {
    try {
      const data = await this.userData.readOne(this.fileName);
      if (!data) {
        return undefined;
      }
      return safeStorage.decryptString(Buffer.from(data, 'base64'));
    } catch {
      return undefined;
    }
  }

  setState(value: string | undefined): Promise<void> {
    const write = this.pendingWrite.then(async () => {
      const saved =
        value === undefined
          ? await this.userData.delete(this.fileName)
          : await this.userData.write(
              this.fileName,
              safeStorage.encryptString(value).toString('base64')
            );
      if (!saved) {
        throw new Error('Could not update the stored Atlas sign-in state');
      }
    });
    this.pendingWrite = write.catch(() => {});
    return write;
  }

  flush(): Promise<void> {
    return this.pendingWrite;
  }
}
