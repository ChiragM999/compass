import type { ViewUpdate } from '@codemirror/view';
import { drawSelection, EditorView, ViewPlugin } from '@codemirror/view';

const BLINK_INTERVAL = 600;
// The cursor stops blinking and stays visible after this time without input,
// like in GTK applications
const BLINK_COUNT = 16;

/**
 * CodeMirror blinks the cursor with a CSS animation. Chromium then prepares
 * every frame of the screen (120 per second) although only two a second look
 * different, for as long as an editor has focus. A timer draws just those two.
 */
class CursorBlink {
  private timer: ReturnType<typeof setInterval> | undefined;
  private view: EditorView;

  constructor(view: EditorView) {
    this.view = view;
    this.restart();
  }

  update({ docChanged, selectionSet, focusChanged }: ViewUpdate) {
    if (docChanged || selectionSet || focusChanged) {
      this.restart();
    }
  }

  destroy() {
    clearInterval(this.timer);
  }

  // The cursor stays solid while typing or moving
  private restart() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.setHidden(false);
    if (this.view.hasFocus) {
      let count = 0;
      this.timer = setInterval(() => {
        count++;
        this.setHidden(count % 2 === 1);
        if (count === BLINK_COUNT) {
          clearInterval(this.timer);
        }
      }, BLINK_INTERVAL);
    }
  }

  private setHidden(hidden: boolean) {
    const layer =
      this.view.scrollDOM.querySelector<HTMLElement>('.cm-cursorLayer');
    if (layer) {
      layer.style.opacity = hidden ? '0' : '';
    }
  }
}

export const drawSelectionWithCursorBlink = [
  drawSelection(),
  EditorView.theme({
    // The browser still blinks its own cursor below the drawn one although it
    // is transparent
    '.cm-content': { caretAnimation: 'manual' },
    '&.cm-focused > .cm-scroller > .cm-cursorLayer': {
      animation: 'none !important',
    },
  }),
  ViewPlugin.fromClass(CursorBlink),
];
