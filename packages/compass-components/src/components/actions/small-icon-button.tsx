import React, { forwardRef } from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import { spacing } from '@leafygreen-ui/tokens';
import LGIconButton, {
  type AccessibleIconButtonProps,
} from '@leafygreen-ui/icon-button';
import Edit from '@leafygreen-ui/icon/Edit';
import Copy from '@leafygreen-ui/icon/Copy';
import Clone from '@leafygreen-ui/icon/Clone';
import Trash from '@leafygreen-ui/icon/Trash';

import { IconButton } from '../leafygreen';

import type { ItemActionButtonSize } from './constants';
import { ActionGlyph } from './action-glyph';

const actionIcons = new Map([
  ['Edit', Edit],
  ['Copy', Copy],
  ['Clone', Clone],
  ['Trash', Trash],
]);

const iconContainerStyle = css({
  display: 'block',
  flex: 'none',
  fontSize: 0,
  lineHeight: 0,
});

// Using important here because leafygreen / emotion applies styles in the order
// that doesn't allow our styles override theirs
const buttonSizeStyle: Record<ItemActionButtonSize, string | undefined> = {
  default: undefined,
  small: css({
    flex: 'none',
    width: `${spacing[600]}px !important`,
    height: `${spacing[600]}px !important`,
  }),
  xsmall: css({
    flex: 'none',
    // aligns with other xsmall components
    width: `${20}px !important`,
    height: `${20}px !important`,
  }),
} as const;

export type SmallIconButtonProps = {
  glyph: React.ReactChild;
  label: string;
  size: ItemActionButtonSize;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
} & Omit<
  AccessibleIconButtonProps & React.ButtonHTMLAttributes<HTMLButtonElement>,
  'size' | 'onClick'
>;

export const SmallIconButton = forwardRef(function SmallIconButton(
  { glyph, size, label, children, className, ...rest }: SmallIconButtonProps,
  ref: React.Ref<HTMLButtonElement>
) {
  const Control = 'href' in rest ? IconButton : LGIconButton;
  const Glyph =
    size === 'xsmall' && typeof glyph === 'string'
      ? actionIcons.get(glyph)
      : undefined;
  return (
    <Control
      ref={ref}
      className={cx(buttonSizeStyle[size], className)}
      aria-label={label}
      {...rest}
    >
      <span role="presentation" className={iconContainerStyle}>
        {Glyph ? (
          <Glyph size={12} />
        ) : (
          <ActionGlyph glyph={glyph} size={size} />
        )}
      </span>
      {/* Only here to make leafygreen menus work */}
      {children}
    </Control>
  );
});
