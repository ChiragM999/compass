import React from 'react';
import {
  Icon,
  css,
  cx,
  palette,
  useDarkMode,
  SegmentedControl,
  SegmentedControlOption,
  useId,
} from '@mongodb-js/compass-components';
import type { DocumentView } from '../stores/crud-store';
import { documentViewIcons } from './crud-toolbar-styles';

const viewLabelStyles = css({
  textTransform: 'none',
  [documentViewIcons]: { display: 'none' },
});
const viewIconStyles = css({
  display: 'none',
  [documentViewIcons]: { display: 'block' },
});
const viewStyles = css({
  '&&': {
    minWidth: 28,
    padding: '0 7px',
    borderRadius: 5,
  },
});
const darkViewStyles = css({
  '&&[aria-selected="true"]': {
    backgroundColor: palette.gray.light2,
    color: palette.black,
    '& svg': { color: palette.black },
  },
});
const lightViewStyles = css({
  '&&[aria-selected="true"]': {
    backgroundColor: palette.white,
    color: palette.black,
  },
});
type ViewSwitcherProps = {
  activeView: DocumentView;
  onChange: (value: DocumentView) => void;
};

function preloadTableView() {
  // @ts-expect-error the bundler resolves this path, see compass/src/main/index.ts
  void import('./table-view/document-table-view').catch(() => undefined);
}

const ViewSwitcher = ({ activeView, onChange }: ViewSwitcherProps) => {
  const controlId = useId();
  const darkMode = useDarkMode();
  const optionStyles = cx(
    viewStyles,
    darkMode ? darkViewStyles : lightViewStyles
  );
  return (
    <SegmentedControl
      id={controlId}
      aria-label="View"
      size="xsmall"
      value={activeView}
      onChange={(value) => {
        if (value === 'List' || value === 'JSON' || value === 'Table')
          onChange(value);
      }}
    >
      <SegmentedControlOption
        data-testid="toolbar-view-list"
        aria-label="Document list"
        value="List"
        title="List"
        className={optionStyles}
      >
        <span className={viewLabelStyles}>List</span>
        <Icon className={viewIconStyles} glyph="Menu" />
      </SegmentedControlOption>
      <SegmentedControlOption
        data-testid="toolbar-view-json"
        aria-label="E-JSON View"
        value="JSON"
        title="JSON"
        className={optionStyles}
      >
        <span className={viewLabelStyles}>JSON</span>
        <Icon className={viewIconStyles} glyph="CurlyBraces" />
      </SegmentedControlOption>
      <SegmentedControlOption
        onPointerEnter={preloadTableView}
        data-testid="toolbar-view-table"
        aria-label="Table View"
        value="Table"
        title="Table"
        className={optionStyles}
      >
        <span className={viewLabelStyles}>Table</span>
        <Icon className={viewIconStyles} glyph="Table" />
      </SegmentedControlOption>
    </SegmentedControl>
  );
};

export { ViewSwitcher };
