import React from 'react';
import { css } from '@mongodb-js/compass-components';
import {
  getProductionProtection,
  type ConnectionInfoRef,
} from '@mongodb-js/compass-connections/provider';

const productionTargetStyles = css({ overflowWrap: 'anywhere' });

export function productionIndexWarning(
  connection: ConnectionInfoRef['current'],
  namespace: string
) {
  if (getProductionProtection(connection.id) === 'off') return undefined;
  return (
    <span
      className={productionTargetStyles}
      data-testid="index-production-target"
    >
      Production connection <strong>{connection.title}</strong> · {namespace}
    </span>
  );
}

export const hideModalDescription = (indexName: string) => (
  <>
    The index `<b>{indexName}</b>` will no longer be visible to the query
    planner and cannot be used to support a query. If the impact is negative,
    you can unhide this index.
  </>
);

export const unhideModalDescription = (indexName: string) => (
  <>
    The index `<b>{indexName}</b>` will become visible to the query planner and
    can be used to support a query. If the impact is negative, you can hide this
    index.
  </>
);
