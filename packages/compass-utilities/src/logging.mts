import process from 'node:process';
import { createGenericLogger } from '@mongodb-js/compass-logging';
import type { Logger } from '@mongodb-js/compass-logging';
import type { UtilityParentPort } from './ipc.mts';

const SEND_DELAY = 500;

/**
 * Same logger the rest of Compass uses (severities, `mongoLogId`, debug
 * output). Lines are formatted here and posted to the host over `parentPort`:
 * main in Compass, which writes them with its own and the renderer's, or the
 * page in Compass Web, which hands them to its logger.
 *
 * `name` is the utility's directory name; its upper-cased form is the log
 * component. Logs one line identifying the process, so every utility's boot
 * shows up the same way.
 *
 * Every line is tagged with `utility` and `pid`: code that logs through
 * `log.unbound` (DataServiceImpl, for one) picks its own component, so the
 * component alone does not say which process wrote the line.
 */
export function createUtilityLogger(
  parentPort: UtilityParentPort,
  name: string
): Logger {
  // Stringified, not templated: web workers have no `process.pid`, and a bare
  // `undefined` would make the line invalid JSON
  const tag = `,${JSON.stringify({ utility: name, pid: process.pid }).slice(
    1
  )}`;
  // Every message wakes this process and the host, and one database command
  // logs three lines. Warnings and errors are sent at once
  let pendingLines = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = () => {
    clearTimeout(timer);
    timer = undefined;
    const line = pendingLines;
    pendingLines = '';
    parentPort.postMessage({ channel: 'compass:log', data: { line } });
  };
  const logger = createGenericLogger(
    name.toUpperCase(),
    (_channel, { line }: { line: string }) => {
      pendingLines += line.replace(/}(\s*)$/, `${tag}$1`);
      if (/"s":"[ID]/.test(line)) {
        timer ??= setTimeout(send, SEND_DELAY);
      } else {
        send();
      }
    }
  );
  logger.log.info(logger.mongoLogId(1_001_000_442), 'Utility', 'Started', {
    pid: process.pid,
    ppid: process.ppid,
    startupMs: performance.now(),
  });
  send();
  return logger;
}
