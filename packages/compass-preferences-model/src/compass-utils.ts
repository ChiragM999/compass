import type { ParsedGlobalPreferencesResult } from './global-config';
import type { PreferencesAccess } from './preferences';
import type { UserStorage } from './user-storage';
import { UserStorageImpl } from './user-storage';
import { getActiveUserId } from './utils';
import { setupPreferences } from './setup-preferences';
import type { PreferencesSafeStorage } from './preferences-persistent-storage';
import { createLogger } from '@mongodb-js/compass-logging';

const { log, mongoLogId } = createLogger('COMPASS-PREFERENCES');

export async function setupPreferencesAndUser(
  globalPreferences: ParsedGlobalPreferencesResult,
  safeStorage: PreferencesSafeStorage
): Promise<{ userStorage: UserStorage; preferences: PreferencesAccess }> {
  const preferences = await setupPreferences(globalPreferences, safeStorage);
  const userStorage = new UserStorageImpl();
  const user = await userStorage.getOrCreate(getActiveUserId(preferences));
  // update user info (telemetryAnonymousId and userCreatedAt) in preferences to
  // make sure user info is in sync between preferences and UserStorage and can
  // be accessed in renderer without the need to use UserStorage directly (we
  // can't access the same UserStorage instance in renderer)
  try {
    await preferences.savePreferences({
      telemetryAnonymousId: user.id,
      userCreatedAt: user.createdAt.getTime(),
    });
  } catch (err) {
    // A read-only settings folder or a full disk must not stop the app from
    // starting
    log.warn(
      mongoLogId(1_001_000_466),
      'preferences',
      'Could not save the user info at startup',
      { error: err instanceof Error ? err.name : undefined }
    );
  }
  await userStorage.updateUser(user.id, {
    lastUsed: new Date(),
  });
  return { preferences, userStorage };
}
