import React, { useLayoutEffect, useRef } from 'react';
import {
  codePalette,
  css,
  cx,
  fontFamilies,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { createFoldMarker, editorPalette } from './editor';

type JSONPreviewField = {
  key: string;
  value: string;
  isFolded: boolean;
};

const LINE_HEIGHT = 16;

// Longer values are cut off, the rest is far outside of the visible area
const MAX_VALUE_LENGTH = 1000;

// Has to match the layout of a read-only editor with a fold gutter
export const previewStyles = css({
  position: 'relative',
  margin: 0,
  minHeight: LINE_HEIGHT * 3,
  overflowX: 'auto',
  overflowY: 'hidden',
  paddingTop: spacing[100],
  paddingBottom: spacing[100],
  paddingLeft: 58,
  paddingRight: 2,
  fontFamily: fontFamilies.code,
  fontSize: 13,
  lineHeight: `${LINE_HEIGHT}px`,
  whiteSpace: 'pre',
  '&:focus': { outline: 'none' },
  // A resting cursor: the browser's own one wakes the computer twice a second
  caretAnimation: 'manual',
  '& [data-from]': { cursor: 'pointer' },
  '& .foldMarker': {
    userSelect: 'none',
    position: 'absolute',
    left: 36,
    width: spacing[400],
    height: spacing[400],
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  '& .foldMarker > svg': {
    width: 12,
    height: 12,
    display: 'block',
  },
  '& .string': {
    fontWeight: 600,
  },
  '& .placeholder': {
    display: 'inline-block',
    margin: '0 1px',
    padding: '0 2px',
    borderRadius: '.2em',
  },
});

function getThemeStyles(theme: 'light' | 'dark') {
  const { color, foldPlaceholderColor, foldPlaceholderBackgroundColor } =
    editorPalette[theme];
  return css({
    color,
    caretColor: editorPalette[theme].cursorColor,
    backgroundColor: theme === 'dark' ? palette.black : palette.white,
    // CodeMirror's colors for a focused editor
    '&::selection, & ::selection': {
      backgroundColor: theme === 'dark' ? '#233' : '#d7d4f0',
    },
    '& .foldMarker > svg': {
      color: editorPalette[theme].gutterFoldButtonColor,
    },
    '& .null': { color: codePalette[theme][10] },
    '& .number': { color: codePalette[theme][9] },
    '& .string': { color: codePalette[theme][7] },
    '& .key': { color: codePalette[theme][5] },
    '& .bracket': { color: codePalette[theme][3] },
    '& .placeholder': {
      color: foldPlaceholderColor,
      backgroundColor: foldPlaceholderBackgroundColor,
      boxShadow: `inset 0 0 0 1px ${foldPlaceholderColor}`,
    },
  });
}

export const themeStyles = {
  light: getThemeStyles('light'),
  dark: getThemeStyles('dark'),
};

export function token(className: string, text: string): HTMLElement {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

export function foldMarker(isOpen: boolean, line: number): HTMLElement {
  const marker = createFoldMarker(isOpen);
  marker.style.top = `${spacing[100] + line * LINE_HEIGHT}px`;
  return marker;
}

export function getValueClassName(value: string): string {
  switch (value[0]) {
    case '"':
      return 'string';
    case 'n':
      return 'null';
    case '{':
    case '[':
      return 'bracket';
    default:
      return 'number';
  }
}

function renderFields(fields: JSONPreviewField[]): (Node | string)[] {
  if (fields.length === 0) {
    return [token('bracket', '{}')];
  }
  const content: (Node | string)[] = [
    foldMarker(true, 0),
    token('bracket', '{'),
  ];
  fields.forEach(({ key, value, isFolded }, index) => {
    content.push(
      '\n  ',
      token('key', JSON.stringify(key)),
      ': ',
      token(getValueClassName(value), value.slice(0, MAX_VALUE_LENGTH))
    );
    if (isFolded) {
      content.push(
        foldMarker(false, index + 1),
        token('placeholder', '…'),
        token('bracket', value === '[' ? ']' : '}')
      );
    }
    if (index < fields.length - 1) {
      content.push(',');
    }
  });
  content.push('\n', token('bracket', '}'));
  return content;
}

/**
 * Looks like a read-only editor with folded JSON, for a small part of the cost.
 * Elements are created directly because React takes longer than the browser
 * needs to lay them out, and this component is for use during scrolling.
 */
export const JSONPreview: React.FunctionComponent<{
  fields: JSONPreviewField[];
}> = ({ fields }) => {
  const darkMode = useDarkMode();
  const ref = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    ref.current?.replaceChildren(...renderFields(fields));
  }, [fields]);

  return (
    <pre
      ref={ref}
      className={cx(previewStyles, themeStyles[darkMode ? 'dark' : 'light'])}
      data-testid="json-preview"
    ></pre>
  );
};
