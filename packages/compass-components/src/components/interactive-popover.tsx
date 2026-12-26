import React, { useCallback, useEffect, useRef } from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import FocusTrap from 'focus-trap-react';

import { spacing } from '@leafygreen-ui/tokens';
import { palette } from '@leafygreen-ui/palette';
import { rgba } from 'polished';
import { useDarkMode } from '../hooks/use-theme';
import { useCurrentValueRef } from '../hooks/use-current-value-ref';
import { useIsHiddenContent } from '../hooks/use-hidden-content';
import { Icon, IconButton, Popover } from './leafygreen';

const borderRadius = spacing[200];

const contentContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  alignItems: 'center',
  borderRadius: borderRadius,
  boxShadow: `0px 2px 4px -1px ${rgba(palette.black, 0.15)}`,
  border: `1px solid`,
  overflow: 'hidden',
  width: 'fit-content',
});

const contentContainerStylesLight = css({
  borderColor: palette.gray.light2,
  backgroundColor: palette.gray.light3,
  color: palette.gray.dark2,
});

const contentContainerStylesDark = css({
  borderColor: palette.gray.dark2,
  backgroundColor: palette.black,
  color: palette.white,
});

const closeButtonStyles = css({
  position: 'absolute',
  top: spacing[200],
  right: spacing[200],
});

type InteractivePopoverProps<TriggerElement extends HTMLElement> = {
  className?: string;
  children: React.ReactNode;
  trigger: (triggerProps: {
    onClick: React.MouseEventHandler<TriggerElement>;
    ref: React.Ref<TriggerElement>;
    children: React.ReactNode;
  }) => React.ReactElement;
  hideCloseButton?: boolean;
  customFocusTrapFallback?: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  /**
   * List of selector to consider contained elements to skip closing on click
   */
  containedElements?: string[];
  containerClassName?: string;
  closeButtonClassName?: string;
  preserveOutsideFocus?: boolean;
} & Pick<
  React.ComponentProps<typeof Popover>,
  'align' | 'justify' | 'spacing' | 'popoverZIndex'
>;

