import {
  css,
  getDrawerIds,
  injectGlobal,
} from '@mongodb-js/compass-components';

function scrollbarRules(selectors: string[]) {
  const match = (pseudo: string) =>
    selectors.map((selector) => selector + pseudo).join(', ');
  return {
    [match('::-webkit-scrollbar')]: {
      width: 9,
      height: 9,
      background: 'transparent',
    },
    [match('::-webkit-scrollbar-track')]: { background: 'transparent' },
    [match('::-webkit-scrollbar-corner')]: { background: 'transparent' },
    [match('::-webkit-scrollbar-thumb')]: {
      borderRadius: 999,
      minHeight: 28,
      minWidth: 28,
      background: '#8a9297a6',
    },
    [match('::-webkit-scrollbar-thumb:hover')]: { background: '#a9b1b5' },
    [match('::-webkit-scrollbar-button')]: { display: 'none' },
    '@supports not selector(::-webkit-scrollbar)': {
      [match('')]: {
        scrollbarColor: '#8a9297a6 transparent',
        scrollbarWidth: 'thin',
      },
    },
  };
}

export const diagramScrollbarStyles = css(
  scrollbarRules(['&', '& :where(div, aside, section)'])
);

injectGlobal(
  scrollbarRules([
    `[data-testid="${getDrawerIds().scrollContainer}"]:has([data-testid="diagram-analysis-log"])`,
  ])
);
