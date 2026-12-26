import {
  css,
  palette,
  WorkspaceContainer,
} from '@mongodb-js/compass-components';

const toolbarWidth = WorkspaceContainer.toolbarContainerQueryName;

export const documentViewIcons = `@container ${toolbarWidth} (width < 890px)`;
export const documentActionIcons = `@container ${toolbarWidth} (width < 760px)`;

export const quietButtonStyles = css({
  '&&': {
    border: 0,
    boxShadow: 'none',
    backgroundColor: 'transparent',
    fontWeight: 400,
    textTransform: 'none',
    letterSpacing: 'normal',
    borderRadius: 6,
    minHeight: 26,
  },
  '&&[aria-disabled="false"]:hover, &&:enabled:not([aria-disabled]):hover': {
    backgroundColor: 'var(--crud-control-hover)',
  },
  '&&:focus-visible': { outline: `2px solid ${palette.blue.light1}` },
});

export const compactActionGlyphStyles = css({
  display: 'none',
  [documentActionIcons]: { display: 'block' },
});
