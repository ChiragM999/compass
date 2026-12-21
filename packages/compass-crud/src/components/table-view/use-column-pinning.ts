import { useCallback, useMemo } from 'react';
import { useCurrentValueRef } from '@mongodb-js/compass-components';
import { useTabState } from '@mongodb-js/compass-workspaces/provider';
import type { ColumnPinning } from './table-contract';

type Key = string | number;
const rootDefault: readonly Key[] = ['_id'];
const nestedDefault: readonly Key[] = [];
const emptyPins: Record<string, Key[]> = {};

export function usePinnedColumns(path: readonly Key[]) {
  const [pins, setPins] = useTabState<Record<string, Key[]>>(
    'pinnedColumns',
    emptyPins
  );
  const pathId = JSON.stringify(path);
  const onPinnedColumnsChange = useCallback(
    (next: Key[]) => {
      setPins((current) => ({ ...current, [pathId]: next }));
    },
    [pathId, setPins]
  );
  return { pinnedColumns: (pins ?? emptyPins)[pathId], onPinnedColumnsChange };
}

export function useColumnPinning({
  pinned,
  onChange,
  path,
}: {
  pinned: readonly Key[] | undefined;
  onChange: (next: Key[]) => void;
  path: readonly Key[];
}): ColumnPinning {
  // Preserve keys absent from the current page.
  const left = pinned ?? (path.length === 0 ? rootDefault : nestedDefault);
  const leftRef = useCurrentValueRef(left);
  const onChangeRef = useCurrentValueRef(onChange);

  const pin = useCallback(
    (key: Key) => {
      const keys = leftRef.current;
      if (!keys.includes(key)) {
        onChangeRef.current([...keys, key]);
      }
    },
    [leftRef, onChangeRef]
  );

  const unpin = useCallback(
    (key: Key) => {
      const keys = leftRef.current;
      if (keys.includes(key)) {
        onChangeRef.current(keys.filter((item) => item !== key));
      }
    },
    [leftRef, onChangeRef]
  );

  return useMemo(
    () => ({
      left,
      isPinned: (key: Key) => left.includes(key),
      pin,
      unpin,
    }),
    [left, pin, unpin]
  );
}
