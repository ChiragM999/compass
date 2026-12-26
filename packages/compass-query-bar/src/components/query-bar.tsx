import React, {
  useCallback,
  useMemo,
  useImperativeHandle,
  useRef,
  useLayoutEffect,
} from 'react';
import {
  Button,
  DropdownMenuButton,
  type MenuAction,
  Icon,
  SpinLoader,
  css,
  cx,
  spacing,
  palette,
  useDarkMode,
} from '@mongodb-js/compass-components';
import {
  AIExperienceEntry,
  createAIPlaceholderHTMLPlaceholder,
} from '@mongodb-js/compass-generative-ai/provider';
import {
  useIsAIFeatureEnabled,
  usePreference,
} from '@mongodb-js/compass-preferences-model/provider';
import {
  useTelemetry,
  useSearchActivationProgramP2,
} from '@mongodb-js/compass-telemetry/provider';
import { useConnectionInfoRef } from '@mongodb-js/compass-connections/provider';
import {
  useFavoriteQueryStorageAccess,
  useRecentQueryStorageAccess,
} from '@mongodb-js/my-queries-storage/provider';
import {
  useSyncAssistantGlobalState,
  useAssistantActions,
} from '@mongodb-js/compass-assistant';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import { connect } from '../stores/context';

import {
  OPTION_DEFINITION,
  type QueryOption,
} from '../constants/query-option-definition';
import {
  applyQuery,
  openExportToLanguage,
  openQueryElsewhere,
  resetQuery,
  explainQuery,
  explainQueryRawOutput,
  explainQueryInterpret,
  type ExplainMode,
} from '../stores/query-bar-reducer';
import {
  hasPendingFieldValidation,
  toggleQueryOptions,
} from '../stores/query-bar-reducer';
import { isEqualDefaultQuery } from '../utils/query';
import { isQueryValid } from '../utils/validate-query';
import type { QueryProperty } from '../constants/query-properties';
import { DEFAULT_QUERY_VALUES } from '../constants/query-bar-store';
import type {
  QueryBarThunkDispatch,
  RootState,
} from '../stores/query-bar-store';
import { hideInput, showInput } from '../stores/ai-query-reducer';
import QueryOptionComponent from './query-option';
import FilterConditions from './filter-conditions';
import QueryHistoryButtonPopover from './query-history-button-popover';
import { QueryBarRow } from './query-bar-row';
import { QueryAI } from './query-ai';
import { useQueryBarQuery } from './hooks';

const queryBarFormStyles = css({
  display: 'flex',
  flexDirection: 'column',
  flexGrow: 1,
  background: palette.white,
  border: `1px solid ${palette.gray.light2}`,
  borderRadius: '8px',
  padding: spacing[200],
  minWidth: 0,
  containerType: 'inline-size',
  containerName: 'query-bar',
});

const quietQueryActionStyles = css({
  backgroundColor: 'transparent',
  borderColor: 'transparent',
  boxShadow: 'none',
  textTransform: 'none',
  borderRadius: 6,
  '&:disabled, &[aria-disabled="true"]': {
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    boxShadow: 'none',
    color: palette.gray.dark1,
  },
  '&:hover:not(:disabled):not([aria-disabled="true"])': {
    backgroundColor: palette.gray.light2,
    borderColor: 'transparent',
  },
  '&:focus-visible': { outline: `2px solid ${palette.blue.base}` },
});

const darkQuietQueryActionStyles = css({
  '&:disabled, &[aria-disabled="true"]': { color: palette.gray.light1 },
  '&:hover:not(:disabled):not([aria-disabled="true"])': {
    backgroundColor: palette.gray.dark2,
    borderColor: 'transparent',
  },
});

const dimFindStyles = css({
  '&:disabled, &[aria-disabled="true"]': {
    backgroundColor: palette.green.light3,
    borderColor: palette.green.light2,
    color: palette.green.dark2,
  },
});

