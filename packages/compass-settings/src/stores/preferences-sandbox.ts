import type {
  PreferencesAccess,
  UserConfigurablePreferences,
  PreferenceStateInformation,
} from '@mongodb-js/compass-preferences-model';
import { pick } from '../utils/pick';

// Wrapper class for preferences to be able to pass it as a thunk extra arg
// service
export class PreferencesSandbox {
  private _sandbox: PreferencesAccess | null = null;
  private initialValues: Partial<UserConfigurablePreferences> = {};
  private readonly editedFields = new Set<keyof UserConfigurablePreferences>();
  private get sandbox() {
    if (!this._sandbox) {
      throw new Error('Trying to access sandbox before setup was called');
    }
    return this._sandbox;
  }
  private preferences: Pick<
    PreferencesAccess,
    'createSandbox' | 'getPreferences' | 'savePreferences'
  >;
  constructor(
    preferences: Pick<
      PreferencesAccess,
      'createSandbox' | 'getPreferences' | 'savePreferences'
    >
  ) {
    this.preferences = preferences;
  }

  async setupSandbox() {
    const sandbox = await this.preferences.createSandbox();
    this.initialValues = await sandbox.getSettingsUIPreferences();
    this.editedFields.clear();
    this._sandbox = sandbox;
  }

  async updateField<T extends keyof UserConfigurablePreferences>(
    field: T,
    value: UserConfigurablePreferences[T]
  ) {
    const sandbox = this.sandbox;
    await sandbox.savePreferences({ [field]: value });
    if (sandbox === this._sandbox) {
      this.editedFields.add(field);
    }
  }

  async getSandboxState(): Promise<{
    userPreferences: Partial<UserConfigurablePreferences>;
    preferenceStates: PreferenceStateInformation;
    updatedFields: (keyof UserConfigurablePreferences)[];
  }> {
    const [userPreferences, preferenceStates] = await Promise.all([
      this.sandbox.getSettingsUIPreferences(),
      this.sandbox.getPreferenceStates(),
    ]);
    const updatedFields = [...this.editedFields].filter(
      (k) =>
        JSON.stringify(userPreferences[k]) !==
          JSON.stringify(this.initialValues[k]) &&
        preferenceStates[k] === undefined
    );
    return { userPreferences, preferenceStates, updatedFields };
  }

  async applySandboxChangesToPreferences(
    dateShortcutChanges?: Pick<UserConfigurablePreferences, 'dateShortcuts'>
  ) {
    const { userPreferences, updatedFields } = await this.getSandboxState();
    const patch = {
      ...pick(userPreferences, updatedFields),
      ...dateShortcutChanges,
    };
    await this.preferences.savePreferences(patch);
    this.initialValues = { ...this.initialValues, ...patch };
  }
}
