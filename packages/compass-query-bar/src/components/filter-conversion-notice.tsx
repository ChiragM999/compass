import React from 'react';
import { Link } from '@mongodb-js/compass-components';
import type { AppliedFilter } from '../stores/query-bar-reducer';

const conversionLabels = {
  searching: 'Also searching for ObjectId in',
  excluding: 'Also excluding the ObjectId in',
  comparing: 'Compared as ObjectId',
};

function isConversionKind(kind: string): kind is keyof typeof conversionLabels {
  return Object.hasOwn(conversionLabels, kind);
}

export function FilterConversionNotice({
  conversions,
  onUndo,
}: {
  conversions: AppliedFilter;
  onUndo?: () => void;
}) {
  return (
    <>
      {conversions.dates.length > 0 && (
        <span title={conversions.dates.join(', ')}>
          Date in _id converted to ObjectId
        </span>
      )}
      {Object.entries(conversions.conversionPaths)
        .flatMap(([kind, paths]) => {
          if (!paths.length || !isConversionKind(kind)) return [];
          return [`${conversionLabels[kind]}: ${paths.join(', ')}`];
        })
        .map((message, index) => (
          <React.Fragment key={message}>
            {(conversions.dates.length > 0 || index > 0) && ' · '}
            {message}
          </React.Fragment>
        ))}
      {conversions.canUndo && onUndo && (
        <>
          {' '}
          <Link as="button" type="button" onClick={onUndo}>
            Undo
          </Link>
        </>
      )}
    </>
  );
}
