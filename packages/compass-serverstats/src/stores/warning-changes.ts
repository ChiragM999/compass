// Activation and the first top sample have no chart data to emit.
const listeners = new Set<() => void>();

export function subscribeToWarnings(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyWarningsChanged() {
  for (const listener of listeners) {
    listener();
  }
}
