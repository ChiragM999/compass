import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

const MAX_BYTES = 256 * 1024;

export type FieldValueFileReadResult =
  | { status: 'read'; text: string }
  | { status: 'missing' }
  | {
      status: 'invalid';
      reason:
        'unreadable' | 'not-regular-file' | 'file-too-large' | 'invalid-json';
    };

export function createFieldValueFileReader(userDataPath: string) {
  const path = join(userDataPath, 'FieldValues', 'values.json');
  return {
    path,
    async read(): Promise<FieldValueFileReadResult> {
      try {
        const handle = await open(
          path,
          constants.O_RDONLY | constants.O_NONBLOCK
        );
        try {
          const stat = await handle.stat();
          if (!stat.isFile()) {
            return { status: 'invalid', reason: 'not-regular-file' };
          }
          if (stat.size > MAX_BYTES) {
            return { status: 'invalid', reason: 'file-too-large' };
          }
          const buffer = Buffer.alloc(MAX_BYTES + 1);
          let offset = 0;
          while (offset < buffer.length) {
            const { bytesRead } = await handle.read(
              buffer,
              offset,
              buffer.length - offset,
              null
            );
            if (bytesRead === 0) break;
            offset += bytesRead;
          }
          if (offset > MAX_BYTES) {
            return { status: 'invalid', reason: 'file-too-large' };
          }
          let text: string;
          try {
            text = new TextDecoder('utf-8', {
              fatal: true,
              ignoreBOM: true,
            }).decode(buffer.subarray(0, offset));
          } catch {
            return { status: 'invalid', reason: 'invalid-json' };
          }
          return { status: 'read', text };
        } finally {
          await handle.close();
        }
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ENOENT'
        ) {
          return { status: 'missing' };
        }
        return { status: 'invalid', reason: 'unreadable' };
      }
    },
  };
}
