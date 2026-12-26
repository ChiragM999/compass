import { css } from '@leafygreen-ui/emotion';

export const thinScrollbarStyles = css({
  '&::-webkit-scrollbar': { width: 9, height: 9, background: 'transparent' },
  '&::-webkit-scrollbar-track, &::-webkit-scrollbar-corner': {
    background: 'transparent',
  },
  '&::-webkit-scrollbar-thumb': {
    background: '#8a9297a6',
    borderRadius: 999,
    minHeight: 28,
    minWidth: 28,
  },
  '&::-webkit-scrollbar-thumb:hover': { background: '#a9b1b5' },
  '&::-webkit-scrollbar-button': { display: 'none' },
  '@supports not selector(::-webkit-scrollbar)': {
    scrollbarWidth: 'thin',
    scrollbarColor: '#8a9297a6 transparent',
  },
});
