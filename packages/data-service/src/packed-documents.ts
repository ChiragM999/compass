import { deserialize } from 'bson';
import type { BSONSerializeOptions, Document } from 'mongodb';

/**
 * Documents as the server sent them. Decoding in the utility would mean walking
 * every value, copying it and restoring its class in the renderer, so the bytes
 * cross the boundary instead and are decoded once, where they are used.
 */
export type PackedDocuments = {
  kind: 'packed-documents';
  chunks: { bytes: Uint8Array; starts: number[] }[];
  bsonOptions: BSONSerializeOptions;
};

/** One batch of a cursor. Never a document itself, which can have any field */
export type DocumentBatch =
  PackedDocuments | { kind: 'documents'; documents: Document[] };

export interface DocumentDecoding {
  /**
   * How documents read with these options have to be decoded, or `null` when
   * only the driver can do it: it decrypts and marks fields while decoding
   */
  getDocumentDecoding(
    options?: BSONSerializeOptions
  ): BSONSerializeOptions | null;
}

function isBytes(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array;
}

/** @param documents result of a read with the driver's `raw` option */
export function packDocuments(
  documents: Document[],
  bsonOptions: BSONSerializeOptions
): PackedDocuments {
  const chunks: PackedDocuments['chunks'] = [];
  for (let i = 0; i < documents.length;) {
    const first = documents[i];
    if (!isBytes(first)) throw new Error('Expected the bytes of a document');
    // The documents of one reply are next to each other in the same buffer
    const starts: number[] = [];
    let end = first.byteOffset;
    for (; i < documents.length; i++) {
      const bytes = documents[i];
      if (!isBytes(bytes)) throw new Error('Expected the bytes of a document');
      if (bytes.buffer !== first.buffer || bytes.byteOffset < end) break;
      starts.push(bytes.byteOffset - first.byteOffset);
      end = bytes.byteOffset + bytes.byteLength;
    }
    chunks.push({
      // Sending a view copies the whole buffer behind it
      bytes: new Uint8Array(first.buffer.slice(first.byteOffset, end)),
      starts,
    });
  }
  return { kind: 'packed-documents', chunks, bsonOptions };
}

function* decode({
  chunks,
  bsonOptions: { enableUtf8Validation, ...options },
}: PackedDocuments): Generator<Document> {
  for (const { bytes, starts } of chunks) {
    for (const index of starts) {
      // Same options as the driver uses for the documents of a cursor
      yield deserialize(bytes, {
        ...options,
        index,
        allowObjectSmallerThanBufferSize: true,
        validation: {
          utf8: enableUtf8Validation === false ? false : { writeErrors: false },
        },
      });
    }
  }
}

export function unpackDocuments(
  result: Document[] | PackedDocuments
): Document[] {
  return Array.isArray(result) ? result : [...decode(result)];
}

/** Decodes a document when it is asked for, not a whole batch ahead */
export async function* unpackBatches(
  batches: AsyncGenerator<DocumentBatch>
): AsyncGenerator<Document> {
  for await (const batch of batches) {
    const documents =
      batch.kind === 'documents' ? batch.documents : decode(batch);
    // Not `yield*`: see `flattenBatches`
    for (const document of documents) yield document;
  }
}
