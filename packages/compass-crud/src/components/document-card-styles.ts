import { css } from '@mongodb-js/compass-components';

export const documentPaddingTop = 10;
export const documentPaddingBottom = 9;

export const documentCardStyles = css({
  '&&': {
    borderRadius: 9,
    borderColor: 'color-mix(in srgb, currentColor 12%, transparent)',
  },
});
