import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { rafraf, useIsHiddenContent } from '@mongodb-js/compass-components';
import {
  IsActiveWorkspaceTabContext,
  IsVisibleWorkspaceTabContext,
  useIsActiveWorkspaceTab,
  useIsVisibleWorkspaceTab,
} from '@mongodb-js/compass-workspaces/provider';

// Not right away: the switch to another workspace tab should not have to wait
// for this, and a quick look at that tab should not cost the hidden sub-tab
const DROP_AFTER_MS = 1000;

const SubtabFailedContext = createContext<() => void>(() => undefined);

/** Returns a callback for the error boundary in a kept sub-tab */
export function useOnSubtabFailed() {
  return useContext(SubtabFailedContext);
}

/**
 * The browser keeps the last layout of a `content-visibility: hidden` subtree,
 * and with it every element that was removed since. Only a frame in which it is
 * rendered frees them. The content is behind the visible workspace tab, the
 * opacity makes sure that it doesn't shine through.
 */
function renderHiddenLayoutOnce(element: HTMLElement): () => void {
  const hidden: HTMLElement[] = [];
  for (
    let ancestor = element.parentElement;
    ancestor;
    ancestor = ancestor.parentElement
  ) {
    const { contentVisibility } = getComputedStyle(ancestor);
    if (contentVisibility === 'hidden') {
      hidden.push(ancestor);
    }
  }
  for (const { style } of hidden) {
    style.contentVisibility = 'visible';
    style.opacity = '0';
  }
  const restore = () => {
    for (const { style } of hidden) {
      style.contentVisibility = '';
      style.opacity = '';
    }
  };
  const cancel = rafraf(restore);
  return () => {
    cancel();
    restore();
  };
}

/**
 * Content of a sub-tab that stays mounted, but hidden, while another one is
 * selected. For everything inside it is then the same as a background workspace
 * tab.
 *
 * The hidden content unmounts when the workspace tab itself goes to the
 * background, so that dozens of open tabs don't hold two sub-tabs each.
 */
export function KeptSubtab({ children }: { children: React.ReactNode }) {
  const isHidden = useIsHiddenContent();
  const isWorkspaceVisible = useIsVisibleWorkspaceTab();
  const isWorkspaceActive = useIsActiveWorkspaceTab();
  const [status, setStatus] = useState<'mounted' | 'failed' | 'dropped'>(
    'mounted'
  );

  // Selecting the sub-tab again is how to recover from a rendering error
  const nextStatus = !isHidden
    ? status === 'dropped'
      ? 'mounted'
      : status
    : status === 'failed'
      ? 'dropped'
      : status;
  if (nextStatus !== status) {
    setStatus(nextStatus);
  }

  const markerRef = useRef<HTMLSpanElement>(null);
  const canDrop = isHidden && !isWorkspaceVisible && nextStatus === 'mounted';
  useEffect(() => {
    if (!canDrop) {
      return;
    }
    const timer = setTimeout(() => {
      // Animations don't progress in hidden content, and a running one would
      // keep its element
      markerRef.current?.parentElement
        ?.getAnimations?.({ subtree: true })
        .forEach((animation) => {
          animation.cancel();
        });
      setStatus('dropped');
    }, DROP_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [canDrop]);

  const isDropped = nextStatus === 'dropped';
  useLayoutEffect(() => {
    if (isDropped && markerRef.current) {
      return renderHiddenLayoutOnce(markerRef.current);
    }
  }, [isDropped]);

  const onFailed = useCallback(() => {
    setStatus('failed');
  }, []);

  return (
    <>
      <span ref={markerRef} hidden></span>
      {!isDropped && (
        <IsActiveWorkspaceTabContext.Provider
          value={isWorkspaceActive && !isHidden}
        >
          <IsVisibleWorkspaceTabContext.Provider
            value={isWorkspaceVisible && !isHidden}
          >
            <SubtabFailedContext.Provider value={onFailed}>
              {children}
            </SubtabFailedContext.Provider>
          </IsVisibleWorkspaceTabContext.Provider>
        </IsActiveWorkspaceTabContext.Provider>
      )}
    </>
  );
}
