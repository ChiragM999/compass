import React from 'react';
import {
  css,
  cx,
  fontFamilies,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { formatQuery } from '../../../utils';
import { mutedDarkStyles, mutedLightStyles } from './styles';

const codeStyles = css({
  fontFamily: fontFamilies.code,
  fontSize: 12.5,
});
const nextPartStyles = css({ marginInlineStart: 10 });

type Query = Readonly<Record<string, unknown>>;
type Display = Readonly<Record<string, string>>;

const partOrder = [
  'filter',
  'sort',
  'project',
  'skip',
  'limit',
  'collation',
  'hint',
  'maxTimeMS',
  'update',
];

function queryParts(query: Query, display?: Display): [string, string][] {
  return partOrder
    .filter((key) => (query[key] ?? display?.[key] ?? null) !== null)
    .map((key) => [key, display?.[key] ?? formatQuery(query[key])]);
}

export function querySummary(query: Query, display?: Display): string {
  return (
    queryParts(query, display)
      .map(([key, text]) => (key === 'filter' ? text : `${key} ${text}`))
      .join('\n') || '{}'
  );
}

export const QueryItemContent: React.FunctionComponent<{
  query: Query;
  display?: Display;
}> = ({ query, display }) => {
  const darkMode = useDarkMode();
  const parts = queryParts(query, display);
  return (
    <span className={codeStyles} data-testid="query-history-query-attributes">
      {parts.length === 0 && '{}'}
      {parts.map(([key, text], index) => (
        <span
          key={key}
          data-testid="query-history-query-attribute"
          className={cx(index > 0 && nextPartStyles)}
        >
          <span
            data-testid="query-history-query-label"
            hidden={key === 'filter'}
            className={cx(darkMode ? mutedDarkStyles : mutedLightStyles)}
          >
            {key}
          </span>{' '}
          <span data-testid="query-history-query-code">
            {text.replace(/\s*\n\s*/g, ' ')}
          </span>
        </span>
      ))}
    </span>
  );
};
