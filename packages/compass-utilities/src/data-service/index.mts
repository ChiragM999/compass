import process from 'node:process';

import { listen } from '@mongodb-js/compass-events';
import { serveDataService } from '@mongodb-js/mongodb-data-service/utility';
import { createUtilityLogger } from '../logging.mts';
import type { UtilityParentPort } from '../ipc.mts';
import { currentParentPort, onPort } from '../ipc.mts';

export const name = 'data-service';

/**
 * One process for every `DataService` the renderer creates: each arrives as
 * its own port, and closing the port disconnects it.
 */
export function main(parentPort: UtilityParentPort): Disposable {
  using ds = new DisposableStack();

  ds.use(
    listen(process, 'unhandledRejection', (reason) => {
      throw reason;
    })
  );

  const logger = createUtilityLogger(parentPort, name);
  const served = new Set<Disposable>();
  ds.defer(() => {
    for (const dataService of served) dataService[Symbol.dispose]();
  });

  // Node only saves compiled code on a regular exit, and the host kills this
  // process. Late enough to include what the first connection compiles
  let saveCodeTimer: ReturnType<typeof setTimeout> | undefined;
  ds.defer(() => clearTimeout(saveCodeTimer));

  ds.use(
    onPort(parentPort, (port) => {
      // Web workers have no such module
      saveCodeTimer ??= setTimeout(
        () => process.getBuiltinModule?.('node:module').flushCompileCache(),
        3000
      );
      const dataService = serveDataService(port, logger.log.unbound);
      served.add(dataService);
      listen(
        port,
        'close',
        () => {
          served.delete(dataService);
          dataService[Symbol.dispose]();
        },
        { once: true }
      );
    })
  );

  return ds.move();
}

const parentPort = currentParentPort();
if (parentPort) {
  main(parentPort);
}
