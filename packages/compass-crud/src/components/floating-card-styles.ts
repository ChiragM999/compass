import { css, palette } from '@mongodb-js/compass-components';

export const floatingCardStyles = css({
  position: 'absolute',
  boxSizing: 'border-box',
  border: '1px solid',
  borderRadius: 11,
  fontSize: 13,
  boxShadow: '0 14px 36px color-mix(in srgb, black 25%, transparent)',
});
export const floatingCardLight = css({
  '--floating-card-muted': palette.gray.dark1,
  color: palette.gray.dark2,
  background: palette.white,
  borderColor: palette.gray.light1,
});
export const floatingCardDark = css({
  '--floating-card-muted': palette.gray.light1,
  color: palette.gray.light2,
  background: palette.gray.dark4,
  borderColor: palette.gray.dark2,
});
export const floatingCardMuted = css({ color: 'var(--floating-card-muted)' });