const darkDimFindStyles = css({
  '&:disabled, &[aria-disabled="true"]': {
    backgroundColor: palette.green.dark3,
    borderColor: palette.green.dark2,
    color: palette.green.light2,
  },
});

const compactQueryBarStyles = css({ paddingBlock: spacing[100] });
const compactFirstRowStyles = css({
  minHeight: 28,
  flexWrap: 'wrap',
});
const appliedOptionsStyles = css({
  alignSelf: 'center',
  fontSize: 12,
  whiteSpace: 'nowrap',
});

const queryBarFormDarkStyles = css({
  background: palette.black,
  borderColor: palette.gray.dark2,
});

const queryBarFirstRowStyles = css({
  display: 'flex',
  // NOTE: To keep the elements in the query bar from re-positioning
  // vertically when the filter input is multi-line we use
  // `flex-start` here. It is more brittle as it does require the other elements
  // to account for their height individually.
  alignItems: 'flex-start',
  gap: spacing[200],
});

const filterContainerStyles = css({
  display: 'flex',
  position: 'relative',
  flex: '1 1 0',
  minWidth: 0,
  alignItems: 'flex-start',
  gap: spacing[200],
});

const filterEditorStyles = css({
  flex: 1,
  minWidth: 0,
});

const aiEntryContainerStyles = css({
  display: 'flex',
  alignItems: 'center',
  height: spacing[600] + spacing[100],
});

const queryOptionsContainerStyles = css({
  display: 'flex',
  flexDirection: 'column',
  marginTop: spacing[200],
  padding: `0 ${spacing[200]}px`,
  gap: spacing[200],
});

const QueryOptionsToggle = connect(
  ({ queryBar }: RootState) => ({ expanded: queryBar.expanded }),
  { onToggleOptions: toggleQueryOptions }
)(function QueryOptionsToggle({
  expanded,
  onToggleOptions,
}: {
  expanded: boolean;
  onToggleOptions: () => void;
}) {
  const darkMode = useDarkMode();
  return (
    <Button
      type="button"
      size="small"
      className={cx(
        quietQueryActionStyles,
        darkMode && darkQuietQueryActionStyles
      )}
      aria-controls="additional-query-options-container"
      aria-label={expanded ? 'Fewer Options' : 'More Options'}
      aria-expanded={expanded}
      data-testid="query-bar-options-toggle"
      rightGlyph={<Icon glyph={expanded ? 'CaretDown' : 'CaretRight'} />}
      onClick={onToggleOptions}
    >
      Options
    </Button>
  );
});

type FocusField =
  'filter' | 'project' | 'sort' | 'collation' | 'skip' | 'limit';
type QueryCommands = Partial<
  Record<
    FocusField | 'find' | 'reset' | 'explain' | 'options' | 'elsewhere',
    () => void
  >
>;
type QueryBarProps = {
  commandsRef?: React.Ref<QueryCommands>;
  onToggleOptions: (force?: boolean) => void;
  buttonLabel?: string;
  onApply: (undoConversion?: boolean) => Promise<void>;
  onReset: () => void;
  /** Runs or drops an action that replaces the results */
  guard?: (run: () => void) => void;
  onOpenExportToLanguage: () => void;
  onOpenElsewhere: () => void;
  queryOptionsLayout?: (QueryOption | QueryOption[])[];
  resultId?: string | number;
  /**
   * For testing purposes only, allows to track whether or not apply button was
   * clicked or not
   */
  applyId: number;
  filterHasContent: boolean;
  showExplainButton?: boolean;
  compact?: boolean;
  appliedOptions?: string;
  expanded: boolean;
  placeholders?: Record<QueryProperty, string>;
  onExplain?: () => void;
  onExplainRawOutput?: () => void;
  onExplainInterpret?: () => void;
  isAIInputVisible?: boolean;
  isAIFetching?: boolean;
  isInterpretLoading?: boolean;
  onShowAIInputClick: () => void;
  onHideAIInputClick: () => void;
  source: string;
};

