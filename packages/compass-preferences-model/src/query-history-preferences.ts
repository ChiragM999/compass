import type { QueryHistoryFiles } from '@mongodb-js/compass-user-data';
import { createLogger } from '@mongodb-js/compass-logging';
import type { AllPreferences } from './preferences-schema';

const { log, mongoLogId } = createLogger('COMPASS-PREFERENCES');

/** The settings are saved at this point, so a failure here is only logged. */
export async function updateQueryHistoryFiles(
  history: Pick<QueryHistoryFiles, 'trim' | 'refresh'>,
  saved: Partial<AllPreferences>,
  previousLimit: number,
  limit: number
): Promise<void> {
  try {
    if (saved.queryHistoryLimit !== undefined && limit <= previousLimit) {
      await history.trim();
    } else if (
      saved.enableQueryHistory !== undefined ||
      saved.queryHistoryKeepValues !== undefined ||
      saved.enableMyQueries !== undefined
    ) {
      await history.refresh();
    }
  } catch (error) {
    log.warn(
      mongoLogId(1_001_000_490),
      'preferences',
      'Failed to update the query history files',
      { error: error instanceof Error ? error.message : 'Unknown error' }
    );
  }
}
