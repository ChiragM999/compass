import React, { useCallback, useLayoutEffect, useRef } from 'react';
import { cx, useDarkMode } from '@mongodb-js/compass-components';
import { ActionsContainer } from './actions-container';
import type { ContainerAction } from './actions-container';
import { multilineEditorContainerStyles } from './editor';
import {
  foldMarker,
  getValueClassName,
  previewStyles,
  themeStyles,
  token,
} from './json-preview';

/** The text between an opening bracket and its closing one */
export type JSONFold = { from: number; to: number };

/**
 * All lines are created at once, so longer texts are better left to an editor,
 * which only creates the ones near the screen
 */
export const MAX_JSON_VIEW_LENGTH = 100_000;

function getStringEnd(line: string, start: number): number {
  let end = start;
  let isEscaped: boolean;
  do {
    end = line.indexOf('"', end + 1);
    let backslashes = 0;
    while (line[end - 1 - backslashes] === '\\') backslashes++;
    isEscaped = backslashes % 2 === 1;
  } while (isEscaped);
  return end + 1;
}

function getIndent(text: string, lineStart: number): number {
  let end = lineStart;
  while (text[end] === ' ') end++;
  return end - lineStart;
}

// JSON.stringify escapes line breaks in strings, so a line always has at most one
// key and one value, and the closing bracket is the next one with the same indent
function getFold(text: string, from: number): JSONFold {
  const indent = getIndent(text, text.lastIndexOf('\n', from - 1) + 1);
  const bracket = text[from - 1] === '{' ? '}' : ']';
  return {
    from,
    to: text.indexOf(`\n${' '.repeat(indent)}${bracket}`, from) + 1 + indent,
  };
}

function getText(range: Range, text: string): string {
  const content = range.cloneContents();
  for (const element of content.querySelectorAll<HTMLElement>('[data-to]')) {
    const { from, to } = element.dataset;
    element.replaceWith(text.slice(Number(from), Number(to)));
  }
  return content.textContent ?? '';
}

// A run of word characters, of spaces or of other characters, as an editor groups
// them. The browser would select 925.11 as one word and \": as two
const GROUPS =
  /[\p{Alphabetic}\p{Number}\p{Mark}_]+|\s+|[^\p{Alphabetic}\p{Number}\p{Mark}_\s]+/gu;

function selectGroup(element: HTMLElement, x: number, y: number) {
  const position = document.caretPositionFromPoint(x, y);
  const selection = window.getSelection();
  if (!position || !selection) return;
  const nodes: { node: Text; start: number }[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let text = '';
  let offset = -1;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!(node instanceof Text)) continue;
    if (node === position.offsetNode) offset = text.length + position.offset;
    nodes.push({ node, start: text.length });
    // A group never goes over folded text
    text += node.parentElement?.dataset.to ? '\n' : node.data;
  }
  if (offset === -1) return;

  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = text.indexOf('\n', offset);
  const line = text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
  const caretX = position.getClientRect()?.x ?? x;
  const character = Math.max(
    0,
    Math.min(line.length - 1, offset - lineStart - (x < caretX ? 1 : 0))
  );
  for (const { 0: group, index } of line.matchAll(GROUPS)) {
    if (character >= index + group.length) continue;
    const from = lineStart + index;
    const to = from + group.length;
    const first = nodes.findLast(({ start }) => start <= from);
    // Not the start of the next node: that can be folded text
    const last = nodes.findLast(({ start }) => start < to);
    if (first && last) {
      selection.setBaseAndExtent(
        first.node,
        from - first.start,
        last.node,
        to - last.start
      );
    }
    return;
  }
}

function renderJSON(text: string, folds: readonly JSONFold[]) {
  const content = document.createDocumentFragment();
  const foldEnds = new Map(folds.map(({ from, to }) => [from, to]));
  // Colored parts are elements, everything in between is one text node
  let plain = '';
  const append = (element: HTMLElement) => {
    content.append(plain, element);
    plain = '';
  };

  let start = 0;
  for (let lineNumber = 0; start < text.length; lineNumber++) {
    let end = text.indexOf('\n', start);
    if (end === -1) end = text.length;
    const line = text.slice(start, end);
    let position = getIndent(line, 0);
    plain += line.slice(0, position);

    if (line[position] === '"') {
      const keyEnd = getStringEnd(line, position);
      if (line[keyEnd] === ':') {
        append(token('key', line.slice(position, keyEnd)));
        plain += ': ';
        position = keyEnd + 2;
      }
    }
    const valueEnd = line.endsWith(',') ? line.length - 1 : line.length;
    const value = line.slice(position, valueEnd);
    if (/^[{}[\]]/.test(value)) {
      plain += value;
    } else {
      append(token(getValueClassName(value), value));
    }
    plain += line.slice(valueEnd);

    if (value === '{' || value === '[') {
      const foldEnd = foldEnds.get(end);
      const marker = foldMarker(foldEnd === undefined, lineNumber);
      marker.dataset.from = String(end);
      marker.contentEditable = 'false';
      append(marker);
      if (foldEnd !== undefined) {
        const placeholder = token('placeholder', '…');
        placeholder.title = 'unfold';
        placeholder.contentEditable = 'false';
        placeholder.dataset.from = String(end);
        placeholder.dataset.to = String(foldEnd);
        append(placeholder);
        end = text.indexOf('\n', foldEnd);
        if (end === -1) end = text.length;
        plain += text.slice(foldEnd, end);
      }
    }
    if (end < text.length) plain += '\n';
    start = end + 1;
  }
  content.append(plain);
  return content;
}

