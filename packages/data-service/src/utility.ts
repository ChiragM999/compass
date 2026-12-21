import { RpcServer } from '@mongodb-js/compass-events';
import type { RpcPort } from '@mongodb-js/compass-events';
import type { BSONSerializeOptions, Document } from 'mongodb';
import { DataServiceImpl } from './data-service-impl';
import type { UnboundDataServiceImplLogger } from './logger';
import { packDocuments } from './packed-documents';
import type { DocumentBatch, PackedDocuments } from './packed-documents';
import { FORWARDED_EVENTS, FORWARDED_METHODS } from './rpc-protocol';
import type {
  DataServiceRpcEvents,
  DeviceFlowInformation,
  DataServiceRpcMethods,
  DataServiceState,
} from './rpc-protocol';

export type { DataServiceRpcMethods } from './rpc-protocol';

function stateOf(dataService: DataServiceImpl): DataServiceState {
  return {
    isConnected: dataService.isConnected(),
    mongoClientConnectionOptions: dataService.getMongoClientConnectionOptions(),
    lastSeenTopology: dataService.getLastSeenTopology(),
    isWritable: dataService.isWritable(),
    csfleMode: dataService.getCSFLEMode(),
  };
}

const CHARTED_SERVER_STATUS = [
  'localTime',
  'uptime',
  'mem',
  'network',
  'connections',
  'opcounters',
  'globalLock',
];

