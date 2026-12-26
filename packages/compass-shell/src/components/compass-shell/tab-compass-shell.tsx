import { connect } from 'react-redux';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  useIsActiveWorkspaceTab,
  useTabState,
} from '@mongodb-js/compass-workspaces/provider';
import type { EditorRef } from '@mongodb-js/compass-editor';
import {
  Banner,
  Link,
  css,
  cx,
  getScrollbarStyles,
  palette,
  rafraf,
  spacing,
  useCurrentValueRef,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import {
  useConnectionInfo,
  useProductionProtection,
} from '@mongodb-js/compass-connections/provider';
import { Shell } from '@mongosh/browser-repl';
import { useLogger } from '@mongodb-js/compass-logging/provider';
import type { ShellRuntime } from '../../modules/shell-runtime';
import ShellInfoModal from '../shell-info-modal';
import ShellHeader from '../shell-header/shell-header';
import type { RootState } from '../../stores/store';
import {
  createRuntime,
  selectRuntimeById,
  saveHistory,
  shellInputChanged,
  shellOperationChanged,
} from '../../stores/store';

const compassShellStyles = css({
  display: 'flex',
  flexBasis: 'auto',
  position: 'relative',
  flexDirection: 'column',
  width: '100%',
  // Results can contain editors that measure themselves. Without this, each
  // measurement lays out all earlier lines again.
  '& [data-testid="shell-output"]': { contain: 'layout style' },
});

const compassShellDarkModeStyles = css(
  {
    backgroundColor: palette.gray.dark4,
    '&& .cm-editor': { backgroundColor: 'transparent' },
  },
  getScrollbarStyles(true)
);

const compassShellLightModeStyles = css(
  { backgroundColor: palette.white },
  getScrollbarStyles(false)
);

const infoBannerContainerStyles = css({
  padding: spacing[400],
});

const compassShellContainerStyles = css({
  flexGrow: 1,
  display: 'flex',
  overflow: 'auto',
  borderTop: `1px solid ${palette.gray.light2}`,
});

const compassShellContainerDarkModeStyles = css({
  borderTopColor: palette.gray.dark2,
});

type ShellProps = React.ComponentProps<typeof Shell>;

type ShellOutputEntry = Required<ShellProps>['output'][number];

const OUTPUT_INTERVAL = 16;

/**
 * Shows the first change at once and the ones that follow once per frame, because
 * a script can print hundreds of lines in a moment
 */
function useBatchedOutput(
  setOutput: (output: ShellOutputEntry[]) => void
): (output: ShellOutputEntry[]) => void {
  const setOutputRef = useCurrentValueRef(setOutput);
  const pending = useRef<ShellOutputEntry[] | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const flush = useCallback(() => {
    timer.current = undefined;
    if (pending.current) {
      setOutputRef.current(pending.current);
      pending.current = null;
      timer.current = setTimeout(flush, OUTPUT_INTERVAL);
    }
  }, [setOutputRef]);

  useEffect(() => {
    return () => {
      clearTimeout(timer.current);
      flush();
      clearTimeout(timer.current);
    };
  }, [flush]);

  return useCallback(
    (output) => {
      pending.current = output;
      if (timer.current === undefined) {
        flush();
      }
    },
    [flush]
  );
}

type CompassShellProps = {
  runtime: ShellRuntime | null;
  initialHistory: string[] | null;
  onHistoryChange: (history: string[]) => void;
  initialEvaluate?: string | string[];
  input: string;
  isOperationInProgress: boolean;
  onStartRuntime: () => void;
  onInputChanged: (input: string) => void;
  onOperationChanged: (isOperationInProgress: boolean) => void;
};

function useInitialEval(
  initialEvaluate: string | string[] | undefined,
  mongoshVersion: string | null,
  isRender: boolean
) {
  const [initialEvalApplied, setInitialEvalApplied] = useTabState(
    'initialEvalApplied',
    false
  );
  useEffect(() => {
    // as soon as we render the first time, set it to true
    if (isRender && mongoshVersion && !initialEvalApplied) {
      setInitialEvalApplied(true);
    }
  }, [initialEvalApplied, mongoshVersion, setInitialEvalApplied, isRender]);
  return initialEvalApplied ? undefined : initialEvaluate;
}

// Set by the build. Asking the shell for it would keep the tab empty until the
// shell has started and connected
let _mongoshVersion: string | null = process.env.MONGOSH_VERSION ?? null;

export const CompassShell: React.FC<CompassShellProps> = ({
  runtime,
  initialHistory,
  onHistoryChange,
  initialEvaluate: _initialEvaluate,
  input,
  isOperationInProgress,
  onStartRuntime,
  onInputChanged,
  onOperationChanged,
}) => {
  const enableShell = usePreference('enableShell');
  const enableProductionProtection = usePreference(
    'enableProductionProtection'
  );
  const { id: connectionId } = useConnectionInfo();
  const protection = useProductionProtection(
    enableProductionProtection ? connectionId : undefined
  );
  const darkMode = useDarkMode();
  const shellClassName = cx(
    compassShellStyles,
    darkMode ? compassShellDarkModeStyles : compassShellLightModeStyles
  );
  const canRenderShell = !!(enableShell && initialHistory && runtime);

  const editorRef = useRef<EditorRef>(null);

  useEffect(() => {
    if (enableShell) onStartRuntime();
  }, [enableShell, onStartRuntime]);

  const [infoModalVisible, setInfoModalVisible] = useState(false);
  const [shellOutput, setShellOutput] = useTabState<ShellOutputEntry[]>(
    'shellOutput',
    []
  );
  const onOutputChanged = useBatchedOutput(setShellOutput);

  const [mongoshVersion, setMongoshVersion] = useTabState(
    'mongoshVersion',
    _mongoshVersion
  );

  // initialEvaluate will only be set on the first render of the browser-repl
  // component
  const initialEvaluate = useInitialEval(
    _initialEvaluate,
    mongoshVersion,
    canRenderShell
  );

  const logger = useLogger('COMPASS-SHELL');

  useEffect(() => {
    const { log, mongoLogId } = logger;
    if (!runtime || mongoshVersion) return;
    runtime
      .evaluate('version()')
      .then((value) => {
        setMongoshVersion((_mongoshVersion = 'v' + String(value.printable)));
      })
      .catch((err) => {
        setMongoshVersion('[unknown]');
        log.error(
          mongoLogId(1_001_000_345),
          'shell',
          'could not evaluate mongosh version',
          {
            error: (err as Error).message,
          }
        );
      });
  }, [runtime, logger, mongoshVersion, setMongoshVersion]);

  const showInfoModal = useCallback(() => {
    setInfoModalVisible(true);
  }, []);

  const hideInfoModal = useCallback(() => {
    setInfoModalVisible(false);
  }, []);

  const focusEditor = useCallback(() => {
    if (editorRef.current && window.getSelection()?.type !== 'Range') {
      editorRef.current.focus();
    }
  }, []);

  const onOperationStarted = useCallback(() => {
    onOperationChanged(true);
  }, [onOperationChanged]);

  const onOperationEnd = useCallback(() => {
    onOperationChanged(false);
  }, [onOperationChanged]);

  const isActiveTabRef = useCurrentValueRef(useIsActiveWorkspaceTab());

  useEffect(() => {
    if (canRenderShell) {
      return rafraf(() => {
        // Don't take the focus from the other side of a split
        if (isActiveTabRef.current) {
          editorRef.current?.focus();
        }
      });
    }
  }, [canRenderShell, isActiveTabRef]);

  if (!enableShell) {
    return (
      <div className={infoBannerContainerStyles}>
        <Banner variant="info">
          MongoDB Shell is disabled in your Settings. If this was not intended,
          we recommend you to review your{' '}
          <Link href="https://www.mongodb.com/docs/compass/current/settings/settings-reference/#interface-settings">
            settings
          </Link>{' '}
          and enable shell.
        </Banner>
      </div>
    );
  }

  if (!canRenderShell || !mongoshVersion) {
    return <div className={shellClassName} />;
  }

  return (
    <>
      <ShellInfoModal
        show={infoModalVisible}
        hideInfoModal={hideInfoModal}
        mongoshVersion={mongoshVersion}
      />
      {/* Clicking on the shell container to focus it is a ux improvement to give
          the shell more of a native shell feeling. We disable the jsx-ally rules
          as this is a unique ux improvement solely for clicking. */}
      {/* eslint-disable jsx-a11y/no-static-element-interactions */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events */}
      <div
        data-testid="shell-section"
        className={shellClassName}
        id="content"
        onClick={focusEditor}
      >
        <ShellHeader
          isExpanded={true}
          isOperationInProgress={isOperationInProgress}
          showInfoModal={showInfoModal}
        />
        {enableProductionProtection && protection !== 'off' && (
          <Banner variant="warning" data-testid="shell-production-warning">
            This is a Production connection. Shell commands can still write,
            even when Compass has locked writes. MongoDB permissions apply.
          </Banner>
        )}
        <div
          data-testid="shell-content"
          className={cx(
            compassShellContainerStyles,
            darkMode && compassShellContainerDarkModeStyles
          )}
        >
          <Shell
            runtime={runtime}
            maxOutputLength={1000}
            maxHistoryLength={1000}
            initialEvaluate={initialEvaluate}
            initialText={input}
            onInputChanged={onInputChanged}
            output={shellOutput}
            onOutputChanged={onOutputChanged}
            history={initialHistory}
            onHistoryChanged={onHistoryChange}
            onOperationStarted={onOperationStarted}
            onOperationEnd={onOperationEnd}
            isOperationInProgress={isOperationInProgress}
            ref={editorRef}
          />
        </div>
      </div>
    </>
  );
};

export default connect(
  (state: RootState) => {
    return {
      runtime: selectRuntimeById(state),
      initialHistory: state.history,
      input: state.input,
      isOperationInProgress: state.isOperationInProgress,
    };
  },
  {
    onHistoryChange: saveHistory,
    onStartRuntime: createRuntime,
    onInputChanged: shellInputChanged,
    onOperationChanged: shellOperationChanged,
  }
)(CompassShell);
