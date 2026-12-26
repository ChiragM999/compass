import React from 'react';
import {
  css,
  cx,
  Icon,
  palette,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { mutedDarkStyles, mutedLightStyles } from './styles';

const rowStyles = css({
  position: 'relative',
  height: 30,
  borderRadius: 6,
  '&:hover > [data-history-actions], &:focus-within > [data-history-actions]': {
    opacity: 1,
  },
});

// The actions cover the end of the row, so both need the same solid colour
const lightHoverStyles = css({
  '&:hover, &:focus-within, &:hover > [data-history-actions], &:focus-within > [data-history-actions]':
    { backgroundColor: palette.gray.light2 },
});
const darkHoverStyles = css({
  '&:hover, &:focus-within, &:hover > [data-history-actions], &:focus-within > [data-history-actions]':
    { backgroundColor: palette.gray.dark2 },
});

const mainStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  height: '100%',
  padding: '0 8px',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
  '&[aria-disabled="true"]': { cursor: 'default' },
  '&:focus-visible': {
    outline: `2px solid ${palette.blue.light1}`,
    outlineOffset: -2,
  },
});

const textStyles = css({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
});

const smallStyles = css({ fontSize: 12, flexShrink: 0 });
const scopeStyles = css({ fontSize: 12, marginInlineStart: 10 });
const starStyles = css({ flexShrink: 0 });
const lightStarStyles = css({ color: palette.yellow.dark2 });
const darkStarStyles = css({ color: palette.yellow.base });

const actionsStyles = css({
  position: 'absolute',
  insetBlock: 0,
  right: 0,
  display: 'flex',
  alignItems: 'center',
  paddingInline: 4,
  borderRadius: 6,
  opacity: 0,
});

function formatTime(date: Date): string {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes >= 0 && minutes < 60) return `${Math.max(1, minutes)} min`;
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

export const QueryItemCard: React.FunctionComponent<{
  onUse?: () => void;
  actions?: React.ReactNode;
  favorite?: boolean;
  date: Date;
  title: string;
  scope?: string;
  ['data-testid']?: string;
  children?: React.ReactNode;
}> = ({
  children,
  onUse,
  actions,
  favorite,
  date,
  title,
  scope,
  'data-testid': dataTestId,
}) => {
  const darkMode = useDarkMode();
  const mutedStyles = darkMode ? mutedDarkStyles : mutedLightStyles;
  return (
    <div
      title={`${title}\n${date.toLocaleString()}`}
      data-testid={dataTestId}
      className={cx(rowStyles, darkMode ? darkHoverStyles : lightHoverStyles)}
    >
      <button
        type="button"
        className={mainStyles}
        data-history-result
        aria-disabled={!onUse}
        onClick={onUse}
      >
        <span className={textStyles}>
          {children}
          {scope && (
            <span className={cx(scopeStyles, mutedStyles)}>{scope}</span>
          )}
        </span>
        {favorite && (
          <Icon
            glyph="Favorite"
            size="small"
            title="Favorite"
            className={cx(
              starStyles,
              darkMode ? darkStarStyles : lightStarStyles
            )}
          />
        )}
        <time
          dateTime={date.toISOString()}
          className={cx(smallStyles, mutedStyles)}
        >
          {formatTime(date)}
        </time>
      </button>
      <div
        className={actionsStyles}
        data-history-actions
        data-testid="query-history-query-hoveritems"
      >
        {actions}
      </div>
    </div>
  );
};
