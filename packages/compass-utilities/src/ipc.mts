import { listen, type EventSource } from '@mongodb-js/compass-events';

/**
 * What a utility talks to its host through: Electron's `process.parentPort`
 * in Compass, the worker's global scope in Compass Web. Both emit `message`
 * events carrying `ports` and accept `postMessage`.
 */
export type UtilityParentPort = EventSource & {
  postMessage(message: unknown): void;
};

/**
 * The parent port of the process or worker this code runs in, or `undefined`
 * when it runs anywhere else (e.g. imported by a test), so a utility only
 * starts when it is the entry point.
 */
export function currentParentPort(): UtilityParentPort | undefined {
  if (process.parentPort) return process.parentPort;
  if ('WorkerGlobalScope' in globalThis) return globalThis;
  return undefined;
}

// Long enough to not start again for someone who reconnects
const IDLE_MS = 30_000;

/**
 * The host hands a utility its MessagePorts over `parentPort`, one per renderer
 * (or other peer) that wants to talk to it. `handler` attaches its listeners
 * before the port is started, so no message posted ahead of time is dropped.
 *
 * In Compass the port is really Electron's `MessagePortMain`, which only shares
 * `postMessage`, `start` and `close` with a DOM `MessagePort`: reach its events
 * through `listen` and friends, never `.on` or `.addEventListener`.
 *
 * Once every port has been closed for a while, the utility tells the host how
 * many it got. The host can end it if none is on its way. A message without a
 * port only starts the utility early, and it waits for one just as long.
 */
export function onPort(
  parentPort: UtilityParentPort,
  handler: (port: MessagePort) => void
): Disposable {
  using ds = new DisposableStack();
  let received = 0;
  let open = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  ds.defer(() => clearTimeout(idleTimer));

  const waitForPort = () => {
    clearTimeout(idleTimer);
    if (open === 0) {
      idleTimer = setTimeout(() => {
        parentPort.postMessage({ channel: 'compass:idle', data: received });
      }, IDLE_MS);
    }
  };
  const onClose = () => {
    open--;
    waitForPort();
  };

  ds.use(
    listen(
      parentPort,
      'message',
      ({ ports }: { ports: readonly MessagePort[] }) => {
        for (const port of ports) {
          received++;
          open++;
          clearTimeout(idleTimer);
          handler(port);
          listen(port, 'close', onClose, { once: true });
          port.start();
        }
        waitForPort();
      }
    )
  );
  return ds.move();
}
