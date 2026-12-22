import React from 'react';
import { render, screen } from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import { HiddenContentContext } from '../../hooks/use-hidden-content';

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

  it('restores the caret once when hidden and suspends it again on return', async () => {
    function TestModal({ hidden, open }: { hidden: boolean; open: boolean }) {
      return (
        <>
          <p>Outside text</p>
          <button type="button">Open dialog</button>
          <HiddenContentContext.Provider value={hidden}>
            <Modal data-testid="modal" open={open}>
              Dialog contents
            </Modal>
          </HiddenContentContext.Provider>
        </>
      );
    }

    const { rerender } = render(<TestModal hidden={false} open={false} />);
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    const text = screen.getByText('Outside text').firstChild;
    const selection = window.getSelection();
    const dialog = screen.getByTestId('modal');
    if (!text || !selection || !(dialog instanceof HTMLDialogElement)) {
      throw new Error('Expected a selection, text node and dialog');
    }
    selection.collapse(text, 2);

    const beforeToggle = (newState: 'open' | 'closed') =>
      dialog.dispatchEvent(
        Object.assign(new Event('beforetoggle'), { newState })
      );
    const showModal = dialog.showModal.bind(dialog);
    const close = dialog.close.bind(dialog);
    const sandbox = sinon.createSandbox();
    const restore = sandbox.spy(selection, 'addRange');
    sandbox.stub(dialog, 'showModal').callsFake(() => {
      beforeToggle('open');
      showModal();
    });
    sandbox.stub(dialog, 'close').callsFake(() => {
      beforeToggle('closed');
      close();
    });

    try {
      rerender(<TestModal hidden={false} open />);
      expect(dialog).to.be.open;
      expect(selection.rangeCount).to.equal(0);

      rerender(<TestModal hidden open />);
      expect(dialog).to.be.closed;
      await Promise.resolve();
      dialog.dispatchEvent(new Event('close'));
      expect(restore).to.have.been.calledOnce;
      expect(selection.anchorNode).to.equal(text);
      expect(selection.anchorOffset).to.equal(2);

      opener.focus();
      rerender(<TestModal hidden={false} open />);
      expect(dialog).to.be.open;
      expect(selection.rangeCount).to.equal(0);
      // The browser can run the beforetoggle microtask before updating open.
      beforeToggle('closed');
      await Promise.resolve();
      expect(selection.rangeCount).to.equal(0);
      close();
      dialog.dispatchEvent(new Event('close'));
      expect(restore).to.have.been.calledTwice;
    } finally {
      sandbox.restore();
    }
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
