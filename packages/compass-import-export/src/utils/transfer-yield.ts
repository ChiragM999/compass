import { performance } from 'perf_hooks';
import { setTimeout } from 'timers/promises';

export function createTransferYield() {
  let lastYield = performance.now();

  return function yieldIfNeeded(): Promise<void> | undefined {
    // Let timers and rendering run when a stream keeps supplying buffered data.
    if (performance.now() - lastYield >= 8) {
      return setTimeout(0).then(() => {
        lastYield = performance.now();
      });
    }
    return undefined;
  };
}
