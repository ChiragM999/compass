import { css, keyframes, palette } from '@mongodb-js/compass-components';

export const viewStyles = css({
  height: '100%',
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  containerType: 'inline-size',
  '--diagram-surface': palette.white,
  '--diagram-card': palette.gray.light3,
  '--diagram-border': palette.gray.light1,
  '--diagram-link': palette.green.dark2,
  '--diagram-highlight': palette.green.light3,
  '--diagram-previous': palette.yellow.dark2,
  '--diagram-focus': palette.blue.base,
  '--diagram-muted': palette.gray.dark1,
  '--diagram-dot': palette.gray.light2,
  '--diagram-line': palette.green.dark1,
  '--diagram-selected-text': palette.green.dark2,
  '--diagram-card-shadow': '#00684a20',
  '--diagram-group-tint':
    'color-mix(in srgb, var(--diagram-card) 94%, var(--diagram-line))',
  '--diagram-group-border':
    'color-mix(in srgb, var(--diagram-border) 76%, var(--diagram-line))',
  color: palette.gray.dark3,
  '& button:focus-visible, & [tabindex]:focus-visible': {
    outline: '2px solid var(--diagram-focus)',
    outlineOffset: 2,
  },
});

export const darkStyles = css({
  '--diagram-surface': palette.black,
  '--diagram-card': palette.gray.dark4,
  '--diagram-border': palette.gray.dark3,
  '--diagram-link': palette.green.light1,
  '--diagram-highlight': palette.green.dark3,
  '--diagram-previous': palette.yellow.base,
  '--diagram-focus': palette.blue.light1,
  '--diagram-muted': palette.gray.base,
  '--diagram-dot': palette.gray.dark4,
  '--diagram-line': palette.green.dark1,
  '--diagram-selected-text': palette.green.light1,
  '--diagram-card-shadow': '#00a35c22',
  color: palette.gray.light3,
});

export const buttonStyles = css({
  font: 'inherit',
  color: 'inherit',
  textAlign: 'start',
  background: 'transparent',
  border: 0,
  borderRadius: 5,
  cursor: 'pointer',
  '&:hover': { background: 'var(--diagram-highlight)' },
});

export const titleStyles = css({
  display: 'block',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
  minWidth: 0,
});

export const trailStyles = css({
  display: 'flex',
  alignItems: 'center',
  flexShrink: 0,
  height: 34,
  gap: 4,
  padding: '0 10px',
  fontSize: 13,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  borderBottom: '1px solid var(--diagram-border)',
  '& button[aria-current]': { fontWeight: 700 },
});

export const bodyStyles = css({
  flex: 1,
  position: 'relative',
  display: 'flex',
  minHeight: 0,
});

export const collectionsToggleStyles = css({
  display: 'none',
  '@container (max-width: 619px)': { display: 'inline-flex' },
});

export const sidebarStyles = css({
  display: 'flex',
  flexDirection: 'column',
  flex: '0 0 176px',
  gap: 6,
  borderRight: '1px solid var(--diagram-border)',
  padding: '10px 6px 0 10px',
  minWidth: 0,
  '@container (max-width: 619px)': {
    display: 'none',
    '&[data-open="true"]': {
      display: 'flex',
      position: 'absolute',
      zIndex: 3,
      inset: '0 auto 0 0',
      width: 'min(260px, 100%)',
      background: 'var(--diagram-surface)',
      boxShadow: '4px 0 12px #0003',
    },
  },
});

export const collectionListStyles = css({
  flex: '1 1 0',
  minHeight: 0,
  overflow: 'auto',
  padding: 2,
});

export const collectionRowStyles = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  width: '100%',
  height: 28,
  padding: '0 6px',
  fontSize: 13,
  '& > span:last-child': {
    color: 'var(--diagram-muted)',
    fontVariantNumeric: 'tabular-nums',
  },
  '&[aria-current]': {
    background: 'var(--diagram-highlight)',
    color: 'var(--diagram-selected-text)',
    fontWeight: 600,
  },
});

export const drawingStyles = css({
  flex: 1,
  minWidth: 0,
  minHeight: 0,
  overflowX: 'hidden',
  overflowY: 'auto',
  backgroundImage: 'radial-gradient(var(--diagram-dot) 1px, transparent 1px)',
  backgroundSize: '18px 18px',
});

export const canvasStyles = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 170px) minmax(184px, 230px) minmax(0, 170px)',
  gridTemplateRows: 'minmax(min-content, 1fr)',
  justifyContent: 'space-around',
  columnGap: 24,
  minHeight: '100%',
  padding: '8px 2px',
  position: 'relative',
  '&[data-layout="compact"]': {
    gridTemplateColumns: 'minmax(0, 120px) 184px minmax(0, 120px)',
  },
  '&[data-layout="stacked"]': {
    gridTemplateColumns: 'minmax(0, 230px)',
    gridTemplateRows: 'auto auto auto',
    alignContent: 'start',
    justifyContent: 'center',
    rowGap: 12,
  },
});

export const quietStyles = css({
  flexShrink: 0,
  padding: '3px 7px',
  color: 'var(--diagram-muted)',
  '&:disabled': {
    opacity: 0.45,
    cursor: 'default',
    background: 'transparent',
  },
});

export const searchStyles = css({
  '& input:not(:focus)': {
    borderColor: 'transparent',
    background: 'var(--diagram-card)',
  },
});

const fadeIn = keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const fadeStyles = css({
  '@media (prefers-reduced-motion: no-preference)': {
    animation: `${fadeIn} 240ms ease-out`,
  },
});

