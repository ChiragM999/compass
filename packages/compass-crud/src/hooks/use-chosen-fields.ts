import { useCallback, useSyncExternalStore } from 'react';
import { getChosenFields, subscribeChosenFields } from '../utils/chosen-fields';

export function useChosenFields(namespace: string) {
  const getSnapshot = useCallback(
    () => getChosenFields(namespace),
    [namespace]
  );
  return useSyncExternalStore(subscribeChosenFields, getSnapshot);
}
