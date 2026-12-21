import React, { useEffect, useRef, useState } from 'react';
import type Document from '@mongodb-js/hadron-document';
import { css } from '@mongodb-js/compass-components';
import {
  JSONPreview,
  JSONText,
  MAX_JSON_VIEW_LENGTH,
} from '@mongodb-js/compass-editor';
import type { JSONEditorProps } from './json-editor';
import JSONEditor from './json-editor';
import { isScrolling, onVisibleAndScrollIdle } from '../utils/scroll-idle';

// The preview creates all lines, the editor only the ones on the screen
const MAX_PREVIEW_FIELDS = 300;

// An editor with wide lines is higher than its preview, so this can run out
const MAX_EDITOR_FRAMES = 30;

const containerStyles = css({
  position: 'relative',
});

const overlayStyles = css({
  position: 'absolute',
  inset: 0,
  zIndex: 1,
  overflow: 'hidden',
  pointerEvents: 'none',
});

function canShowPreview(doc: Document): boolean {
  return (
    !doc.editing &&
    !doc.markedForDeletion &&
    doc.modifiedEJSONString === null &&
    doc.elements.size <= MAX_PREVIEW_FIELDS
  );
}

const NO_FOLDS: never[] = [];

type Preview =
  { fields: ReturnType<Document['getEJSONOutline']> } | { text: string };

function getPreview(doc: Document): Preview | null {
  if (!canShowPreview(doc)) {
    return null;
  }
  if (!doc.expanded) {
    return { fields: doc.getEJSONOutline() };
  }
  const text = doc.toEJSON();
  return text.length <= MAX_JSON_VIEW_LENGTH ? { text } : null;
}

function waitForEditorHeight(
  editor: Element | null | undefined,
  minHeight: number | undefined,
  onReady: () => void
) {
  let framesLeft = MAX_EDITOR_FRAMES;
  let frame = requestAnimationFrame(function check() {
    const isReady =
      editor instanceof HTMLElement && editor.offsetHeight === minHeight;
    framesLeft -= 1;
    if (framesLeft > 0 && !(isReady && framesLeft < MAX_EDITOR_FRAMES - 1)) {
      frame = requestAnimationFrame(check);
      return;
    }
    onReady();
  });
  return () => {
    cancelAnimationFrame(frame);
  };
}

/**
 * Creating an editor takes longer than a frame. Documents that appear while the
 * list is scrolled start as a text preview that looks the same, and get their
 * editor when the scrolling stops. Only documents on the screen do, because an
 * editor outside of it guesses its height, which would move the whole list.
 */
const ScrolledJSONEditor: React.FunctionComponent<JSONEditorProps> = (
  props
) => {
  const { doc } = props;
  const ref = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState(() =>
    isScrolling() ? getPreview(doc) : null
  );
  const [showEditor, setShowEditor] = useState(preview === null);
  const [minHeight, setMinHeight] = useState<number>();

  useEffect(() => {
    if (!ref.current || showEditor) {
      return;
    }
    const element = ref.current;
    return onVisibleAndScrollIdle(element, () => {
      setShowEditor(true);
      if (doc.toEJSON().length <= MAX_JSON_VIEW_LENGTH) {
        // Shown without an editor, with the right height at once
        setPreview(null);
      } else {
        setMinHeight(element.offsetHeight);
      }
    });
  }, [showEditor, doc]);

  useEffect(() => {
    if (!showEditor || !preview) {
      return;
    }
    // The editor guesses its height until it has measured itself and folded the
    // nested values, which takes a few frames
    const editor = ref.current?.firstElementChild;
    return waitForEditorHeight(editor, minHeight, () => {
      setPreview(null);
      setMinHeight(undefined);
    });
  }, [showEditor, preview, minHeight]);

  return (
    <div ref={ref} className={containerStyles} style={{ minHeight }}>
      {showEditor && <JSONEditor {...props} />}
      {preview && (
        <div className={showEditor ? overlayStyles : undefined}>
          {'fields' in preview ? (
            <JSONPreview fields={preview.fields} />
          ) : (
            <JSONText text={preview.text} folds={NO_FOLDS} />
          )}
        </div>
      )}
    </div>
  );
};

export default ScrolledJSONEditor;