function InteractivePopover<TriggerElement extends HTMLElement>({
  className,
  children,
  trigger,
  hideCloseButton = false,
  customFocusTrapFallback = undefined,
  open,
  setOpen,
  containedElements = [],
  align,
  justify,
  spacing,
  popoverZIndex,
  containerClassName,
  closeButtonClassName,
  preserveOutsideFocus = false,
}: InteractivePopoverProps<TriggerElement>): React.ReactElement {
  const darkMode = useDarkMode();
  const triggerRef = useRef<TriggerElement>(null);
  const clickedTriggerRef = useRef<TriggerElement>();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const popoverContentContainerRef = useRef<HTMLDivElement>(null);

  const onClose = useCallback(() => {
    setOpen(false);

    // Return focus to the trigger when the popover is hidden.
    setTimeout(() => {
      (triggerRef.current ?? clickedTriggerRef.current)?.focus();
    });
  }, [setOpen]);

  // The content is in a portal, so it would stay on the screen
  const isHidden = useIsHiddenContent();
  useEffect(() => {
    if (isHidden && open) {
      setOpen(false);
    }
  }, [isHidden, open, setOpen]);

  const onClickTrigger = useCallback(
    (event: React.MouseEvent<TriggerElement>) => {
      clickedTriggerRef.current = event.currentTarget;
      if (open) {
        if (
          containedElements.some((selector) => {
            return document
              .querySelector(selector)
              ?.contains(event.target as Node);
          })
        ) {
          return;
        }

        if (preserveOutsideFocus) setOpen(false);
        else onClose();
        return;
      }

      setOpen(!open);
    },
    [open, setOpen, onClose, containedElements, preserveOutsideFocus]
  );

  const isOutside = useCallback(
    (event: Event) => {
      const target = event.target;
      return (
        target instanceof Node &&
        !!popoverContentContainerRef.current &&
        !popoverContentContainerRef.current.contains(target) &&
        !(triggerRef.current ?? clickedTriggerRef.current)?.contains(target) &&
        !containedElements.some((selector) =>
          document.querySelector(selector)?.contains(target)
        )
      );
    },
    [containedElements]
  );
  // Set while a mouse button or finger is down and until its click arrives
  const pressedOutsideRef = useRef<boolean>();
  // The focus trap switches itself off on a press outside, and Escape with it
  const isTrapOffRef = useRef(false);
  const handlers = useCurrentValueRef({
    onClose,
    releaseTrap(event: Event) {
      const release = isOutside(event);
      if (release) isTrapOffRef.current = true;
      return release;
    },
    isInOtherDialog(target: EventTarget | null) {
      const dialog =
        target instanceof Element && target.closest('[role="dialog"]');
      return (
        !!dialog &&
        !dialog.contains(popoverContentContainerRef.current) &&
        !dialog.contains(
          triggerRef.current ?? clickedTriggerRef.current ?? null
        )
      );
    },
  });
  useEffect(() => {
    if (!open) return;
    pressedOutsideRef.current = undefined;
    isTrapOffRef.current = false;
    function rememberPress(event: Event) {
      pressedOutsideRef.current = isOutside(event);
    }
    function dismissOnClick(event: MouseEvent) {
      // A click from the keyboard has no press of its own
      const pressedOutside =
        event.detail === 0 || (pressedOutsideRef.current ?? true);
      pressedOutsideRef.current = undefined;
      // Wait for the actual click so dismissing cannot move its target on press.
      // Selecting text in the popover can end outside, which clicks the parent.
      if (pressedOutside && isOutside(event)) setOpen(false);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (
        event.key !== 'Escape' ||
        !isTrapOffRef.current ||
        handlers.current.isInOtherDialog(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      handlers.current.onClose();
    }
    window.addEventListener('mousedown', rememberPress, true);
    window.addEventListener('touchstart', rememberPress, true);
    window.addEventListener('click', dismissOnClick, true);
    window.addEventListener('keydown', dismissOnEscape, true);
    return () => {
      window.removeEventListener('mousedown', rememberPress, true);
      window.removeEventListener('touchstart', rememberPress, true);
      window.removeEventListener('click', dismissOnClick, true);
      window.removeEventListener('keydown', dismissOnEscape, true);
    };
  }, [open, isOutside, setOpen, handlers]);

  const closeButtonId = 'close-button-id';

  // This is an allowed "custom ref" case
  // eslint-disable-next-line react-hooks/refs
  return trigger({
    onClick: onClickTrigger,
    ref: triggerRef,
    children: (
      <Popover
        align={align ?? 'bottom'}
        justify={justify ?? 'start'}
        active={open}
        adjustOnMutation
        renderMode="portal"
        spacing={spacing ?? 0}
        className={className}
        refEl={triggerRef}
        popoverZIndex={popoverZIndex}
      >
        <FocusTrap
          active={open}
          focusTrapOptions={{
            clickOutsideDeactivates: (event) =>
              handlers.current.releaseTrap(event),
            allowOutsideClick: true,
            returnFocusOnDeactivate: false,
            escapeDeactivates: (event) => {
              event.preventDefault();
              event.stopPropagation();
              handlers.current.onClose();
              return false;
            },
            // Tests fail without a fallback. (https://github.com/focus-trap/focus-trap-react/issues/91)
            fallbackFocus: customFocusTrapFallback || `#${closeButtonId}`,
          }}
        >
          <div
            className={cx(
              contentContainerStyles,
              darkMode
                ? contentContainerStylesDark
                : contentContainerStylesLight,
              containerClassName
            )}
            ref={popoverContentContainerRef}
          >
            {children}

            {!hideCloseButton && (
              <IconButton
                as="button"
                className={cx(closeButtonStyles, closeButtonClassName)}
                data-testid="interactive-popover-close-button"
                onClick={(evt) => {
                  evt.stopPropagation();
                  onClose();
                }}
                aria-label="Close"
                id={closeButtonId}
                ref={closeButtonRef}
              >
                <Icon glyph="X" />
              </IconButton>
            )}
          </div>
        </FocusTrap>
      </Popover>
    ),
  });
}

export { InteractivePopover };