export const stackStyles = css(fadeStyles, {
  display: 'grid',
  gridTemplateRows: '22px minmax(min-content, 1fr) 25px',
  gridTemplateColumns: 'minmax(0, 1fr)',
  '[data-layout="stacked"] > &': {
    width: '100%',
    maxWidth: 170,
    justifySelf: 'center',
  },
  gap: 4,
  minWidth: 0,
  zIndex: 1,
});

export const columnHeadingStyles = css({
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '22px',
  color: 'var(--diagram-muted)',
  textAlign: 'center',
  margin: 0,
});

export const stackBoxesStyles = css({
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'safe center',
  gap: 8,
  minHeight: 0,
});

export const cardStyles = css({
  border: '1px solid var(--diagram-border)',
  background: 'var(--diagram-card)',
  borderRadius: 9,
  minWidth: 0,
  fontSize: 13,
});

export const previousCardStyles = css({
  borderColor: 'var(--diagram-previous)',
  '& [data-side-field]': { color: 'var(--diagram-previous)' },
});

export const sideBoxStyles = css({
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  width: '100%',
  height: 46,
  flexShrink: 0,
  padding: '0 10px',
  overflow: 'hidden',
  '&:hover, &:focus-visible': {
    borderColor: 'var(--diagram-line)',
    background: 'var(--diagram-card)',
  },
  '&[data-previous]:hover, &[data-previous]:focus-visible': {
    borderColor: 'var(--diagram-previous)',
  },
});

export const cardTitleStyles = css({
  fontSize: 13,
  fontWeight: 600,
});

export const sideFieldStyles = css({
  display: 'flex',
  gap: 4,
  '& > span + span': { flexShrink: 0 },
  fontFamily: 'monospace',
  fontSize: 11.5,
});

export const cardFieldStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  height: 22,
  padding: '0 12px',
  fontFamily: 'monospace',
  fontSize: 12,
  '& > span:first-child': { flex: 1 },
  '&[data-active]': {
    color: 'var(--diagram-link)',
    background: 'var(--diagram-highlight)',
  },
  '&[data-dimmed]': { opacity: 0.55 },
});

export const fieldTypeStyles = css({
  fontSize: 11,
  color: 'var(--diagram-muted)',
  maxWidth: '44%',
  textAlign: 'right',
});

export const linkFieldStyles = css({
  color: 'var(--diagram-link)',
});

export const centerStyles = css({
  alignSelf: 'center',
  zIndex: 2,
  display: 'flex',
  flexDirection: 'column',
  borderRadius: 12,
  borderColor: 'var(--diagram-line)',
  boxShadow: '0 0 0 4px var(--diagram-card-shadow)',
  minHeight: 0,
  '[data-layout="stacked"] > &': {
    gridRow: 1,
    width: '100%',
    maxWidth: 230,
  },
});

export const centerButtonStyles = css({
  width: '100%',
  flexShrink: 0,
  padding: '9px 12px 7px',
  fontSize: 15,
  borderBottom: '1px solid var(--diagram-border)',
  '&:hover': { background: 'var(--diagram-card)' },
});

export const centerStatsStyles = css({
  display: 'block',
  color: 'var(--diagram-muted)',
  fontSize: 12,
  fontWeight: 400,
});

export const centerFieldsStyles = css({
  minHeight: 0,
  overflow: 'hidden',
  '&[data-scrollable]': { overflowY: 'auto' },
  padding: '3px 0',
});

export const moreStyles = css({
  padding: '5px 12px 8px',
  color: 'var(--diagram-muted)',
  fontSize: 12,
  flexShrink: 0,
});

export const pageStyles = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  whiteSpace: 'nowrap',
  gap: 3,
  fontSize: 12,
  color: 'var(--diagram-muted)',
});

export const connectorStyles = css({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  pointerEvents: 'none',
  overflow: 'visible',
  fill: 'none',
  strokeWidth: 1.5,
  color: 'var(--diagram-line)',
  '& g': { opacity: 0.82 },
  '&[data-highlight] g:not([data-active])': { opacity: 0.2 },
  '& g[data-active]': { opacity: 1, color: 'var(--diagram-link)' },
  '& g[data-previous]': { color: 'var(--diagram-previous)' },
  '& path': { stroke: 'currentColor' },
  '& circle': { fill: 'currentColor' },
});

export const overviewStyles = css({
  flex: 1,
  padding: 12,
  overflow: 'auto',
});

export const overviewSearchResultsStyles = css({
  display: 'flex',
  flexDirection: 'column',
});

export const overviewSearchStyles = css({
  maxWidth: 320,
  marginBottom: 12,
});

export const overviewGridStyles = css({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(122px, 1fr))',
  gap: 10,
});

export const groupHeadingStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: '12px 0 8px',
  fontSize: 14,
});

export const groupListStyles = css({
  height: 'min(50vh, 340px)',
  display: 'flex',
  flexDirection: 'column',
});

export const groupStyles = css({
  padding: '8px 10px',
  '&[data-linked]': {
    background: 'var(--diagram-group-tint)',
    borderColor: 'var(--diagram-group-border)',
  },
  '&[data-dimmed]': { opacity: 0.55 },
  '&[data-highlighted], &[aria-current]': {
    borderColor: 'var(--diagram-focus)',
    boxShadow: '0 0 0 1px var(--diagram-focus)',
  },
});

export const groupCountStyles = css({
  display: 'block',
  fontSize: 12,
  color: 'var(--diagram-muted)',
});

export const groupCollectionStyles = css({
  height: 46,
  padding: '4px 10px',
});
