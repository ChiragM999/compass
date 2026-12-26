import {
  analyzeDocuments,
  type MongoDBJSONSchema,
} from '@mongodb-js/mongodb-schema';
import type { DataService } from '@mongodb-js/compass-connections/provider';
import type { Document } from 'bson';
import { foldIdKeys, restoreFoldedIdKeys } from '../utils/id-keys';
import {
  RelationshipSampleValues,
  traverseMongoDBJSONSchema,
} from './relationships';
import { AUTOMATIC_BATCH_SIZE, AUTOMATIC_MINIMUM } from './sampling-options';

const QUIET_DOCUMENTS = 200;
const RANDOM_CURSOR_FRACTION = 0.045;

export async function analyzeAutomaticSample({
  dataService,
  namespace,
  maximum,
  inferRelationships,
  signal,
  maxTimeMS,
  onWaiting,
  onBatch,
  onReadComplete,
}: {
  dataService: Pick<DataService, 'estimatedCount' | 'sampleCursor'>;
  namespace: string;
  maximum: number;
  inferRelationships: boolean;
  signal: AbortSignal;
  maxTimeMS: number;
  onWaiting: () => void;
  onBatch: (documentsRead: number) => void;
  onReadComplete: () => void;
}) {
  let estimatedCount: number | undefined;
  try {
    estimatedCount = await dataService.estimatedCount(
      namespace,
      { maxTimeMS },
      { abortSignal: signal }
    );
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 50
    )
      throw error;
    // Some permissions do not support the count. Keep a bounded random sample.
    signal.throwIfAborted();
  }

  const limit = Math.min(
    maximum,
    Math.max(
      AUTOMATIC_MINIMUM,
      Math.floor((estimatedCount ?? 0) * RANDOM_CURSOR_FRACTION)
    )
  );
  const cursor = dataService.sampleCursor(
    namespace,
    { size: limit },
    { batchSize: AUTOMATIC_BATCH_SIZE, promoteValues: false, maxTimeMS },
    { abortSignal: signal, fallbackReadPreference: 'secondaryPreferred' }
  );
  const seen = new Set<string>();
  const relationshipValues = inferRelationships
    ? new RelationshipSampleValues()
    : undefined;
  let documentsRead = 0;
  let quiet = 0;
  const stop: { reason: 'quiet' | 'maximum' | 'whole' } = { reason: 'whole' };

  async function inspectBatch(documents: Document[]) {
    const accessor = await analyzeDocuments(documents, {
      signal,
      storeValues: false,
    });
    const schema = restoreFoldedIdKeys(
      await accessor.getMongoDBJsonSchema({ signal })
    );
    const previous = seen.size;
    for (const field of traverseMongoDBJSONSchema(schema)) {
      if (field.path.length) {
        seen.add(JSON.stringify([field.path, field.schema.bsonType]));
      }
    }
    relationshipValues?.add(documents, schema);
    quiet = seen.size === previous ? quiet + documents.length : 0;
    documentsRead += documents.length;
    onBatch(documentsRead);
  }

  async function* readBatches(): AsyncGenerator<Document> {
    let batch: Document[] = [];
    for await (const doc of cursor) {
      signal.throwIfAborted();
      batch.push(foldIdKeys(doc));
      if (
        batch.length < AUTOMATIC_BATCH_SIZE &&
        documentsRead + batch.length < limit
      )
        continue;
      await inspectBatch(batch);
      for (const folded of batch) yield folded;
      batch = [];
      if (documentsRead >= AUTOMATIC_MINIMUM && quiet >= QUIET_DOCUMENTS) {
        stop.reason = 'quiet';
        return;
      }
      if (documentsRead >= limit) {
        stop.reason = 'maximum';
        return;
      }
      onWaiting();
    }
    if (batch.length) {
      await inspectBatch(batch);
      for (const folded of batch) yield folded;
    }
  }

  const accessor = await analyzeDocuments(readBatches(), {
    signal,
    storeValues: false,
  });
  signal.throwIfAborted();
  onReadComplete();
  const schema: MongoDBJSONSchema = restoreFoldedIdKeys(
    await accessor.getMongoDBJsonSchema({ signal })
  );
  return {
    schema,
    sampleValues: relationshipValues?.forSchema(schema) ?? [],
    sampling: {
      documentsRead,
      stopReason: stop.reason,
      hint:
        stop.reason === 'maximum' && quiet < QUIET_DOCUMENTS
          ? limit === maximum
            ? 'New fields or types were still appearing. Raise the maximum to sample more.'
            : 'New fields or types were still appearing at the sample limit for this collection.'
          : undefined,
    },
  };
}