/** The Performance tab asks every second and charts a few of the 30 KB */
function chartedServerStatus(status: Document): Document {
  return Object.fromEntries(
    CHARTED_SERVER_STATUS.filter((key) => key in status).map((key) => [
      key,
      status[key],
    ])
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Ten counters for each collection of the server, of which three are shown */
function shownTopTimes(
  totals: Record<string, unknown>
): Record<string, unknown> {
  const shown: Record<string, unknown> = {};
  for (const [ns, counters] of Object.entries(totals)) {
    shown[ns] =
      isObject(counters) && 'total' in counters
        ? {
            total: counters.total,
            readLock: counters.readLock,
            writeLock: counters.writeLock,
          }
        : counters;
  }
  return shown;
}

type Raw = { raw: true };

async function readPacked(
  dataService: DataServiceImpl,
  options: BSONSerializeOptions | undefined,
  read: (raw?: Raw) => Promise<Document[]>
): Promise<Document[] | PackedDocuments> {
  const bsonOptions = dataService.getDocumentDecoding(options);
  return bsonOptions
    ? packDocuments(await read({ raw: true }), bsonOptions)
    : await read();
}

async function* iteratePacked(
  dataService: DataServiceImpl,
  options: BSONSerializeOptions | undefined,
  iterate: (raw?: Raw) => AsyncGenerator<Document[]>
): AsyncGenerator<DocumentBatch[]> {
  const bsonOptions = dataService.getDocumentDecoding(options);
  const batches = iterate(bsonOptions ? { raw: true } : undefined);
  for await (const documents of batches) {
    yield [
      bsonOptions
        ? packDocuments(documents, bsonOptions)
        : { kind: 'documents', documents },
    ];
  }
}

/**
 * Serves one `DataService` over `port`: the renderer's first call is
 * `connect`, which creates it. Disposing stops serving and disconnects it.
 */
export function serveDataService(
  port: RpcPort,
  logger: UnboundDataServiceImplLogger
): Disposable {
  let dataService: DataServiceImpl | undefined;
  let nextReauthenticationId = 0;
  const reauthentications = new Map<number, PromiseWithResolvers<void>>();

  const connected = (): DataServiceImpl => {
    if (!dataService) throw new Error('The data service is not connected');
    return dataService;
  };

  const forwarded = Object.fromEntries(
    FORWARDED_METHODS.map((name) => [
      name,
      (...args: unknown[]) =>
        (connected()[name] as (...args: unknown[]) => unknown)(...args),
    ])
  ) as Pick<DataServiceRpcMethods, (typeof FORWARDED_METHODS)[number]>;

  const server = RpcServer.create<DataServiceRpcMethods, DataServiceRpcEvents>(
    port,
    {
      ...forwarded,
      async checkPerformanceTabSupport() {
        await connected().checkPerformanceTabSupport();
      },
      serverStatus: async () =>
        chartedServerStatus(await connected().serverStatus()),
      async top() {
        const { totals } = await connected().top();
        return { totals: shownTopTimes(totals) };
      },
      async topForCharts() {
        const reply = await connected().top('charts');
        return 'times' in reply
          ? { times: reply.times }
          : { totals: shownTopTimes(reply.totals) };
      },
      aggregate: (ns, pipeline, options, executionOptions) =>
        readPacked(connected(), options, (raw) =>
          connected().aggregate(
            ns,
            pipeline,
            { ...options, ...raw },
            executionOptions
          )
        ),
      find: (ns, filter, options, executionOptions) =>
        readPacked(connected(), options, (raw) =>
          connected().find(ns, filter, { ...options, ...raw }, executionOptions)
        ),
      sample: (ns, samplingOptions, options, executionOptions) =>
        readPacked(connected(), options, (raw) =>
          connected().sample(
            ns,
            samplingOptions,
            { ...options, ...raw },
            executionOptions
          )
        ),
      aggregateCursorBatches: (ns, pipeline, options) =>
        iteratePacked(connected(), options, (raw) =>
          connected().aggregateCursorBatches(ns, pipeline, {
            ...options,
            ...raw,
          })
        ),
      findCursorBatches: (ns, filter, options) =>
        iteratePacked(connected(), options, (raw) =>
          connected().findCursorBatches(ns, filter, { ...options, ...raw })
        ),
      sampleCursorBatches: (ns, samplingOptions, options, executionOptions) =>
        iteratePacked(connected(), options, (raw) =>
          connected().sampleCursorBatches(
            ns,
            samplingOptions,
            { ...options, ...raw },
            executionOptions
          )
        ),
      async connect(
        {
          connectionOptions,
          notifyDeviceFlow,
          proxyOptions,
          productName,
          productDocsLink,
        },
        signal
      ) {
        if (dataService) {
          throw new Error('The data service is already connected');
        }
        const options = notifyDeviceFlow
          ? {
              ...connectionOptions,
              oidc: {
                ...connectionOptions.oidc,
                notifyDeviceFlow: (information: DeviceFlowInformation) =>
                  server.emit('notifyDeviceFlow', information),
              },
            }
          : connectionOptions;
        const connecting = new DataServiceImpl(options, logger, proxyOptions);
        for (const event of FORWARDED_EVENTS) {
          connecting.on(event, (...args: unknown[]) => {
            server.emit('stateChanged', stateOf(connecting));
            (server.emit as (event: string, ...args: unknown[]) => void)(
              event,
              ...args
            );
          });
        }
        connecting.addReauthenticationHandler(() => {
          const id = nextReauthenticationId++;
          const reauthentication = Promise.withResolvers<void>();
          reauthentications.set(id, reauthentication);
          server.emit('reauthenticationRequested', id);
          return reauthentication.promise;
        });
        await connecting.connect({ signal, productName, productDocsLink });
        dataService = connecting;
        return stateOf(dataService);
      },
      finishReauthentication(id, error) {
        const reauthentication = reauthentications.get(id);
        reauthentications.delete(id);
        if (error === undefined) reauthentication?.resolve();
        else reauthentication?.reject(error);
      },
    }
  );

  return {
    [Symbol.dispose]() {
      for (const reauthentication of reauthentications.values()) {
        reauthentication.reject(new Error('The data service closed'));
      }
      reauthentications.clear();
      server.dispose();
      void dataService?.disconnect().catch(() => {});
    },
  };
}
