import React, { type ComponentProps } from 'react';
import { expect } from 'chai';
import {
  render,
  screen,
  fireEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { ReadOnlyWorkspaceContext } from '@mongodb-js/compass-preferences-model/provider';
import HadronDocument from '@mongodb-js/hadron-document';
import { Double, Int32 } from 'bson';
import sinon from 'sinon';
import {
  getCodemirrorEditorValue,
  setCodemirrorEditorValue,
} from '@mongodb-js/compass-editor';
import JSONEditor from './json-editor';

function renderJSONEditor(
  props: Partial<ComponentProps<typeof JSONEditor>> = {}
) {
  const doc = new HadronDocument({});
  doc.startJSONEditing();
  return render(
    <JSONEditor doc={doc} editable namespace="airbnb.listings" {...props} />
  );
}

describe('JSONEditor', function () {
  for (const change of ['rename and insert', 'reorder']) {
    it('preserves numeric types on array ' + change, async function () {
      const first = { tag: 'a', n: new Double(1) };
      const second = { tag: 'b', n: new Int32(1) };
      const doc = new HadronDocument({
        items: change === 'reorder' ? [first, second] : [first],
      });
      doc.startJSONEditing();
      const replaceDocument = sinon.spy();
      renderJSONEditor({ doc, replaceDocument });
      const editor = screen.getByTestId('json-editor');
      const text = getCodemirrorEditorValue(editor);
      expect(text).to.include('$numberDouble');
      const parsed: unknown = JSON.parse(text);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !('items' in parsed) ||
        !Array.isArray(parsed.items)
      )
        throw new Error('Missing array');
      const updated =
        change === 'reorder'
          ? JSON.stringify({ items: parsed.items.reverse() })
          : text
              .replace('"a"', '"renamed"')
              .replace(']', ', {"tag":"b","n":1}]');
      await setCodemirrorEditorValue(editor, updated);
      const button = screen.getByTestId('update-button');
      await waitFor(() =>
        expect(button).not.to.have.attribute('aria-disabled', 'true')
      );
      fireEvent.click(button);
      const items =
        change === 'reorder'
          ? [second, first]
          : [{ ...first, tag: 'renamed' }, second];
      expect(replaceDocument).to.have.been.calledOnce;
      expect(replaceDocument.firstCall.args[0]).to.equal(doc);
      expect(replaceDocument.firstCall.args[1]).to.deep.equal({
        replacement: { items },
        force: false,
      });
    });
  }

  it('keeps a literal Extended JSON lookalike readable and hides JSON editing', function () {
    const doc = new HadronDocument({
      saved: { $numberInt: '7', extra: 'retain' },
    });
    doc.expanded = true;
    render(<JSONEditor doc={doc} editable namespace="airbnb.listings" />);
    expect(screen.getByTestId('editable-json')).to.contain.text(
      '"extra": "retain"'
    );
    expect(screen.getByText(/only be edited in the List view/)).to.be.visible;
    expect(screen.queryByRole('button', { name: 'Edit' })).not.to.exist;
  });

  it('shows the stored text after edits from another view are cancelled', async function () {
    const doc = new HadronDocument({ name: 'stored' });
    doc.startEditing();
    doc.get('name')?.edit('changed');
    render(<JSONEditor doc={doc} editable namespace="airbnb.listings" />);
    expect(screen.getByTestId('editable-json')).to.contain.text('changed');
    doc.cancel();
    await waitFor(() => {
      const view = screen.getByTestId('editable-json');
      expect(view).to.contain.text('stored');
      expect(view).not.to.contain.text('changed');
    });
  });

  for (const readOnly of [false, true]) {
    it(
      readOnly
        ? 'locks a JSON draft but can cancel it when the collection turns read-only'
        : 'can still replace a JSON draft when the query is outdated',
      async function () {
        const doc = new HadronDocument({ name: 'stored' });
        doc.startJSONEditing();
        const replaceDocument = sinon.spy();
        const editorFor = (editable: boolean, blocked: boolean) => (
          <ReadOnlyWorkspaceContext.Provider value={blocked}>
            <JSONEditor
              doc={doc}
              editable={editable}
              namespace="test.documents"
              replaceDocument={replaceDocument}
            />
          </ReadOnlyWorkspaceContext.Provider>
        );
        const { rerender } = render(editorFor(true, false));
        const editor = screen.getByTestId('json-editor');
        const draft = '{ "name": "changed" }';
        await setCodemirrorEditorValue(editor, draft);

        rerender(editorFor(false, readOnly));
        expect(getCodemirrorEditorValue(editor)).to.equal(draft);
        expect(doc.modifiedEJSONString).to.equal(draft);

        fireEvent.click(screen.getByTestId('update-button'));
        expect(replaceDocument.callCount).to.equal(readOnly ? 0 : 1);

        fireEvent.click(screen.getByTestId('cancel-button'));
        await waitFor(() => expect(doc.isJSONEditing).to.equal(false));
      }
    );
  }

  context('shows error messages', function () {
    it('shows error message for invalid JSON', async function () {
      renderJSONEditor();
      await setCodemirrorEditorValue(
        screen.getByTestId('json-editor'),
        '{ "name": } '
      );
      const errorMessage = await screen.findByText(/unexpected token/i);
      expect(errorMessage).to.exist;
    });
    it('show error message for valid EJSON', async function () {
      renderJSONEditor();
      await setCodemirrorEditorValue(
        screen.getByTestId('json-editor'),
        '{ "invalid_long": { "$numberLong": "1234567234324812317654321" } } '
      );
      const errorMessage = await screen.findByText(
        /numberLong string is too long/i
      );
      expect(errorMessage).to.exist;
    });
  });
});
