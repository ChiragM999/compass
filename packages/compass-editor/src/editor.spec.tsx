import React from 'react';
import { render, userEvent } from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import { EditorState } from '@codemirror/state';
import {
  CodemirrorInlineEditor,
  CodemirrorMultilineEditor,
  generatedJSONFolds,
} from './editor';
import type { EditorRef } from './types';

function renderCodemirrorInlineEditor(text: string) {
  const editorRef = React.createRef<EditorRef>();
  render(<CodemirrorInlineEditor text={text} ref={editorRef} />);
  return editorRef;
}

describe('generatedJSONFolds', function () {
  function foldedValues(value: unknown) {
    const text = JSON.stringify(value, null, 2);
    return generatedJSONFolds(text).map(({ from, to }) =>
      JSON.parse(text.slice(from - 1, to + 1))
    );
  }

  it('ignores braces, quotes, escapes and newlines inside strings and keys', function () {
    const tricky = '}"\\\n  ]\n  {\r\n[\u2028}';
    expect(
      foldedValues({ string: tricky, [tricky]: [tricky], end: '{' })
    ).to.deep.equal([[tricky]]);
  });
  it('leaves empty objects and arrays unfolded', function () {
    for (const value of [{}, [], { a: {}, b: [] }, [[], {}]]) {
      expect(foldedValues(value)).to.deep.equal([]);
    }
  });
  it('folds only nonempty direct children of a document or array', function () {
    const a = { child: [1, { nested: true }] };
    const b = [[1], { x: 2 }];
    expect(foldedValues({ a, b, c: 42 })).to.deep.equal([a, b]);
    expect(foldedValues([a, false, b])).to.deep.equal([a, b]);
  });
});

describe('Editor', function () {
  context('CodemirrorInlineEditor', function () {
    let editorRef: React.RefObject<EditorRef>;
    beforeEach(function () {
      editorRef = renderCodemirrorInlineEditor('{}');

      const lines = document.querySelectorAll('.cm-line');
      expect(lines.length).to.equal(1);
      expect(lines[0].textContent).to.equal('{}');
      editorRef.current?.focus();
    });

    it('renders multi lines on {enter}', function () {
      userEvent.keyboard('{arrowright}');
      userEvent.keyboard('{enter}');

      const lines = document.querySelectorAll('.cm-line');
      // On enter, the editor is split into three lines:
      // 1. The opening brace
      // 2. An empty line - to allow for new content
      // 3. The closing brace
      expect(lines.length).to.equal(3);
      expect(lines[0].textContent).to.equal('{');
      expect(lines[1].textContent?.trim()).to.equal('');
      expect(lines[2].textContent).to.equal('}');

      // 2 new line characters as it it allows for new content to be added
      // between the opening and closing braces. and it also correctly
      // indents the cursor position with (2) spaces.
      expect(editorRef.current?.editorContents).to.equal('{\n  \n}');
    });

    it('renders multi lines on {shift}+{enter}', function () {
      userEvent.keyboard('{arrowright}');
      userEvent.keyboard('{shift}{enter}');

      const lines = document.querySelectorAll('.cm-line');
      expect(lines.length).to.equal(3);
      expect(lines[0].textContent).to.equal('{');
      expect(lines[1].textContent?.trim()).to.equal('');
      expect(lines[2].textContent).to.equal('}');

      expect(editorRef.current?.editorContents).to.equal('{\n  \n}');
    });

    it('hides the scrollbar', function () {
      const scroller = document.querySelector('.cm-scroller');
      expect(scroller).to.exist;
      expect(getComputedStyle(scroller as Element).scrollbarWidth).to.equal(
        'none'
      );
    });
  });

  context('CodemirrorMultilineEditor', function () {
    it('does not take focus when omitting autoFocus', function () {
      const editorRef = React.createRef<EditorRef>();
      render(<CodemirrorMultilineEditor text={'{}'} ref={editorRef} />);
      expect(document.activeElement).to.not.equal(
        editorRef.current?.editor?.contentDOM
      );
    });

    it('takes focus when autoFocus passed', function () {
      const editorRef = React.createRef<EditorRef>();
      render(
        /* eslint-disable-next-line jsx-a11y/no-autofocus */
        <CodemirrorMultilineEditor text={'{}'} autoFocus ref={editorRef} />
      );
      expect(document.activeElement).to.equal(
        editorRef.current?.editor?.contentDOM
      );
    });

    it('configures autocomplete hover styles', function () {
      const editorRef = React.createRef<EditorRef>();
      render(<CodemirrorMultilineEditor text={'{}'} ref={editorRef} />);

      // Verify the editor has been initialized with extensions
      expect(editorRef.current?.editor).to.exist;

      // Check that autocomplete hover styles are present in the document
      // The baseTheme extension adds a <style> tag to the document
      const styleTags = document.querySelectorAll('style');
      const hasAutocompleteHoverStyle = Array.from(styleTags).some(
        (style) =>
          style.textContent?.includes('.cm-tooltip-autocomplete') &&
          style.textContent?.includes(':hover')
      );

      expect(hasAutocompleteHoverStyle).to.be.true;
    });

    it('reads the text only when the document changes', function () {
      const editorRef = React.createRef<EditorRef>();
      const onChangeText = sinon.spy();
      render(
        <CodemirrorMultilineEditor
          text={'{}'}
          onChangeText={onChangeText}
          ref={editorRef}
        />
      );
      const editor = editorRef.current?.editor;
      const sliceDoc = sinon.spy(EditorState.prototype, 'sliceDoc');
      try {
        editor?.dispatch({ selection: { anchor: 1 } });
        // Other extensions read small ranges, no arguments means the whole text
        expect(sliceDoc).to.not.have.been.calledWithExactly();
        expect(onChangeText).to.not.have.been.called;

        editor?.dispatch({ changes: { from: 1, insert: ' a: 1 ' } });
        expect(onChangeText).to.have.been.calledOnce;
        expect(onChangeText.firstCall.args[0]).to.equal('{ a: 1 }');
      } finally {
        sliceDoc.restore();
      }
    });
  });
});