type JSONTextProps = {
  /** Has to be written by JSON.stringify with two-space indentation */
  text: string;
  folds: readonly JSONFold[];
  onFoldsChange?: (folds: readonly JSONFold[]) => void;
};

/**
 * Looks like a read-only editor, but has all its lines from the start: an editor
 * adds and colors them while they are scrolled into view, which is visible.
 */
export const JSONText: React.FunctionComponent<JSONTextProps> = ({
  text,
  folds,
  onFoldsChange,
}) => {
  const darkMode = useDarkMode();
  const ref = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const render = () => {
      element.replaceChildren(renderJSON(text, folds));
    };
    render();
    // The element is editable only to get the cursor, the keys and the selection
    // of an editor. Text of an input method can not be prevented, only undone
    const prevent = (event: Event) => {
      event.preventDefault();
    };
    element.addEventListener('beforeinput', prevent);
    element.addEventListener('input', render);
    return () => {
      element.removeEventListener('beforeinput', prevent);
      element.removeEventListener('input', render);
    };
  }, [text, folds]);

  const onClick = useCallback(
    ({ target }: React.MouseEvent) => {
      const from =
        target instanceof Element &&
        target.closest<HTMLElement>('[data-from]')?.dataset.from;
      if (!from) return;
      const others = folds.filter((fold) => fold.from !== Number(from));
      onFoldsChange?.(
        others.length < folds.length
          ? others
          : [...others, getFold(text, Number(from))]
      );
    },
    [text, folds, onFoldsChange]
  );

  // Not while dragging, which adds whole words to the selection
  const pressed = useRef({ x: 0, y: 0 });
  const onMouseDown = useCallback(({ clientX, clientY }: React.MouseEvent) => {
    pressed.current = { x: clientX, y: clientY };
  }, []);
  const onDoubleClick = useCallback(
    ({ currentTarget, clientX, clientY }: React.MouseEvent<HTMLElement>) => {
      const { x, y } = pressed.current;
      if (Math.hypot(clientX - x, clientY - y) < 4) {
        selectGroup(currentTarget, clientX, clientY);
      }
    },
    []
  );

  // As in an editor: folded text is copied too, and without a selection the line
  // of the cursor is copied
  const onCopy = useCallback(
    (event: React.ClipboardEvent<HTMLElement>) => {
      const selection = window.getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      let copied = getText(range, text);
      if (range.collapsed) {
        range.setStart(event.currentTarget, 0);
        const cursor = getText(range, text).length;
        range.collapse();
        const end = text.indexOf('\n', cursor);
        copied = text.slice(
          text.lastIndexOf('\n', cursor - 1) + 1,
          end === -1 ? text.length : end
        );
      }
      event.clipboardData.setData('text/plain', copied);
      event.preventDefault();
    },
    [text]
  );

  return (
    <pre
      ref={ref}
      className={cx(previewStyles, themeStyles[darkMode ? 'dark' : 'light'])}
      data-testid="json-text"
      role="textbox"
      aria-multiline
      aria-readonly
      aria-label="Document"
      tabIndex={0}
      contentEditable
      spellCheck={false}
      onMouseDown={onMouseDown}
      onDoubleClick={onDoubleClick}
      onClick={onClick}
      onCopy={onCopy}
      onCut={onCopy}
    ></pre>
  );
};

type JSONViewProps = JSONTextProps & {
  actions: ContainerAction[];
  actionsClassName?: string;
  className?: string;
  onExpand: () => void;
  expanded: boolean;
};

/** JSONText with the buttons of a multiline editor */
export const JSONView: React.FunctionComponent<JSONViewProps> = ({
  actions,
  actionsClassName,
  className,
  onExpand,
  expanded,
  ...props
}) => {
  const darkMode = useDarkMode();
  return (
    <div className={cx(multilineEditorContainerStyles(darkMode), className)}>
      <JSONText {...props} />
      <ActionsContainer
        customActions={actions}
        className={actionsClassName}
        onExpand={onExpand}
        expanded={expanded}
      />
    </div>
  );
};
