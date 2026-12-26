import { isolateHistory, undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';

export function replaceQueryText(
  view: EditorView,
  from: number,
  to: number,
  insert: string,
  userEvent: string,
  caret: 'start' | 'end' = 'end'
) {
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: caret === 'start' ? from : from + insert.length },
    annotations: isolateHistory.of('full'),
    userEvent,
    scrollIntoView: true,
  });
}

export function undoQueryText(view: EditorView) {
  return undo(view);
}
