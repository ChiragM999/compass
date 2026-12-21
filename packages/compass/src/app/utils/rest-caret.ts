const REST_DELAY = 10_000;

/**
 * A blinking text cursor draws the window twice a second for as long as a
 * field has focus. After ten seconds without input it stays visible instead,
 * like in GTK applications. Code editors do the same in their own extension.
 */
export function restCaretWithoutInput(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resting: HTMLElement | undefined;

  const restart = ({ target }: Event) => {
    resting?.style.removeProperty('caret-animation');
    resting = undefined;
    clearTimeout(timer);
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      timer = setTimeout(() => {
        target.style.setProperty('caret-animation', 'manual');
        resting = target;
      }, REST_DELAY);
    }
  };

  for (const type of ['focusin', 'keydown', 'input', 'pointerdown']) {
    document.addEventListener(type, restart, { capture: true, passive: true });
  }
}