const defaultQueryOptionsLayout: (QueryOption | QueryOption[])[] = [
  'project',
  ['sort', 'maxTimeMS'],
  ['collation', 'skip', 'limit'],
  'hint',
];

function SyncAssistantQuery() {
  const query = useQueryBarQuery();
  useSyncAssistantGlobalState('currentQuery', toJSString(query) || null);

  return null;
}

type QueryActionsProps = Pick<
  QueryBarProps,
  | 'commandsRef'
  | 'onToggleOptions'
  | 'buttonLabel'
  | 'showExplainButton'
  | 'onExplain'
  | 'onExplainRawOutput'
  | 'onExplainInterpret'
  | 'onOpenElsewhere'
  | 'isAIFetching'
  | 'isInterpretLoading'
> & {
  focus: (field: FocusField) => void;
  onApply: () => void;
  onFormSubmit: (evt: React.FormEvent) => void;
  handleReset: () => void;
  valid: boolean;
  queryChanged: boolean;
};

function QueryActions({
  commandsRef,
  onToggleOptions,
  buttonLabel,
  showExplainButton,
  onExplain,
  onExplainRawOutput,
  onExplainInterpret,
  onOpenElsewhere,
  isAIFetching,
  isInterpretLoading,
  focus,
  onApply,
  onFormSubmit,
  handleReset,
  valid: isQueryValid,
  queryChanged,
}: QueryActionsProps) {
  const darkMode = useDarkMode();
  const quietAction = cx(
    quietQueryActionStyles,
    darkMode && darkQuietQueryActionStyles
  );
  const {
    enableSearchActivationProgramP2,
    isSearchActivationProgramP2Loading,
  } = useSearchActivationProgramP2({ trackIsInSample: true });
  const { getIsAssistantEnabled } = useAssistantActions();
  const isAssistantEnabled = getIsAssistantEnabled();

  const explainActions = useMemo(
    (): MenuAction<ExplainMode>[] => [
      ...(process.env.COMPASS_DISABLE_AI === '1'
        ? []
        : ([
            {
              action: 'interpret',
              label: 'Interpret',
              icon: isInterpretLoading ? (
                <SpinLoader title="Loading interpret" />
              ) : (
                'Sparkle'
              ),
              isDisabled: !isAssistantEnabled || isInterpretLoading,
              disabledDescription: isInterpretLoading
                ? 'Interpret in progress'
                : !isAssistantEnabled
                  ? 'Assistant is not available'
                  : undefined,
            },
          ] satisfies MenuAction<ExplainMode>[])),
      {
        action: 'visual-tree',
        label: 'Visual tree',
        icon: 'Diagram',
      },
      {
        action: 'raw-output',
        label: 'Raw output',
        icon: 'CurlyBraces',
      },
    ],
    [isAssistantEnabled, isInterpretLoading]
  );

  const onExplainAction = useCallback(
    (action: ExplainMode) => {
      if (action === 'interpret') {
        onExplainInterpret?.();
      } else if (action === 'visual-tree') {
        onExplain?.();
      } else {
        onExplainRawOutput?.();
      }
    },
    [onExplain, onExplainRawOutput, onExplainInterpret]
  );

  useImperativeHandle(commandsRef, (): QueryCommands => {
    const actions: QueryCommands = { options: () => onToggleOptions() };
    if (isAIFetching) return actions;
    return {
      ...actions,
      filter: () => focus('filter'),
      project: () => focus('project'),
      sort: () => focus('sort'),
      collation: () => focus('collation'),
      skip: () => focus('skip'),
      limit: () => focus('limit'),
      find: isQueryValid ? onApply : undefined,
      elsewhere: isQueryValid ? onOpenElsewhere : undefined,
      reset: queryChanged ? handleReset : undefined,
      explain:
        showExplainButton && isQueryValid && !isSearchActivationProgramP2Loading
          ? onExplain
          : undefined,
    };
  });

  return (
    <>
      {showExplainButton &&
        (isSearchActivationProgramP2Loading ? (
          <Button
            aria-label="Explain query"
            title="View the execution plan for the current query"
            data-testid="query-bar-explain-button-loading"
            className={quietAction}
            disabled
            size="small"
            type="button"
            leftGlyph={<SpinLoader />}
          >
            Explain
          </Button>
        ) : enableSearchActivationProgramP2 ? (
          <DropdownMenuButton
            data-testid="query-bar-explain-dropdown-button"
            buttonText="Explain"
            buttonProps={{
              size: 'small',
              className: quietAction,
              disabled: !isQueryValid || isAIFetching,
              leftGlyph: isInterpretLoading ? <SpinLoader /> : undefined,
            }}
            actions={explainActions}
            onAction={onExplainAction}
            hideOnNarrow={false}
          />
        ) : (
          <Button
            aria-label="Explain query"
            title="View the execution plan for the current query"
            data-testid="query-bar-explain-button"
            className={quietAction}
            onClick={onExplain}
            disabled={!isQueryValid || isAIFetching}
            size="small"
            type="button"
          >
            Explain
          </Button>
        ))}
      <Button
        aria-label="Reset query"
        data-testid="query-bar-reset-filter-button"
        className={quietAction}
        onClick={() => void handleReset()}
        disabled={!queryChanged || isAIFetching}
        size="small"
        type="button"
      >
        Reset
      </Button>
      <Button
        data-testid="query-bar-apply-filter-button"
        className={cx(dimFindStyles, darkMode && darkDimFindStyles)}
        disabled={!isQueryValid || isAIFetching}
        variant="primary"
        size="small"
        type="submit"
        onClick={onFormSubmit}
      >
        {buttonLabel}
      </Button>
    </>
  );
}

