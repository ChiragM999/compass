// Wheel notches and trackpad events of one scroll movement are closer than this
const SCROLL_IDLE_MS = 150;

let lastScrollTime = -Infinity;
let timer: ReturnType<typeof setTimeout> | undefined;
let observer: IntersectionObserver | undefined;
const waiting = new Map<Element, () => void>();
const onScreen = new Set<Element>();

if (typeof window !== 'undefined') {
  // Scroll events do not bubble, so this has to listen to the capture phase
  window.addEventListener(
    'scroll',
    () => {
      lastScrollTime = performance.now();
    },
    { capture: true, passive: true }
  );
}

export function isScrolling(): boolean {
  return performance.now() - lastScrollTime < SCROLL_IDLE_MS;
}

function runNext() {
  timer = undefined;
  const [next] = onScreen;
  if (next && !isScrolling()) {
    const callback = waiting.get(next);
    stopWaiting(next);
    callback?.();
  }
  scheduleNext();
}

function scheduleNext() {
  if (timer === undefined && onScreen.size > 0) {
    const idleIn = lastScrollTime + SCROLL_IDLE_MS - performance.now();
    // One callback per frame, so that the page stays responsive in between
    timer = setTimeout(runNext, Math.max(idleIn, 16));
  }
}

function stopWaiting(element: Element) {
  waiting.delete(element);
  onScreen.delete(element);
  observer?.unobserve(element);
}

/**
 * Calls back when the element is on the screen and nothing was scrolled for a
 * moment, one element at a time. Returns a function to cancel it.
 */
export function onVisibleAndScrollIdle(
  element: Element,
  callback: () => void
): () => void {
  observer ??= new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting && waiting.has(target)) {
        onScreen.add(target);
      } else {
        onScreen.delete(target);
      }
    }
    scheduleNext();
  });
  waiting.set(element, callback);
  observer.observe(element);
  return () => {
    stopWaiting(element);
  };
}
