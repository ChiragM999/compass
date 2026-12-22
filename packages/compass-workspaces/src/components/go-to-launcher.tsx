import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { hasOpenWorkspaceDialog } from '@mongodb-js/compass-components';
import type GoToComponent from './go-to';
import { useStore } from '../stores/context';
import { getActiveTab } from '../stores/workspaces';
import {
  getCollectionCommands,
  getDirectKey,
  getViewKey,
} from './collection-commands';
import { isModKey } from './commands';

const GoTo = lazy<typeof GoToComponent>(
  () =>
    // @ts-expect-error Rspack resolves Compass source imports without a .js extension.
    import('./go-to')
);

function isTextField(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest('input, textarea, [contenteditable="true"], .cm-editor')
  );
}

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
    function getCollectionTab() {
      const tab = getActiveTab(store.getState());
      if (
        tab?.type === 'Collection' &&
        !previousFocus.current &&
        !hasOpenWorkspaceDialog()
      ) {
        return tab;
      }
    }
    function isDocumentsTab() {
      return getCollectionTab()?.subTab === 'Documents';
    }
    function runShortcut(event: KeyboardEvent, key: string) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        getCollectionCommands(store)
          .find((command) => command.key === key)
          ?.run();
      }
    }
    function onKeyDownCapture(event: KeyboardEvent) {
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
      const mod = isModKey(event) && !event.shiftKey;
      const prefix =
        event.code === 'KeyK' && mod && !event.getModifierState('AltGraph');
      const viewKey = getViewKey(event);
      // Query fields use Mod+Enter to run the query instead of CodeMirror's
      // insertBlankLine. Other editors get the key before the direct handler.
      const queryFind =
        mod &&
        (event.code === 'Enter' || event.code === 'NumpadEnter') &&
        event.target instanceof Element &&
        !!event.target.closest('[data-testid="query-bar"]') &&
        isDocumentsTab();
      // Buttons and the sidebar stop key events, so direct keys can't wait for
      // them to bubble. Text fields still get the key first.
      const directKey = getDirectKey(event, isModKey(event));
      if (directKey && !isTextField(event.target) && isDocumentsTab()) {
        cancel();
        runShortcut(event, directKey);
        return;
      }
      if (!pending && !prefix && !viewKey && !queryFind) return;
      if (['Shift', 'Control', 'Meta', 'Alt'].includes(event.key)) return;
      const tab = getCollectionTab();
      if (!tab) {
        cancel();
        return;
      }
      if (viewKey || queryFind) {
        cancel();
        if (tab.subTab === 'Documents') {
          runShortcut(event, viewKey ?? 'Enter');
        }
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
      // A disabled command must never type its key into the query editor.
      event.preventDefault();
      event.stopPropagation();
      getCollectionCommands(store)
        .find(({ key }) => event.code === (key === 'Enter' ? key : 'Key' + key))
        ?.run();
    }
    function onDirectKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented) return;
      const key = getDirectKey(event, isModKey(event));
      if (!key || !isDocumentsTab()) return;
      // A read-only CodeMirror editor can decline insertBlankLine. Keep
      // Mod+Enter local to that editor even when the binding is a no-op.
      if (
        key === 'Enter' &&
        event.target instanceof Element &&
        event.target.closest('.cm-content')
      ) {
        return;
      }
      runShortcut(event, key);
    }

    window.addEventListener('blur', cancel);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('keydown', onDirectKeyDown);
    window.addEventListener('compass:go-to', showSearch);
    window.addEventListener('compass:command-palette', showCommands);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', onKeyDownCapture, true);
      window.removeEventListener('keydown', onDirectKeyDown);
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
