import React, { useLayoutEffect, useRef } from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import { spacing } from '@leafygreen-ui/tokens';
import { Body, Modal as LeafyGreenModal } from '../leafygreen';
import { useIsHiddenContent } from '../../hooks/use-hidden-content';
import { withStackedComponentStyles } from '../../hooks/use-stacked-component';

const styles = css({
  // Force the width and height and margins to never extend the containing element
  maxHeight: `calc(100vh - 2 * ${spacing['600']}px)`,
  maxWidth: `calc(100vw - 2 * ${spacing['800']}px)`,

  letterSpacing: 0,
  padding: 0,
  // The LG modal applies transform: translate3d(0, 0, 0) style to the modal
  // content and this messes up the autocompleter within the modal. So we clear
  // the transform here.
  transform: 'none',
  '&:not([open])': {
    pointerEvents: 'none',
  },
});

const fullScreenStyles = css({
  height: 'auto',
  width: '100%',
  '& > div': {
    height: '100%',
    maxHeight: '100%',
  },
});

function UnwrappedModal({
  className,
  children,
  fullScreen = false,
  open = false,
  ...props
}: Omit<
  React.ComponentPropsWithoutRef<typeof LeafyGreenModal>,
  'backdropClassName'
> & {
  fullScreen?: boolean;
}): React.ReactElement {
  const isHidden = useIsHiddenContent();
  const isOpen = open && !isHidden;
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const document = dialog.ownerDocument;
    let suspendedCaret: Range | undefined;
    function restoreCaret() {
      const range = suspendedCaret;
      const selection = document.getSelection();
      suspendedCaret = undefined;
      if (range?.startContainer.isConnected && selection?.rangeCount === 0) {
        selection.addRange(range);
      }
    }

    const restoreIfClosed = () => {
      if (!dialog.open && suspendedCaret) {
        restoreCaret();
      }
    };
    const onBeforeToggle = (event: ToggleEvent) => {
      if (event.newState === 'closed') {
        queueMicrotask(restoreIfClosed);
        return;
      }
      restoreIfClosed();
      if (
        event.defaultPrevented ||
        suspendedCaret ||
        !(document.activeElement instanceof HTMLButtonElement) ||
        document.querySelector('dialog:modal')
      ) {
        return;
      }

      const selection = document.getSelection();
      if (!selection?.rangeCount || !selection.isCollapsed) {
        return;
      }
      const range = selection.getRangeAt(0);
      const anchor = range.startContainer;
      const element = anchor instanceof Element ? anchor : anchor.parentElement;
      if (
        !(element instanceof HTMLElement) ||
        element.isContentEditable ||
        element.closest('input, textarea, [contenteditable]') ||
        dialog.contains(element)
      ) {
        return;
      }

      // Blink searches inert content for an outside caret on every modal frame.
      // Preserve an incidental, collapsed position while the dialog has focus.
      suspendedCaret = range;
      selection.removeAllRanges();
      queueMicrotask(restoreIfClosed);
    };

    dialog.addEventListener('beforetoggle', onBeforeToggle);
    dialog.addEventListener('close', restoreIfClosed);
    return () => {
      dialog.removeEventListener('beforetoggle', onBeforeToggle);
      dialog.removeEventListener('close', restoreIfClosed);
      if (suspendedCaret) {
        queueMicrotask(restoreCaret);
      }
    };
  }, []);

  return (
    <LeafyGreenModal
      ref={dialogRef}
      className={cx(
        styles,
        {
          [fullScreenStyles]: fullScreen && isOpen,
        },
        className
      )}
      /* For now, we're defaulting to not auto-focus the first focusable element */
      initialFocus={null}
      {...props}
      open={isOpen}
    >
      <Body as="div">{children}</Body>
    </LeafyGreenModal>
  );
}

const Modal = withStackedComponentStyles(UnwrappedModal);
export { Modal };
