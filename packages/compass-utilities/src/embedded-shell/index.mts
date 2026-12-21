import process from 'node:process';
import { createRequire } from 'node:module';

import { listen } from '@mongodb-js/compass-events';
import { ShellSession } from '@mongodb-js/compass-shell/utility';
import type { UtilityParentPort } from '../ipc.mts';
import { currentParentPort, onPort } from '../ipc.mts';
import { createUtilityLogger } from '../logging.mts';

export const name = 'embedded-shell';

// The worker loads this file itself, so it has to exist on disk outside the
// asar archive (it is unpacked when Compass is packaged)
function resolveWorkerRuntimePath(): string {
  const { resolve } = createRequire(import.meta.url);
  let file: string;
  try {
    // compass/shell-worker/build.js puts a build without the TypeScript
    // compiler next to this file
    file = resolve('./shell-worker/worker-runtime.js');
  } catch {
    file = resolve('@mongosh/node-runtime-worker-thread/worker-runtime');
  }
  return file.replace(/\.asar(?!\.unpacked)/, '.asar.unpacked');
}

export function main(parentPort: UtilityParentPort): Disposable {
  using ds = new DisposableStack();
  const workerRuntimePath = resolveWorkerRuntimePath();
  const logger = createUtilityLogger(parentPort, name);

  ds.use(
    listen(process, 'unhandledRejection', (reason) => {
      throw reason;
    })
  );

  // Only live sessions are kept, so an ended one can be collected
  const sessions = new Set<ShellSession>();
  ds.defer(() => {
    for (const session of sessions) session[Symbol.dispose]();
  });

  ds.use(
    onPort(parentPort, (port) => {
      const session = new ShellSession(port, { logger, workerRuntimePath });
      sessions.add(session);
      listen(session, 'close', () => sessions.delete(session), { once: true });
    })
  );

  return ds.move();
}

const parentPort = currentParentPort();
if (parentPort) {
  main(parentPort);
}
