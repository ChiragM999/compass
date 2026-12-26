import type { DataService } from '@mongodb-js/mongodb-data-service';
import { getProductionProtection } from './production-protection';

const writeMethods = new Set<string>([
  'bulkWrite',
  'createCollection',
  'createDataKey',
  'createIndex',
  'createSearchIndex',
  'createView',
  'deleteMany',
  'deleteOne',
  'dropCollection',
  'dropDatabase',
  'dropIndex',
  'dropSearchIndex',
  'dropStreamProcessor',
  'findOneAndReplace',
  'findOneAndUpdate',
  'insertMany',
  'insertOne',
  'killOp',
  'previewUpdate',
  'renameCollection',
  'replaceOne',
  'startStreamProcessor',
  'stopStreamProcessor',
  'updateCollection',
  'updateMany',
  'updateOne',
  'updateSearchIndex',
] satisfies (keyof DataService)[]);

function writesFromPipeline(pipeline: unknown): boolean {
  return (
    Array.isArray(pipeline) &&
    pipeline.some(
      (stage: unknown) =>
        typeof stage === 'object' &&
        stage !== null &&
        (Object.hasOwn(stage, '$out') || Object.hasOwn(stage, '$merge'))
    )
  );
}

function getProductionWriteError(id: string): Error | undefined {
  if (getProductionProtection(id) === 'locked') {
    return new Error(
      'Writes are locked for this production connection. Unlock in the connection menu and try again.'
    );
  }
}

export function assertProductionWriteAllowed(id: string): void {
  const error = getProductionWriteError(id);
  if (error) {
    throw error;
  }
}

export function protectProductionWrites(
  service: DataService,
  id: string,
  isActive: () => boolean,
  onDisconnect: () => void
): DataService {
  function writeError(): Error | undefined {
    if (!isActive()) {
      return new Error('This connection is closed. Reconnect and try again.');
    }
    return getProductionWriteError(id);
  }

  function aggregateCursor(
    ...args: Parameters<DataService['aggregateCursor']>
  ) {
    const check = () =>
      writesFromPipeline(args[1]) ? writeError() : undefined;
    const initialError = check();
    return (async function* () {
      // A cursor can be consumed after the connection has relocked.
      const error = initialError ?? check();
      if (error) {
        throw error;
      }
      yield* service.aggregateCursor(...args);
    })();
  }

  const facade: DataService = Object.create(Reflect.getPrototypeOf(service));
  for (
    let source: object | null = service;
    source && source !== Object.prototype;
    source = Reflect.getPrototypeOf(source)
  ) {
    for (const key of Reflect.ownKeys(source)) {
      if (key === 'constructor' || Object.hasOwn(facade, key)) {
        continue;
      }
      const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
      if (!descriptor) {
        continue;
      }
      const original: unknown = descriptor.value;
      if (typeof original !== 'function') {
        Object.defineProperty(facade, key, {
          configurable: descriptor.configurable,
          enumerable: descriptor.enumerable,
          get(): unknown {
            return Reflect.get(service, key);
          },
          set:
            descriptor.writable || descriptor.set
              ? (value: unknown) => {
                  Reflect.set(service, key, value);
                }
              : undefined,
        });
        continue;
      }

      const isWrite = typeof key === 'string' && writeMethods.has(key);
      const isAggregate = key === 'aggregate' || key === 'explainAggregate';
      Object.defineProperty(facade, key, {
        ...descriptor,
        value: new Proxy(original, {
          apply(method, _receiver: unknown, args: unknown[]): unknown {
            if (key === 'disconnect') {
              onDisconnect();
            }
            if (key === 'aggregateCursor') {
              return Reflect.apply(aggregateCursor, service, args);
            }
            if (isWrite || (isAggregate && writesFromPipeline(args[1]))) {
              const error = writeError();
              if (error) {
                return Promise.reject(error);
              }
            }
            const result: unknown = Reflect.apply(method, service, args);
            return result === service ? facade : result;
          },
        }),
      });
    }
  }
  return facade;
}