// Pending validation changes button and palette availability on each edit.
const ConnectedQueryActions = connect(({ queryBar }: RootState) => ({
  queryChanged: !queryBar.conditions && !isEqualDefaultQuery(queryBar.fields),
  valid: isQueryValid(queryBar.fields) && !hasPendingFieldValidation(queryBar),
}))(QueryActions);

const runNow = (run: () => void) => run();

export const QueryBar: React.FunctionComponent<QueryBarProps> = ({
  commandsRef,
  onToggleOptions,
  buttonLabel = 'Apply',
  onApply,
  onReset,
  guard = runNow,
  queryOptionsLayout = defaultQueryOptionsLayout,
  resultId,
  applyId,
  filterHasContent,
  showExplainButton = false,
  compact = false,
  appliedOptions = '',
  expanded: isQueryOptionsExpanded,
  placeholders,
  onExplain,
  onExplainRawOutput,
  onExplainInterpret,
  onOpenElsewhere,
  isAIInputVisible = false,
  isAIFetching = false,
  isInterpretLoading = false,
  onShowAIInputClick,
  onHideAIInputClick,
  source,
}) => {
  const darkMode = useDarkMode();
  const isAIFeatureEnabled = useIsAIFeatureEnabled();
  const track = useTelemetry();
  const apply = useCallback(
    () => guard(() => void onApply()),
    [guard, onApply]
  );
  const undoFilterConversion = useCallback(
    () => guard(() => void onApply(true)),
    [guard, onApply]
  );
  const onFormSubmit = useCallback(
    (evt: React.FormEvent) => {
      evt.preventDefault();
      apply();
    },
    [apply]
  );

  const filterQueryOptionId = 'query-bar-option-input-filter';

  const filterPlaceholder = useMemo(() => {
    return isAIFeatureEnabled && !isAIInputVisible
      ? createAIPlaceholderHTMLPlaceholder({
          onClickAI: () => {
            onShowAIInputClick();
          },
          darkMode,
          placeholderText: OPTION_DEFINITION.filter.placeholder,
          track,
        })
      : placeholders?.filter;
  }, [
    isAIFeatureEnabled,
    isAIInputVisible,
    darkMode,
    placeholders?.filter,
    onShowAIInputClick,
    track,
  ]);

  const showAIEntryButton = useMemo(() => {
    if (isAIInputVisible || !isAIFeatureEnabled) {
      return false;
    }

    // See if there is content in the filter.
    return filterHasContent;
  }, [isAIFeatureEnabled, isAIInputVisible, filterHasContent]);

  const favoriteQueryStorageAvailable = !!useFavoriteQueryStorageAccess();
  const recentQueryStorageAvailable = !!useRecentQueryStorageAccess();
  const isMyQueriesEnabled = usePreference('enableMyQueries');
  const enableSavedAggregationsQueries =
    favoriteQueryStorageAvailable &&
    recentQueryStorageAvailable &&
    isMyQueriesEnabled;

  const connectionInfoRef = useConnectionInfoRef();
  const handleReset = useCallback(() => {
    guard(() => {
      track('Query Reset Clicked', { source }, connectionInfoRef.current);
      onReset();
    });
  }, [connectionInfoRef, guard, onReset, source, track]);

  const form = useRef<HTMLFormElement>(null);
  const pendingFocus = useRef<FocusField | null>(null);
  function focusField(field: FocusField) {
    // Both panes can have the same field IDs. Scope focus to this form.
    const input = form.current?.querySelector<HTMLElement>(
      `[id="query-bar-option-input-${field}"]`
    );
    (
      input?.querySelector<HTMLElement>('[contenteditable="true"]') ?? input
    )?.focus();
  }
  useLayoutEffect(() => {
    if (isQueryOptionsExpanded && pendingFocus.current) {
      focusField(pendingFocus.current);
      pendingFocus.current = null;
    }
  }, [isQueryOptionsExpanded]);
  function focus(field: FocusField) {
    if (field === 'filter' || isQueryOptionsExpanded) focusField(field);
    else {
      pendingFocus.current = field;
      onToggleOptions(true);
    }
  }

  return (
    <form
      ref={form}
      className={cx(
        queryBarFormStyles,
        darkMode && queryBarFormDarkStyles,
        compact && compactQueryBarStyles
      )}
      data-testid="query-bar"
      onSubmit={(e) => void onFormSubmit(e)}
      noValidate
      data-result-id={resultId}
      data-apply-id={applyId}
    >
      <SyncAssistantQuery />
      {isAIFeatureEnabled && (
        <QueryAI
          onClose={() => {
            onHideAIInputClick?.();
          }}
          show={isAIInputVisible}
        />
      )}
      <div
        className={cx(queryBarFirstRowStyles, compact && compactFirstRowStyles)}
      >
        {enableSavedAggregationsQueries && <QueryHistoryButtonPopover />}
        <div className={filterContainerStyles}>
          <div className={filterEditorStyles}>
            <QueryOptionComponent
              name="filter"
              documentsFilter={source === 'crud'}
              onUndoFilterConversion={undoFilterConversion}
              id={filterQueryOptionId}
              onApply={apply}
              placeholder={filterPlaceholder}
              disabled={isAIFetching}
            />
          </div>
          {showAIEntryButton && (
            <div className={aiEntryContainerStyles}>
              <AIExperienceEntry
                data-testid="ai-experience-query-entry-button"
                onClick={onShowAIInputClick}
                type="query"
              />
            </div>
          )}
        </div>
        {compact && !isQueryOptionsExpanded && appliedOptions && (
          <span
            className={appliedOptionsStyles}
            data-testid="applied-query-options"
          >
            Applied {appliedOptions}
          </span>
        )}
        <ConnectedQueryActions
          commandsRef={commandsRef}
          focus={focus}
          onToggleOptions={onToggleOptions}
          onApply={apply}
          onFormSubmit={onFormSubmit}
          handleReset={handleReset}
          buttonLabel={buttonLabel}
          showExplainButton={showExplainButton}
          onExplain={onExplain}
          onExplainRawOutput={onExplainRawOutput}
          onExplainInterpret={onExplainInterpret}
          onOpenElsewhere={onOpenElsewhere}
          isAIFetching={isAIFetching}
          isInterpretLoading={isInterpretLoading}
        />
        {queryOptionsLayout && queryOptionsLayout.length > 0 && (
          <div>
            <QueryOptionsToggle />
          </div>
        )}
      </div>
      {source === 'crud' && <FilterConditions />}
      {isQueryOptionsExpanded &&
        queryOptionsLayout &&
        queryOptionsLayout.length > 0 && (
          <div
            className={queryOptionsContainerStyles}
            id="additional-query-options-container"
          >
            {queryOptionsLayout.map((queryOptionRowLayout, rowIndex) => (
              <QueryBarRow
                queryOptionsLayout={queryOptionRowLayout}
                key={`query-bar-row-${rowIndex}`}
                onApply={apply}
                disabled={isAIFetching}
                placeholders={placeholders}
              />
            ))}
          </div>
        )}
    </form>
  );
};

