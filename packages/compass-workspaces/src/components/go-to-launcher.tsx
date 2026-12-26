import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  css,
  cx,
  hasOpenWorkspaceDialog,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { useConnectionActions } from '@mongodb-js/compass-connections/provider';
import { useStore } from '../stores/context';
import { getActiveTab, selectTab } from '../stores/workspaces';
import type GoToComponent from './go-to';
import {
  getCollectionCommands,
  getDirectKey,
  getViewKey,
} from './collection-commands';
import {
  getDisconnectTarget,
  getLeaderCommands,
  getShellCommand,
  isModKey,
  TOGGLE_SIDEBAR_EVENT,
} from './commands';

const hintStyles = css({
  position: 'fixed',
  right: spacing[400],
  bottom: spacing[400],
  zIndex: 10,
  pointerEvents: 'none',
  display: 'grid',
  gridTemplateColumns: 'auto auto',
  gap: `${spacing[100]}px ${spacing[300]}px`,
  padding: spacing[400],
  border: `1px solid ${palette.gray.light2}`,
  borderRadius: spacing[200],
  backgroundColor: palette.white,
  color: palette.gray.dark2,
});
const hintDarkStyles = css({
  backgroundColor: palette.gray.dark3,
  borderColor: palette.gray.dark1,
  color: palette.gray.light2,
});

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
  const { disconnect } = useConnectionActions();
  const darkMode = useDarkMode();
  const [hint, setHint] = useState<ReturnType<typeof getLeaderCommands> | null>(
    null
  );
  const [paletteState, setPaletteState] = useState<{
    mode: 'search' | 'commands';
    previousFocus: HTMLElement;
  } | null>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  const close = useCallback(() => {
    setPaletteState(null);
    const previous = previousFocus.current;
    previousFocus.current = null;
    requestAnimationFrame(() => previous?.focus({ preventScroll: true }));
  }, []);

  useEffect(() => {
    let pending: { tabId: string | undefined; timer: number } | undefined;
    let consumedCode: string | undefined;
    function cancel() {
      if (!pending) return;
      window.clearTimeout(pending.timer);
      pending = undefined;
      setHint(null);
    }
    function consume(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
    }
    function pause() {
      return !!previousFocus.current || hasOpenWorkspaceDialog();
    }
    function show(newMode: 'search' | 'commands') {
      cancel();
      const focus =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : document.body;
      previousFocus.current = focus;
      setPaletteState({ mode: newMode, previousFocus: focus });
    }
    const showSearch = () => {
      if (!pause()) show('search');
    };
    const showCommands = () => {
      if (!pause()) show('commands');
    };
    function runShortcut(event: KeyboardEvent, key: string) {
      consume(event);
      if (!event.repeat) {
        getCollectionCommands(store)
          .find((command) => command.key === key)
          ?.run();
      }
    }
    function onFocusIn() {
      if (pending && pause()) cancel();
    }
    function onKeyDownCapture(event: KeyboardEvent) {
      if (
        event.isComposing ||
        event.key === 'Process' ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        event.getModifierState('AltGraph')
      ) {
        cancel();
        return;
      }
      const mod = isModKey(event);
      const directKey = getDirectKey(event, mod);
      const viewKey = getViewKey(event);
      if (!pending && !consumedCode && !mod && !directKey && !viewKey) return;
      const prefix = event.code === 'KeyK' && mod && !event.shiftKey;
      if (pause()) {
        cancel();
        return;
      }
      if (event.repeat && event.code === consumedCode) {
        consume(event);
        return;
      }
      consumedCode = undefined;
      const state = store.getState();
      const tab = getActiveTab(state);
      if (pending && pending.tabId !== tab?.id) cancel();
      if (pending) {
        if (['Shift', 'Control', 'Meta', 'Alt'].includes(event.key)) return;
        if (event.repeat) {
          consume(event);
          return;
        }
        cancel();
        consume(event);
        consumedCode = event.code;
        if (
          !event.altKey &&
          !event.shiftKey &&
          (mod || (!event.ctrlKey && !event.metaKey))
        ) {
          getLeaderCommands(store)
            .find(({ key }) =>
              key === 'Enter'
                ? event.code === 'Enter' || event.code === 'NumpadEnter'
                : event.code === 'Key' + key
            )
            ?.run();
        }
        return;
      }
      if (prefix) {
        consume(event);
        if (!event.repeat) {
          const tabId = tab?.id;
          const timer = window.setTimeout(() => {
            if (pause() || getActiveTab(store.getState())?.id !== tabId) {
              cancel();
              return;
            }
            const commands = getLeaderCommands(store);
            if (commands.length) {
              setHint(commands);
            } else if (pending) {
              pending.timer = window.setTimeout(cancel, 1600);
            }
          }, 400);
          pending = { tabId, timer };
        }
        return;
      }
      if (event.code === 'KeyP' && mod) {
        consume(event);
        if (!event.repeat) show(event.shiftKey ? 'commands' : 'search');
        return;
      }
      if (mod && event.shiftKey && event.code === 'KeyW' && event.repeat) {
        consume(event);
        return;
      }
      if (mod && event.shiftKey && event.code === 'KeyD') {
        consume(event);
        const connectionId = getDisconnectTarget(store);
        if (!event.repeat && connectionId) void disconnect(connectionId);
        return;
      }
      if (mod && !event.shiftKey) {
        if (event.code === 'KeyB') {
          consume(event);
          if (!event.repeat)
            window.dispatchEvent(new Event(TOGGLE_SIDEBAR_EVENT));
          return;
        }
        if (event.code === 'Backquote') {
          const openShell = getShellCommand(store);
          if (openShell) {
            consume(event);
            if (!event.repeat) openShell();
          }
          return;
        }
        if (!state.split && /^Digit[1-9]$/.test(event.code)) {
          const digit = Number(event.code.slice(-1));
          const index = digit === 9 ? state.tabs.length - 1 : digit - 1;
          consume(event);
          if (!event.repeat && state.tabs[index])
            store.dispatch(selectTab(index));
          return;
        }
      }
      if (tab?.type !== 'Collection') return;
      if (tab.subTab === 'Aggregations') {
        if (directKey) {
          const command = getCollectionCommands(store).find(
            ({ group, key }) => group === 'Aggregations' && key === directKey
          );
          if (command) {
            consume(event);
            if (!event.repeat) command.run();
          }
        }
        return;
      }
      if (tab.subTab !== 'Documents') return;
      if (viewKey) {
        runShortcut(event, viewKey);
        return;
      }
      const queryFind =
        directKey === 'Enter' &&
        event.target instanceof Element &&
        !!event.target.closest('[data-testid="query-bar"]');
      if (directKey && (queryFind || !isTextField(event.target))) {
        runShortcut(event, directKey);
      }
    }
    function onDirectKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented)
        return;
      const key = getDirectKey(event, isModKey(event));
      if (!key || pause()) return;
      const tab = getActiveTab(store.getState());
      if (!key || tab?.type !== 'Collection' || tab.subTab !== 'Documents')
        return;
      // A read-only CodeMirror editor can decline insertBlankLine.
      if (
        key === 'Enter' &&
        event.target instanceof Element &&
        event.target.closest('.cm-content')
      )
        return;
      runShortcut(event, key);
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.code === consumedCode) consumedCode = undefined;
    }
    const unsubscribe = store.subscribe(() => {
      if (pending && pending.tabId !== getActiveTab(store.getState())?.id)
        cancel();
    });

    window.addEventListener('blur', cancel);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('keydown', onDirectKeyDown);
    window.addEventListener('compass:go-to', showSearch);
    window.addEventListener('compass:command-palette', showCommands);
    return () => {
      unsubscribe();
      if (pending) window.clearTimeout(pending.timer);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', onKeyDownCapture, true);
      window.removeEventListener('keydown', onDirectKeyDown);
      window.removeEventListener('compass:go-to', showSearch);
      window.removeEventListener('compass:command-palette', showCommands);
    };
  }, [disconnect, store]);

  return paletteState ? (
    <Suspense fallback={null}>
      <GoTo
        key={paletteState.mode}
        initialQuery={paletteState.mode === 'commands' ? '>' : ''}
        onClose={close}
        previousFocus={paletteState.previousFocus}
      />
    </Suspense>
  ) : hint ? (
    <div className={cx(hintStyles, darkMode && hintDarkStyles)} role="status">
      {hint.map(({ key, label }) => (
        <React.Fragment key={key}>
          <kbd>{key}</kbd>
          <span>{label}</span>
        </React.Fragment>
      ))}
    </div>
  ) : null;
}
