import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';

type ErrorRange = { from: number; to: number };

export function getQuerySyntaxError(view: EditorView) {
  const { state } = view;
  if (
    state.doc.length > 65536 ||
    !syntaxTreeAvailable(state, state.doc.length)
  ) {
    return;
  }
  const tree = syntaxTree(state);
  const cursor = tree.cursor();
  let reason:
    { field?: string; delimiter?: string; range: ErrorRange } | undefined;
  do {
    if (!cursor.type.isError) continue;
    const error = cursor.node;
    const colon = error.prevSibling;
    const key = colon?.prevSibling;
    if (reason || error.from !== error.to) return;
    const parent = error.parent;
    const brace = parent?.nextSibling;
    if (
      parent?.name === 'ObjectExpression' ||
      parent?.name === 'ArrayExpression'
    ) {
      const delimiter = parent.name === 'ObjectExpression' ? '}' : ']';
      if (parent.lastChild?.type.isError && !parent.getChild(delimiter)) {
        reason = { delimiter, range: { from: error.from, to: error.to } };
        continue;
      }
    }
    if (
      parent?.name !== 'Property' ||
      colon?.name !== ':' ||
      key?.name !== 'PropertyDefinition' ||
      brace?.name !== '}'
    )
      return;
    const field = state.sliceDoc(key.from, key.to);
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(field)) return;
    reason = { field, range: { from: brace.from, to: brace.to } };
  } while (cursor.next());
  if (!reason) return;
  const line = state.doc.lineAt(reason.range.from);
  return {
    ...reason,
    line: line.number,
    column: Array.from(state.sliceDoc(line.from, reason.range.from)).length + 1,
  };
}

class ErrorCaret extends WidgetType {
  toDOM() {
    const caret = document.createElement('span');
    caret.className = 'cm-query-error-caret';
    return caret;
  }
}

const setQueryError = StateEffect.define<ErrorRange | undefined>();
const queryErrorDecoration = StateField.define({
  create: () => Decoration.none,
  update(decorations, transaction) {
    if (transaction.docChanged) return Decoration.none;
    for (const effect of transaction.effects) {
      if (!effect.is(setQueryError)) continue;
      const range = effect.value;
      if (!range) return Decoration.none;
      return Decoration.set([
        range.from === range.to
          ? Decoration.widget({ widget: new ErrorCaret() }).range(range.from)
          : Decoration.mark({ class: 'cm-query-error-range' }).range(
              range.from,
              range.to
            ),
      ]);
    }
    return decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function highlightQueryError(view: EditorView, range?: ErrorRange) {
  const installed = view.state.field(queryErrorDecoration, false);
  if (!installed && !range) return;
  view.dispatch({
    effects: installed
      ? setQueryError.of(range)
      : [
          StateEffect.appendConfig.of(queryErrorDecoration),
          setQueryError.of(range),
        ],
  });
}