type OwnProps = {
  onApply?(query: unknown): void;
  onReset?(query: unknown): void;
  guard?(run: () => void): void;
  source: string;
  compact?: boolean;
};

export default connect(
  ({ queryBar, aiQuery }: RootState, { compact, source }: OwnProps) => {
    const { expanded, fields, applyId, isInterpretLoading, lastAppliedQuery } =
      queryBar;
    const applied = compact ? lastAppliedQuery.query[source] : null;
    const appliedOptions =
      applied &&
      [
        applied.project &&
          Object.keys(applied.project).length > 0 &&
          'projection',
        applied.sort && Object.keys(applied.sort).length > 0 && 'sort',
        applied.limit && `limit ${applied.limit}`,
        applied.skip && `skip ${applied.skip}`,
        applied.collation &&
          Object.keys(applied.collation).length > 0 &&
          'collation',
        applied.hint && 'hint',
        applied.maxTimeMS &&
          applied.maxTimeMS !== DEFAULT_QUERY_VALUES.maxTimeMS &&
          `maxTimeMS ${applied.maxTimeMS}`,
      ]
        .filter(Boolean)
        .join(', ');

    return {
      appliedOptions: appliedOptions || undefined,
      expanded: expanded,
      filterHasContent: fields.filter.string !== '',
      applyId: applyId,
      isAIInputVisible: aiQuery.isInputVisible,
      isAIFetching: aiQuery.status === 'fetching',
      isInterpretLoading,
    };
  },
  (dispatch: QueryBarThunkDispatch, ownProps: OwnProps) => {
    return {
      onToggleOptions: (force?: boolean) => dispatch(toggleQueryOptions(force)),
      onExplain: () => {
        dispatch(explainQuery());
      },
      onExplainRawOutput: () => {
        dispatch(explainQueryRawOutput());
      },
      onExplainInterpret: () => {
        dispatch(explainQueryInterpret());
      },
      onOpenExportToLanguage: () => {
        dispatch(openExportToLanguage());
      },
      onOpenElsewhere: () => {
        dispatch(openQueryElsewhere());
      },
      onApply: async (undoConversion?: boolean) => {
        const applied = await dispatch(
          applyQuery(ownProps.source, undoConversion)
        );
        if (applied === false) {
          return;
        }
        ownProps.onApply?.(applied);
      },
      onReset: () => {
        const reset = dispatch(resetQuery(ownProps.source));
        if (reset === false) {
          return;
        }
        ownProps.onReset?.(reset);
      },
      onShowAIInputClick: () => {
        void dispatch(showInput());
      },
      onHideAIInputClick: () => {
        dispatch(hideInput());
      },
    };
  }
)(QueryBar);
