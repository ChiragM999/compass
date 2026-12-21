import React, { useEffect, useRef, useState } from 'react';

// jsdom has no layout, so everything is rendered in tests
const renderAlways = process.env.NODE_ENV === 'test';

// Items this close to the visible area are rendered ahead of time, so that
// normal scrolling never shows an empty one
const OBSERVER_OPTIONS = {
  rootMargin: '600px 200px',
  scrollMargin: '600px 200px',
};

// Everything that is laid out at all is this close, so only a background tab
// stops to intersect
const DISPLAYED_OBSERVER_OPTIONS = {
  rootMargin: '1000000px',
  scrollMargin: '1000000px',
};

// A background tab gives its memory back after this time
const RELEASE_AFTER_MS = 30_000;

// Items are rendered ahead one at a time, and not while something scrolls
const SCROLL_IDLE_MS = 300;
let lastScrollTime = -Infinity;
let isRenderingAhead = false;
const ahead = new Set<() => void>();

if (!renderAlways && typeof window !== 'undefined') {
  // Scroll events do not bubble, so this has to listen to the capture phase
  window.addEventListener(
    'scroll',
    () => {
      lastScrollTime = performance.now();
    },
    { capture: true, passive: true }
  );
}

function renderNextAhead() {
  isRenderingAhead = false;
  const [render] = ahead;
  if (!render) {
    return;
  }
  const idleIn = lastScrollTime + SCROLL_IDLE_MS - performance.now();
  if (idleIn > 0) {
    isRenderingAhead = true;
    setTimeout(renderNextAhead, idleIn);
    return;
  }
  ahead.delete(render);
  render();
  scheduleAhead();
}

function scheduleAhead() {
  if (!isRenderingAhead && ahead.size > 0) {
    isRenderingAhead = true;
    requestIdleCallback(renderNextAhead);
  }
}

/**
 * Runs the task once when the app is idle and nothing scrolls. Returns a
 * function that takes it out of the queue again.
 */
export function renderWhenIdle(task: () => void) {
  if (!renderAlways) {
    ahead.add(task);
    scheduleAhead();
  }
  return () => {
    ahead.delete(task);
  };
}

type RenderInViewProps = {
  /** Height to reserve until the children were rendered once */
  estimatedHeight: number;
  /** Keep the children, and their state, once they were rendered */
  keepRendered?: boolean;
  /**
   * Also render children outside the view when the app is idle, so that
   * scrolling never has to. Without `keepRendered` they go when their tab is in
   * the background for a while.
   */
  renderAhead?: boolean;
  children: () => React.ReactNode;
};

/**
 * Renders children only while they are in or near the visible area. Reserves
 * their last known height otherwise.
 */
export const RenderInView: React.FunctionComponent<RenderInViewProps> = ({
  estimatedHeight,
  keepRendered = false,
  renderAhead = false,
  children,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(renderAlways);
  const [height, setHeight] = useState(estimatedHeight);
  const isNearRef = useRef(false);
  const hasRenderedRef = useRef(false);

  useEffect(() => {
    const element = ref.current;
    if (!element || renderAlways) {
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry.isIntersecting) {
        isNearRef.current = true;
        hasRenderedRef.current = true;
        setInView(true);
        if (keepRendered) {
          observer.disconnect();
        }
        return;
      }
      // Until first entry (or idle rendering), we would only measure the
      // placeholder itself. Later mode changes may need the actual height.
      if (keepRendered && !hasRenderedRef.current) {
        return;
      }
      // Nothing intersects in a background tab. What was on the screen stays
      // rendered there, so that switching back to the tab is instant
      if (element.checkVisibility()) {
        isNearRef.current = false;
        setHeight(entry.boundingClientRect.height);
        if (!renderAhead) {
          setInView(false);
        }
      }
    }, OBSERVER_OPTIONS);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [keepRendered, renderAhead]);

  useEffect(() => {
    const element = ref.current;
    if (!element || renderAlways || !renderAhead) {
      return;
    }
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let cancelRender: (() => void) | undefined;
    const render = () => {
      hasRenderedRef.current = true;
      setInView(true);
      if (keepRendered) {
        observer.disconnect();
      }
    };
    const observer = new IntersectionObserver((entries) => {
      if (entries[entries.length - 1].isIntersecting) {
        clearTimeout(releaseTimer);
        cancelRender = renderWhenIdle(render);
      } else {
        cancelRender?.();
        releaseTimer = setTimeout(() => {
          if (!isNearRef.current && !keepRendered) {
            setInView(false);
          }
        }, RELEASE_AFTER_MS);
      }
    }, DISPLAYED_OBSERVER_OPTIONS);
    observer.observe(element);
    return () => {
      clearTimeout(releaseTimer);
      cancelRender?.();
      observer.disconnect();
    };
  }, [keepRendered, renderAhead]);

  return (
    <div
      ref={ref}
      style={
        !inView
          ? { height }
          : // Cheap content scrolls smoother without the layout on every entry
            renderAhead && !keepRendered
            ? {
                contentVisibility: 'auto',
                containIntrinsicBlockSize: `auto ${height}px`,
              }
            : undefined
      }
    >
      {inView && children()}
    </div>
  );
};
