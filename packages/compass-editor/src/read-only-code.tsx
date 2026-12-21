import React, { useLayoutEffect, useRef } from 'react';
import { highlightCode } from '@lezer/highlight';
import {
  css,
  cx,
  fontFamilies,
  useDarkMode,
} from '@mongodb-js/compass-components';
import {
  CodemirrorInlineEditor,
  editorPalette,
  highlightStyles,
  languages,
} from './editor';

// The editor only draws the visible lines, which pays off for long texts
const MAX_STATIC_LENGTH = 20_000;

const codeStyles = css({
  overflowX: 'auto',
  overflowY: 'hidden',
  padding: '0 1px',
  fontFamily: fontFamilies.code,
  fontSize: 13,
  whiteSpace: 'pre',
});

const themeStyles = {
  light: css({ color: editorPalette.light.color }),
  dark: css({ color: editorPalette.dark.color }),
};

const { parser } = languages['javascript-expression']().language;

function renderCode(code: string, theme: 'light' | 'dark'): (Node | string)[] {
  const content: (Node | string)[] = [];
  highlightCode(
    code,
    parser.parse(code),
    highlightStyles[theme],
    (text, classes) => {
      if (!classes) {
        content.push(text);
        return;
      }
      const token = document.createElement('span');
      token.className = classes;
      token.textContent = text;
      content.push(token);
    },
    () => {
      content.push('\n');
    }
  );
  return content;
}

type ReadOnlyCodeProps = {
  text: string;
  lineHeight?: number;
  className?: string;
};

const StaticCode: React.FunctionComponent<ReadOnlyCodeProps> = ({
  text,
  lineHeight = 16,
  className,
}) => {
  const theme = useDarkMode() ? 'dark' : 'light';
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    ref.current?.replaceChildren(...renderCode(text, theme));
  }, [text, theme]);

  return (
    <div
      ref={ref}
      className={cx(codeStyles, themeStyles[theme], className)}
      style={{ lineHeight: `${lineHeight}px` }}
      data-testid="read-only-code"
    ></div>
  );
};

/**
 * JavaScript that is only shown, in the colors of an inline editor. An editor takes
 * about 25 ms to start, which adds up when a script prints many objects.
 */
export const ReadOnlyCode: React.FunctionComponent<ReadOnlyCodeProps> = (
  props
) => {
  const { text, lineHeight, className } = props;
  return text.length > MAX_STATIC_LENGTH ? (
    <CodemirrorInlineEditor
      readOnly
      initialText={text}
      maxLines={Infinity}
      lineHeight={lineHeight}
      className={className}
    />
  ) : (
    <StaticCode {...props} />
  );
};
