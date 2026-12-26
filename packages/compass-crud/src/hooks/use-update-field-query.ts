import { useCallback } from 'react';
import type { DocumentList } from '@mongodb-js/compass-components';
import { useChangeQueryBarQuery } from '@mongodb-js/compass-query-bar';

export function useUpdateFieldQuery(): DocumentList.UpdateFieldQuery {
  const changeQuery = useChangeQueryBarQuery();
  return useCallback<DocumentList.UpdateFieldQuery>(
    (field, value, operator) => {
      if (operator) {
        changeQuery('addFieldCondition', { field, value, operator });
      } else {
        changeQuery('toggleDistinctValue', { field, value });
      }
    },
    [changeQuery]
  );
}

export function useAddFieldQueryValue() {
  const changeQuery = useChangeQueryBarQuery();
  return useCallback(
    (field: string, value: unknown) => {
      changeQuery('addDistinctValue', { field, value });
    },
    [changeQuery]
  );
}
