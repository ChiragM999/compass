import React from 'react';
import type { Document } from 'mongodb';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import { css, showConfirmation } from '@mongodb-js/compass-components';
import { ChangeView } from './change-view';

const productionTargetStyles = css({ overflowWrap: 'anywhere' });

export function reviewDocumentConflict({
  before,
  after,
  retained,
  reviewedElements,
  changedAgain,
  replacement,
  blocked,
  productionTarget,
  signal,
}: {
  before: Document;
  after: Document;
  retained: string[];
  reviewedElements: Document;
  changedAgain: boolean;
  replacement: boolean;
  blocked?: string;
  productionTarget?: string;
  signal: AbortSignal;
}) {
  return showConfirmation({
    title: 'Review changes',
    buttonText: replacement ? 'Replace document' : 'Save my changes',
    hideConfirmButton: Boolean(blocked),
    signal,
    description: (
      <>
        {productionTarget && (
          <div className={productionTargetStyles}>{productionTarget}</div>
        )}
        {changedAgain && (
          <div>
            The database document changed again. Review the latest values.
          </div>
        )}
        <div>
          Database values are shown in red. Your values are shown in green.
        </div>
        <ChangeView
          name="document-conflict"
          before={before}
          after={after}
          compareBSONTypes
        />
        {Object.keys(reviewedElements).length > 0 && (
          <div>
            <div>Array elements in the database</div>
            <pre>{toJSString(reviewedElements)}</pre>
          </div>
        )}
        {retained.length > 0 && (
          <div>Database changes kept in {retained.join(', ')}.</div>
        )}
        {blocked && <div>{blocked}</div>}
      </>
    ),
  });
}
