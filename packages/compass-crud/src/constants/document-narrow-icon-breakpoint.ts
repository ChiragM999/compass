/**
 * This is the width at which the icons switch to narrow mode in the Documents tab.
 */
export const DOCUMENT_NARROW_ICON_BREAKPOINT = '1024px';

/**
 * Width below which the toolbar buttons only show their icon. The compact
 * layout always does that.
 */
export const getIconBreakpoint = (isCompact: boolean) =>
  isCompact ? '99999px' : DOCUMENT_NARROW_ICON_BREAKPOINT;
