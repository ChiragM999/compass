import React, { memo, useCallback } from 'react';
import { css, cx, Icon, IconButton } from '@mongodb-js/compass-components';
import type { HeaderProps } from './table-contract';

const headerStyle = css({
  display: 'flex',
  alignItems: 'center',
  width: '100%',
  height: '100%',
  minWidth: 0,
  userSelect: 'none',
});

const labelStyle = css({
  flex: '1 1 auto',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

const pinStyle = css({
  flex: 'none',
  '&&': { width: 20, height: 20 },
  [`.${headerStyle}:not(:hover) &:not(:focus):not([data-pinned])`]: {
    opacity: 0,
  },
});

const resizeStyle = css({
  flex: '0 0 6px',
  height: '100%',
  cursor: 'col-resize',
  touchAction: 'none',
  '&:hover': { backgroundColor: 'currentColor', opacity: 0.25 },
});

function stopPropagation(event: React.SyntheticEvent) {
  event.stopPropagation();
}

function handlePinKeyDown(event: React.KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation();
  }
}

const pinIcon = <Icon glyph="Pin" size="xsmall" aria-hidden="true" />;

function HeaderCellRenderer({
  field,
  pinning,
  onResizeStart,
  pinTabIndex,
  pinLimit,
}: HeaderProps) {
  const { kind, key, type, parent } = field;
  const pinned = kind === 'field' && pinning.isPinned(key);
  const toggle = pinned ? pinning.unpin : pinning.pin;
  const action = pinned ? 'Unpin column' : 'Pin column';
  const onToggle = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      toggle(key);
    },
    [key, toggle]
  );

  if (kind === 'number' || kind === 'actions') {
    return null;
  }

  const name =
    kind === 'parentId'
      ? '_id'
      : kind === 'placeholder' && parent === 'Object'
        ? 'New Field'
        : key;
  return (
    <div
      className={cx(headerStyle, 'table-view-cell-header', {
        'table-view-cell-header-subtable-objectid': kind === 'parentId',
      })}
    >
      <span className={labelStyle}>
        <b>{name}</b> {type}
      </span>
      {kind === 'field' && (
        <IconButton
          type="button"
          tabIndex={pinTabIndex}
          aria-label={action}
          title={pinLimit && !pinned ? '50 fields at most' : action}
          disabled={pinLimit && !pinned}
          className={pinStyle}
          active={pinned}
          data-pinned={pinned || undefined}
          onMouseDown={stopPropagation}
          onKeyDown={handlePinKeyDown}
          onClick={onToggle}
        >
          {pinIcon}
        </IconButton>
      )}
      {onResizeStart && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          role="separator"
          aria-orientation="vertical"
          className={resizeStyle}
          onMouseDown={onResizeStart}
          onTouchStart={onResizeStart}
        />
      )}
    </div>
  );
}

export default memo(HeaderCellRenderer);
