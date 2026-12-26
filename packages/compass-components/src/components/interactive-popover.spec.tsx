import React from 'react';
import {
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';

import { InteractivePopover } from './interactive-popover';

const innerContentTestId = 'testing-inner-content';

function renderPopover(
  props?: Partial<React.ComponentProps<typeof InteractivePopover>>
) {
  return render(
    <InteractivePopover
      className=""
      open={false}
      hideCloseButton={props?.hideCloseButton}
      customFocusTrapFallback={`#${innerContentTestId}`}
      setOpen={() => {}}
      trigger={({
        onClick,
        ref,
        children,
      }: {
        onClick: React.MouseEventHandler<HTMLButtonElement>;
        ref: React.Ref<HTMLButtonElement>;
        children?: React.ReactNode;
      }) => (
        <>
          <button
            data-testid="trigger-button"
            type="button"
            ref={ref}
            onClick={onClick}
          >
            Trigger Button Text
          </button>
          {children}
        </>
      )}
      {...props}
    >
      <>
        <button
          type="button"
          onClick={() => {}}
          id={innerContentTestId}
          data-testid={innerContentTestId}
        >
          Action Button
        </button>
        <div>inner content</div>
      </>
    </InteractivePopover>
  );
}

describe('InteractivePopover Component', function () {
  let addedElement: HTMLDivElement | undefined;
  afterEach(function () {
    if (addedElement) {
      try {
        document.body.removeChild(addedElement);
      } finally {
        addedElement = undefined;
      }
    }
  });

  it('when open it should show the popover content', function () {
    renderPopover({
      open: true,
    });
    expect(screen.getByTestId(innerContentTestId)).to.be.visible;
  });

  it('when closed it should not show the popover content', function () {
    renderPopover({
      open: false,
    });
    expect(screen.queryByTestId(innerContentTestId)).to.not.exist;
  });

  it('should render the trigger', function () {
    renderPopover({
      open: false,
    });
    const button = screen.getByRole('button');
    expect(button).to.be.visible;
    expect(screen.getByText('Trigger Button Text')).to.be.visible;
  });

  it('when closed and the trigger is clicked it should call to open', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: false,
      setOpen: openSpy,
    });
    expect(openSpy.calledOnce).to.be.false;

    const button = screen.getByText('Trigger Button Text');
    button.click();
    expect(openSpy.calledOnce).to.be.true;
    expect(openSpy.firstCall.firstArg).to.equal(true);
  });

  it('when open and the trigger is clicked it should call to close', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });
    expect(openSpy.calledOnce).to.be.false;

    const button = screen.getByText('Trigger Button Text');
    button.click();
    expect(openSpy.calledOnce).to.be.true;
    expect(openSpy.firstCall.firstArg).to.equal(false);
  });

  it('when open and the close is clicked it should call to close', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });
    expect(openSpy.calledOnce).to.be.false;

    const button = screen.getByRole('button', { name: 'Close' });
    button.click();
    expect(openSpy.calledOnce).to.be.true;
    expect(openSpy.firstCall.firstArg).to.equal(false);
  });

  it('when open with a custom button, the general close button is not visible', function () {
    renderPopover({
      open: true,
      hideCloseButton: true,
    });

    expect(screen.queryByRole('button', { name: 'Close' })).to.not.exist;
  });

  it('should close when escape key is pressed', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });

    expect(openSpy.calledOnce).to.be.false;
    userEvent.keyboard('{Escape}');
    expect(openSpy.calledOnce).to.be.true;
    expect(openSpy.firstCall.firstArg).to.equal(false);
  });

  it('closes exactly once when its trigger does not forward the ref', function () {
    const setOpen = sinon.fake();
    const trigger: React.ComponentProps<
      typeof InteractivePopover
    >['trigger'] = ({ onClick, children }) => (
      <>
        <button type="button" onClick={onClick}>
          Ref-less trigger
        </button>
        {children}
      </>
    );
    const { rerender } = render(
      <InteractivePopover open={false} setOpen={setOpen} trigger={trigger}>
        <span>Popover content</span>
      </InteractivePopover>
    );
    const button = screen.getByRole('button', { name: 'Ref-less trigger' });
    userEvent.click(button);
    expect(setOpen).to.have.been.calledOnceWith(true);
    rerender(
      <InteractivePopover open setOpen={setOpen} trigger={trigger}>
        <span>Popover content</span>
      </InteractivePopover>
    );
    userEvent.click(button);
    expect(setOpen.callCount).to.equal(2);
    expect(setOpen.secondCall.args).to.deep.equal([false]);
  });

  it('should close when clicking outside the popover', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });

    addedElement = document.createElement('div');
    document.body.appendChild(addedElement);

    expect(openSpy.calledOnce).to.be.false;
    userEvent.click(addedElement);

    expect(openSpy.calledOnce).to.be.true;
    expect(openSpy.firstCall.firstArg).to.equal(false);
  });

  for (const preserveOutsideFocus of [false, true]) {
    it(`lets the first outside click act with preserveOutsideFocus=${preserveOutsideFocus}`, function () {
      const outside = document.createElement('button');
      addedElement = document.createElement('div');
      addedElement.appendChild(outside);
      document.body.appendChild(addedElement);

      const action = sinon.fake();
      const setOpen = sinon.fake();
      outside.addEventListener('mousedown', () => {
        expect(setOpen).not.to.have.been.called;
      });
      outside.addEventListener('click', action);
      renderPopover({ open: true, setOpen, preserveOutsideFocus });
      userEvent.click(outside);
      expect(setOpen).to.have.been.calledOnceWith(false);
      expect(action).to.have.been.calledOnce;
    });
  }

  it('stays open when a press inside the popover is released outside', function () {
    const setOpen = sinon.fake();
    renderPopover({ open: true, setOpen });
    const inside = screen.getByTestId(innerContentTestId);
    fireEvent.mouseDown(inside);
    fireEvent.mouseUp(document.body);
    // The browser sends the click to the common parent
    fireEvent.click(document.body, { detail: 1 });
    expect(setOpen).not.to.have.been.called;
    userEvent.click(document.body);
    expect(setOpen).to.have.been.calledOnceWith(false);
  });

  it('closes on Escape after a press outside that was not a click', function () {
    const setOpen = sinon.fake();
    renderPopover({ open: true, setOpen });
    fireEvent.mouseDown(document.body);
    fireEvent.mouseUp(document.body);
    expect(setOpen).not.to.have.been.called;
    const onEscape = sinon.fake();
    window.addEventListener('keydown', onEscape);
    try {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    } finally {
      window.removeEventListener('keydown', onEscape);
    }
    expect(setOpen).to.have.been.calledOnceWith(false);
    expect(onEscape).not.to.have.been.called;
  });

  it('leaves Escape to a dialog on top of it', function () {
    const setOpen = sinon.fake();
    addedElement = document.createElement('div');
    addedElement.setAttribute('role', 'dialog');
    document.body.appendChild(addedElement);
    renderPopover({ open: true, setOpen });
    fireEvent.mouseDown(document.body);
    fireEvent.keyDown(addedElement, { key: 'Escape' });
    expect(setOpen).not.to.have.been.called;
  });

  it('closes on a keyboard click outside after an unfinished press inside', function () {
    const setOpen = sinon.fake();
    renderPopover({ open: true, setOpen });
    fireEvent.mouseDown(screen.getByTestId(innerContentTestId));
    document.body.click();
    expect(setOpen).to.have.been.calledOnceWith(false);
  });

  it('should not close when clicking on contained elements', function () {
    const openSpy = sinon.fake();

    addedElement = document.createElement('div');
    addedElement.className = 'contained-element';
    document.body.appendChild(addedElement);

    renderPopover({
      open: true,
      setOpen: openSpy,
      containedElements: ['.contained-element'],
    });

    userEvent.click(addedElement);
    expect(openSpy.called).to.be.false;
  });

  it('should not close when clicking inside the popover content', function () {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });

    const innerButton = screen.getByTestId(innerContentTestId);
    userEvent.click(innerButton);

    expect(openSpy.called).to.be.false;
  });

  it('preserves focus on an outside input when requested', async function () {
    const outside = document.createElement('input');
    addedElement = document.createElement('div');
    addedElement.appendChild(outside);
    document.body.appendChild(addedElement);
    const setOpen = sinon.fake();
    renderPopover({ open: true, setOpen, preserveOutsideFocus: true });
    userEvent.click(outside);
    await waitFor(() => expect(setOpen).to.have.been.calledOnceWith(false));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).to.equal(outside);
    userEvent.keyboard('filter');
    expect(outside.value).to.equal('filter');
  });

  it('should focus the trigger after closing the popover', function (done) {
    const openSpy = sinon.fake();

    renderPopover({
      open: true,
      setOpen: openSpy,
    });

    const triggerButton = screen.getByRole('button', {
      name: 'Trigger Button Text',
    });
    triggerButton.addEventListener('focus', () => {
      done();
    });

    const closeButton = screen.getByRole('button', { name: 'Close' });
    closeButton.click();
  });
});
