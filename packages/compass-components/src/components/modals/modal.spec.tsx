import React from 'react';
import { render, screen } from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';

import { Modal } from './modal';

describe('Modal Component', function () {
  it('opens and closes', () => {
    const { rerender } = render(
      <Modal data-testid="modal" open={false}>
        <p data-testid="modal-content">The content!</p>
      </Modal>
    );

    expect(screen.getByTestId('modal')).to.be.closed;

    rerender(
      <Modal data-testid="modal" open={true}>
        <p data-testid="modal-content">The content!</p>
      </Modal>
    );

    expect(screen.getByTestId('modal')).to.be.open;
  });

  it('restores a collapsed position outside the modal on close', async () => {
    const { rerender } = render(
      <>
        <p>Outside text</p>
        <button type="button">Open dialog</button>
        <Modal data-testid="modal" open={false}>
          Dialog contents
        </Modal>
      </>
    );
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    const text = screen.getByText('Outside text').firstChild;
    const selection = window.getSelection();
    if (!text || !selection) {
      throw new Error('Expected a document selection and a text node');
    }
    selection.collapse(text, 2);
    const dialog = screen.getByTestId('modal');
    dialog.dispatchEvent(
      Object.assign(new Event('beforetoggle'), { newState: 'open' })
    );
    expect(selection.rangeCount).to.equal(0);

    rerender(
      <>
        <p>Outside text</p>
        <button type="button">Open dialog</button>
        <Modal data-testid="modal" open>
          Dialog contents
        </Modal>
      </>
    );
    expect(dialog).to.be.open;
    expect(selection.rangeCount).to.equal(0);
    dialog.dispatchEvent(
      Object.assign(new Event('beforetoggle'), { newState: 'closed' })
    );
    rerender(
      <>
        <p>Outside text</p>
        <button type="button">Open dialog</button>
        <Modal data-testid="modal" open={false}>
          Dialog contents
        </Modal>
      </>
    );
    await Promise.resolve();

    expect(selection.anchorNode).to.equal(text);
    expect(selection.anchorOffset).to.equal(2);
  });

  it('preserves a text range and a caret in an editor', () => {
    render(
      <>
        <p>Outside text</p>
        <div contentEditable suppressContentEditableWarning>
          Editor text
        </div>
        <button type="button">Open dialog</button>
        <Modal data-testid="modal" open={false}>
          Dialog contents
        </Modal>
      </>
    );
    screen.getByRole('button', { name: 'Open dialog' }).focus();
    const text = screen.getByText('Outside text').firstChild;
    const editorText = screen.getByText('Editor text').firstChild;
    const selection = window.getSelection();
    if (!text || !editorText || !selection) {
      throw new Error('Expected a document selection and two text nodes');
    }
    const dialog = screen.getByTestId('modal');
    const beforeOpen = () =>
      dialog.dispatchEvent(
        Object.assign(new Event('beforetoggle'), { newState: 'open' })
      );

    selection.setBaseAndExtent(text, 0, text, 3);
    beforeOpen();
    expect(selection.toString()).to.equal('Out');

    selection.collapse(editorText, 2);
    beforeOpen();
    expect(selection.anchorNode).to.equal(editorText);
    expect(selection.anchorOffset).to.equal(2);
  });
});
