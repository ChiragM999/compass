import { useReducer } from 'react';

export function useForceUpdate(): () => void {
  const [, forceUpdate] = useReducer((revision: number) => revision + 1, 0);
  return forceUpdate;
}
