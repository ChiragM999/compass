import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import type GoToComponent from './go-to';
import { useStore } from '../stores/context';
import { getActiveTab } from '../stores/workspaces';
import { getCollectionCommands, getViewKey } from './collection-commands';
import { isModKey } from './commands';

const GoTo = lazy<typeof GoToComponent>(
  () =>
    // @ts-expect-error Rspack resolves Compass source imports without a .js extension.
    import('./go-to')
);

export default function GoToLauncher() {
  const store = useStore();
  const [mode, setMode] = useState<'search' | 'commands' | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setMode(null);
    const previous = previousFocus.current;
    previousFocus.current = null;
    requestAnimationFrame(() => previous?.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    let pending: { tabId: string; expires: number } | undefined;
    function cancel() {
      pending = undefined;
    }
    function show(newMode: 'search' | 'commands') {
      cancel();
      if (previousFocus.current === null) {
        previousFocus.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : document.body;
      }
      setMode(newMode);
    }
    const showSearch = () => show('search');
    const showCommands = () => show('commands');
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented) {
        cancel();
        return;
      }
      if (event.code === 'KeyP' && isModKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          show(event.shiftKey ? 'commands' : 'search');
        }
        return;
      }
      const prefix = event.code === 'KeyY' && isModKey(event) && event.shiftKey;
      const viewKey = getViewKey(event);
      if (!pending && !prefix && !viewKey) return;
      if (['Shift', 'Control', 'Meta', 'Alt'].includes(event.key)) return;
      const tab = getActiveTab(store.getState());
      if (
        tab?.type !== 'Collection' ||
        previousFocus.current ||
        document.querySelector('dialog[open], [aria-modal="true"]')
      ) {
        cancel();
        return;
      }
      if (viewKey) {
        cancel();
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat)
          getCollectionCommands(store)
            .find(({ key }) => key === viewKey)
            ?.run();
        return;
      }
      if (prefix) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat)
          pending = { tabId: tab.id, expires: performance.now() + 2000 };
        return;
      }
      const sequence = pending;
      cancel();
      if (
        !sequence ||
        sequence.tabId !== tab.id ||
        sequence.expires < performance.now() ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey
      )
        return;
      const command = getCollectionCommands(store).find(
        ({ key }) => event.code === (key === 'Enter' ? key : 'Key' + key)
      );
      // A disabled command must never type its key into the query editor.
      event.preventDefault();
      event.stopPropagation();
      command?.run();
    }

    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', cancel, true);
    // Capture before query editors and terminals handle their own shortcuts.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('compass:go-to', showSearch);
    window.addEventListener('compass:command-palette', showCommands);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('compass:go-to', showSearch);
      window.removeEventListener('compass:command-palette', showCommands);
    };
  }, [store]);

  return mode ? (
    <Suspense fallback={null}>
      <GoTo
        key={mode}
        initialQuery={mode === 'commands' ? '>' : ''}
        onClose={close}
      />
    </Suspense>
  ) : null;
}
