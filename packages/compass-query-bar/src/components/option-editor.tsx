import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  css,
  cx,
  useFocusRing,
  useCurrentValueRef,
  palette,
  spacing,
  rafraf,
  useDarkMode,
  DocumentList,
  Link,
} from '@mongodb-js/compass-components';
import type {
  Command,
  EditorRef,
  EditorView,
  FieldValueCompletions,
  FilterValueCompletions,
  SavedQuery,
} from '@mongodb-js/compass-editor';
import {
  CodemirrorInlineEditor as InlineEditor,
  createQueryWithHistoryAutocompleter,
  useSafeIntegerLinter,
  getQuerySyntaxError,
  highlightQueryError,
  listenForCompletionMenu,
  replaceQueryText,
  undoQueryText,
  acceptCompletion,
  completionStatus,
} from '@mongodb-js/compass-editor';
import {
  BUILTIN_DATE_SHORTCUTS,
  usePreference,
  usePreferencesContext,
  formatDateRange,
  resolveDateRange,
} from '@mongodb-js/compass-preferences-model/provider';
import {
  useAutocompleteFields,
  useFieldsSchema,
} from '@mongodb-js/compass-field-store';
import type {
  FavoriteQuery,
  RecentQuery,
} from '@mongodb-js/my-queries-storage';
import { useConnectionInfo } from '@mongodb-js/compass-connections/provider';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import { connect } from '../stores/context';
import type { IdList } from '../query/leniently-fix-query';
import {
  ID_LIST_TOO_LARGE,
  INVALID_ID_UNICODE,
  exceedsIdListSize,
  lenientlyFixQuery,
  parseIdList,
} from '../query/leniently-fix-query';
import type {
  PageValueSource,
  QueryBarThunkAction,
  RootState,
} from '../stores/query-bar-store';
import {
  type AppliedFilter,
  applyFilterChange,
  applyFromHistory,
  openDateShortcutSettings,
} from '../stores/query-bar-reducer';
import type { ChangeFilterEvent } from '../modules/change-filter';
import { getQueryAttributes } from '../utils';
import type { BaseQuery, QueryProperty } from '../constants/query-properties';
import { QUERY_PROPERTIES } from '../constants/query-properties';
import { mapQueryToFormFields } from '../utils/query';
import { DEFAULT_FIELD_VALUES } from '../constants/query-bar-store';
import type { FilterDiagnostic } from '../utils/validate-query';
import type { QueryOptionOfTypeDocument } from '../constants/query-option-definition';
import { FilterConversionNotice } from './filter-conversion-notice';

type AutoCompleteQuery<T extends { _lastExecuted: Date }> = Partial<T> & {
  _lastExecuted: Date;
};
type AutoCompleteRecentQuery = AutoCompleteQuery<RecentQuery>;
type AutoCompleteFavoriteQuery = AutoCompleteQuery<FavoriteQuery>;

const filterEditorStackStyles = css({
  width: '100%',
  minWidth: 0,
});

const filterNoticeStyles = css({
  fontSize: 12.5,
  lineHeight: '16px',
  marginTop: 4,
  paddingInlineStart: 'var(--filter-text-offset, 25px)',
  overflowWrap: 'anywhere',
  '& button': {
    display: 'inline',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    verticalAlign: 'baseline',
    padding: 0,
  },
});

const filterErrorLineStyles = css({
  display: 'flex',
  gap: spacing[200],
  alignItems: 'baseline',
  minHeight: 16,
  color: palette.red.dark2,
  '& > button': { flexShrink: 0, whiteSpace: 'nowrap' },
});

const darkFilterErrorLineStyles = css({ color: palette.red.light1 });
const filterErrorMessageStyles = css({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
});

const filterErrorMarkStyles = css({
  '& .cm-query-error-range': {
    textDecoration: 'underline wavy currentColor',
  },
  '& .cm-query-error-caret': {
    borderLeft: '2px solid currentColor',
  },
});

const editorContainerStyles = css({
  position: 'relative',
  display: 'flex',
  width: '100%',
  minWidth: spacing[7],
  // To match codemirror editor with leafygreen inputs.
  paddingTop: 1,
  paddingBottom: 1,
  paddingLeft: 4,
  paddingRight: 0,
  border: '1px solid transparent',
  borderRadius: spacing[100],
  overflow: 'visible',
});

const editorDropTargetStyles = css({
  borderColor: palette.green.base,
  backgroundColor: palette.green.light3,
});

const editorDropTargetDarkModeStyles = css({
  borderColor: palette.green.base,
  backgroundColor: palette.green.dark3,
});

const editorWithErrorStyles = css({
  '&:after': {
    position: 'absolute',
    top: -1,
    left: -1,
    right: -1,
    bottom: -1,
    zIndex: 2,
    borderRadius: spacing[100],
    border: `1px solid ${palette.red.base}`,
    pointerEvents: 'none',
  },
  '&:focus-within': {
    borderColor: palette.gray.base,
  },
});

// For querybar we want tooltip to be more like LG popover
const getDiagnosticActionTooltipTheme = (darkMode?: boolean) => ({
  spec: {
    '& .cm-tooltip.cm-tooltip-lint': {
      borderRadius: `${spacing[300]}px`,
      boxShadow: darkMode
        ? `0 ${spacing[100]}px ${spacing[300]}px rgba(0, 0, 0, 0.5)`
        : `0 ${spacing[100]}px ${spacing[300]}px rgba(0, 0, 0, 0.15)`,
      overflow: 'hidden',
    },
    '& .cm-diagnostic': {
      padding: `${spacing[200]}px ${spacing[300]}px`,
      marginLeft: 0,
      borderLeft: 'none',
      display: 'flex',
      gap: `${spacing[200]}px`,
      alignItems: 'center',
    },
    '& .cm-diagnosticAction': {
      padding: `0 ${spacing[150]}px`,
      fontWeight: 500,
      lineHeight: '20px',
      color: darkMode ? palette.gray.light2 : palette.gray.dark2,
      backgroundColor: darkMode ? palette.gray.dark2 : palette.white,
      textDecoration: 'none',
      border: `1px solid ${palette.gray.base}`,
      borderRadius: `${spacing[150]}px`,
      cursor: 'pointer',
      transition: 'all 150ms ease-in-out',
    },
    '& .cm-diagnosticAction:hover': {
      backgroundColor: darkMode ? palette.gray.dark1 : palette.gray.light2,
      borderColor: darkMode ? palette.gray.base : palette.gray.dark1,
      boxShadow: darkMode
        ? `0 0 0 ${spacing[100]}px ${palette.gray.dark2}`
        : `0 0 0 ${spacing[100]}px ${palette.gray.light2}`,
    },
    '& .cm-diagnosticAction:focus-visible': {
      outline: 'none',
      boxShadow: `0 0 0 ${spacing[100]}px ${
        darkMode ? palette.blue.light1 : palette.blue.base
      }`,
    },
  },
  options: { dark: darkMode },
});

export function useQueryEditOnBlur(
  value: string | undefined,
  onEdit?: () => void
) {
  const previous = useRef(value);
  const valueRef = useCurrentValueRef(value);
  return useCallback(() => {
    if (
      valueRef.current &&
      valueRef.current !== previous.current &&
      (previous.current || valueRef.current !== '{}')
    ) {
      onEdit?.();
      previous.current = valueRef.current;
    }
  }, [valueRef, onEdit]);
}

type OptionInputProps = Omit<
  React.ComponentPropsWithoutRef<typeof InlineEditor>,
  'initialText' | 'text' | 'onBlur'
> & {
  editorRef: React.Ref<EditorRef>;
  optionName: QueryOptionOfTypeDocument;
  text: string;
  onEdit?: () => void;
  onBlur?: () => void;
};

function OptionInput({
  editorRef,
  optionName: _optionName,
  text,
  onEdit,
  onBlur,
  ...props
}: OptionInputProps) {
  const trackEdit = useQueryEditOnBlur(text, onEdit);
  return (
    <InlineEditor
      {...props}
      ref={editorRef}
      text={text}
      onBlur={onBlur ?? trackEdit}
    />
  );
}

// Subscribe at the text boundary so keystrokes don't rebuild the option and
// its completion, history and drag/drop UI.
const ConnectedOptionInput = connect(
  (
    { queryBar }: RootState,
    { optionName }: Pick<OptionInputProps, 'optionName'>
  ) => ({
    text: queryBar.fields[optionName].string,
  }),
  {}
)(OptionInput);

type OptionEditorProps = {
  Input?: React.ComponentType<OptionInputProps>;
  onEdit?: () => void;
  optionName: QueryOptionOfTypeDocument;
  namespace: string;
  id?: string;
  hasError?: boolean;
  filterDiagnostic?: FilterDiagnostic;
  conversion?: AppliedFilter;
  onUndoFilterConversion?: () => void;
  diagnosticText?: string;
  documentsFilter?: boolean;
  filterLocked?: boolean;
  getPageValueSource?: () => PageValueSource | undefined;
  onManageDateShortcuts?: () => void;
  /**
   * When `true` will insert an empty document in the input on focus and put
   * cursor in the middle of the inserted string. Default is `true`
   */
  insertEmptyDocOnFocus?: boolean;
  onChange: (value: string) => void;
  onUnsafeInteger: () => void;
  onApply?(): void;
  onBlur?(): void;
  placeholder?: string | (() => HTMLElement);
  serverVersion?: string;
  value?: string;
  ['data-testid']?: string;
  disabled?: boolean;
  recentQueries: AutoCompleteRecentQuery[];
  favoriteQueries: AutoCompleteFavoriteQuery[];
  onApplyQuery: (
    query: BaseQuery,
    fieldsToPreserve: QueryProperty[],
    canUse?: () => Promise<boolean>
  ) => void;
  /**
   * Applies a change to the filter. Used when a field is dropped onto the
   * editor; not needed when the editor is rendered for another query option.
   */
  onFilterChange?: (event: ChangeFilterEvent) => void;
};

function useCommittedCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result
): (...args: Args) => Result {
  const callbackRef = useRef(callback);
  React.useLayoutEffect(() => {
    callbackRef.current = callback;
  }, [callback]);
  return useCallback(
    (...args: Args) => callbackRef.current(...args),
    [callbackRef]
  );
}

export const OptionEditor: React.FunctionComponent<OptionEditorProps> = ({
  Input = OptionInput,
  onEdit,
  optionName,
  namespace,
  id,
  hasError = false,
  filterDiagnostic,
  conversion,
  onUndoFilterConversion,
  filterLocked = false,
  getPageValueSource,
  diagnosticText,
  documentsFilter = false,
  onManageDateShortcuts,
  insertEmptyDocOnFocus = true,
  onChange,
  onApply,
  onBlur,
  placeholder,
  serverVersion = '3.6.0',
  value = '',
  'data-testid': dataTestId,
  disabled: inputDisabled = false,
  recentQueries,
  favoriteQueries,
  onApplyQuery,
  onUnsafeInteger,
  onFilterChange,
}) => {
  const disabled = inputDisabled || filterLocked;
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorRef>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  const focusRingProps = useFocusRing({
    outer: true,
    focusWithin: true,
    hover: true,
  });

  const darkMode = useDarkMode();

  const onApplyRef = useRef(onApply);
  React.useLayoutEffect(() => {
    onApplyRef.current = onApply;
  }, [onApply]);

  const { id: connectionId } = useConnectionInfo();
  const scope = useMemo(
    () => ({ connectionId, namespace, documentsFilter, disabled }),
    [connectionId, namespace, documentsFilter, disabled]
  );
  const scopeRef = useCurrentValueRef(scope);
  const [pasteAttempt, setPasteNotice] = useState<{
    scope: typeof scope;
    message?: string;
    action?: { label: string; run: () => void };
  }>();
  const [dateAttempt, setDateNotice] = useState<{
    scope: typeof scope;
    message: string;
  }>();
  const pasteNotice = pasteAttempt?.scope === scope ? pasteAttempt : undefined;
  const dateNotice =
    dateAttempt?.scope === scope ? dateAttempt.message : undefined;
  const clearPasteNotice = () => setPasteNotice(undefined);
  const pageRequest = useRef<AbortController>();
  const pageValues = useRef<{
    source: PageValueSource;
    generation: string | number;
    field: string;
    values: readonly (string | number | boolean)[];
  }>();
  const [pageMessage, setPageMessage] = useState('');
  const clearPageValues = useCallback(() => {
    pageRequest.current?.abort();
    pageValues.current = undefined;
    setPageMessage('');
  }, []);
  useEffect(() => clearPageValues, [scope, clearPageValues]);

  const [diagnosticShown, setDiagnosticShown] = useState(false);
  const [reserveDiagnostic, setReserveDiagnostic] = useState(false);
  const [completionVisible, setCompletionVisible] = useState(false);
  const showDiagnosticOnValidation = useRef(false);
  const completionListener = useMemo(
    () => [listenForCompletionMenu(setCompletionVisible)],
    []
  );
  const revealDiagnostic = useCommittedCallback(() => {
    showDiagnosticOnValidation.current = true;
    if (filterDiagnostic) {
      setDiagnosticShown(true);
      setReserveDiagnostic(true);
    }
  });
  useEffect(() => {
    if (!filterDiagnostic && hasError) return;
    const timer = setTimeout(
      () => {
        if (filterDiagnostic) revealDiagnostic();
        else setReserveDiagnostic(false);
      },
      filterDiagnostic && !showDiagnosticOnValidation.current ? 800 : 0
    );
    return () => clearTimeout(timer);
  }, [diagnosticText, filterDiagnostic, hasError, revealDiagnostic]);

  const commands = useMemo<Command[]>(() => {
    return [
      {
        key: 'Escape',
        run: () => {
          setPasteNotice(undefined);
          clearPageValues();
          return false;
        },
      },
      {
        key: 'Enter',
        run(view) {
          if (
            completionStatus(view.state) === 'active' &&
            acceptCompletion(view)
          ) {
            return true;
          }
          revealDiagnostic();
          onApplyRef.current?.();
          return true;
        },
        preventDefault: true,
      },
    ];
  }, [clearPageValues, revealDiagnostic]);

  const schemaFields = useAutocompleteFields(namespace);
  const maxTimeMSPreference = usePreference('maxTimeMS');

  const { fieldValues, queryHistory } = usePreferencesContext();
  const enableFieldValueFile = usePreference('enableFieldValueFile');
  const fieldValueCompletions = useMemo<
    FieldValueCompletions | undefined
  >(() => {
    const separator = namespace.indexOf('.');
    if (
      !documentsFilter ||
      disabled ||
      separator < 1 ||
      separator === namespace.length - 1
    )
      return;

    const fieldScope = {
      connectionId,
      database: namespace.slice(0, separator),
      collection: namespace.slice(separator + 1),
    };
    const fileSection = { name: 'Field values' };
    const pageSection = { name: 'On this page' };
    const bytes = new TextEncoder();
    return async (context, field, prefix, quoted) => {
      const file =
        enableFieldValueFile && fieldValues
          ? await fieldValues.getValues(fieldScope, field)
          : [];
      if (context.aborted || scopeRef.current !== scope) return [];

      const source = /password|secret|token|credential|key/i.test(field)
        ? undefined
        : getPageValueSource?.();
      const generation = source?.getGeneration();
      const cached = pageValues.current;
      const page =
        cached &&
        cached.source === source &&
        cached.field === field &&
        cached.generation === generation
          ? cached.values
          : undefined;
      if (cached && !page) pageValues.current = undefined;
      const match = prefix.toLowerCase();
      const isMatch = (value: string | number | boolean) =>
        (!quoted || typeof value === 'string') &&
        String(value).toLowerCase().startsWith(match);
      const values = file.filter(isMatch).slice(0, 20);
      const onPage = (page ?? []).filter(
        (value) => !values.includes(value) && isMatch(value)
      );
      const options: Awaited<ReturnType<FieldValueCompletions>> = [
        ...values,
        ...onPage,
      ]
        .slice(0, 20)
        .map((value, index) => {
          const literal = JSON.stringify(value).replace(
            /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,
            (character) =>
              `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
          );
          return {
            label: literal,
            detail: typeof value,
            section: index < values.length ? fileSection : pageSection,
            apply(view, _completion, from, to) {
              if (
                view === editorRef.current?.editor &&
                !view.state.readOnly &&
                scopeRef.current === scope &&
                view.state.doc === context.state.doc &&
                (index < values.length ||
                  (generation === source?.getGeneration() &&
                    getPageValueSource?.() === source))
              ) {
                replaceQueryText(view, from, to, literal, 'input.complete');
              }
            },
          };
        });

      if (source && generation !== undefined && !page) {
        options.push({
          label: 'Show page values',
          section: pageSection,
          apply(view) {
            if (
              view.state.readOnly ||
              scopeRef.current !== scope ||
              view.state.doc !== context.state.doc ||
              source.getGeneration() !== generation
            )
              return;
            pageRequest.current?.abort();
            const controller = new AbortController();
            pageRequest.current = controller;
            const current = () =>
              !controller.signal.aborted &&
              editorRef.current?.editor === view &&
              scopeRef.current === scope &&
              view.state.doc === context.state.doc &&
              view.state.selection.eq(context.state.selection) &&
              source.getGeneration() === generation &&
              getPageValueSource?.() === source;
            setPageMessage('Reading page values…');
            void source.read(field, controller.signal).then(
              (values) => {
                if (!current()) {
                  if (
                    pageRequest.current === controller &&
                    !controller.signal.aborted
                  )
                    setPageMessage('');
                  return;
                }
                const allowed = values
                  .slice(0, 100)
                  .filter((value) =>
                    typeof value === 'string'
                      ? bytes.encode(value).length <= 128
                      : typeof value === 'number'
                        ? Number.isSafeInteger(value)
                        : typeof value === 'boolean'
                  );
                pageValues.current = {
                  source,
                  field,
                  generation,
                  values: [...new Set(allowed)].slice(0, 20),
                };
                setPageMessage(allowed.length ? '' : 'No values on this page.');
                if (allowed.length) editorRef.current?.startCompletion();
              },
              () => {
                if (
                  pageRequest.current === controller &&
                  !controller.signal.aborted
                ) {
                  setPageMessage(
                    current() ? 'Could not read page values.' : ''
                  );
                }
              }
            );
          },
        });
      }
      return options;
    };
  }, [
    connectionId,
    disabled,
    documentsFilter,
    enableFieldValueFile,
    fieldValues,
    getPageValueSource,
    namespace,
    scope,
    scopeRef,
  ]);

  const fields = useFieldsSchema(namespace);
  const timezone = usePreference('timezone');
  const shortcuts = usePreference('dateShortcuts');
  const filterValueCompletions = useMemo<
    FilterValueCompletions | undefined
  >(() => {
    if (!documentsFilter || disabled) return;
    const section = { name: `Dates · ${timezone}` };
    return (context, field) => {
      const fieldType = Object.hasOwn(fields, field)
        ? fields[field].type
        : undefined;
      const isDate = [fieldType].flat(2).includes('Date');
      if (field !== '_id' && !isDate && (!context.explicit || fieldType))
        return [];

      return [
        ...[...BUILTIN_DATE_SHORTCUTS, ...(shortcuts?.items ?? [])].map(
          (shortcut) => ({
            label: shortcut.name,
            detail:
              shortcut.unit === 'day' && shortcut.start <= 0 && shortcut.end > 0
                ? 'Includes today'
                : undefined,
            section,
            apply(
              view: EditorView,
              _completion: unknown,
              from: number,
              to: number
            ) {
              if (
                view !== editorRef.current?.editor ||
                view.state.readOnly ||
                scopeRef.current !== scope ||
                view.state.doc !== context.state.doc
              )
                return;
              const range = resolveDateRange(shortcut, timezone, new Date());
              if (!range) {
                setDateNotice({
                  scope,
                  message: 'Cannot resolve this date range.',
                });
                return;
              }
              const value = `{ $gte: ISODate("${range.from.toISOString()}"), $lt: ISODate("${range.to.toISOString()}") }`;
              replaceQueryText(view, from, to, value, 'input.complete');
              setDateNotice({
                scope,
                message: formatDateRange(range, timezone),
              });
            },
          })
        ),
        ...(onManageDateShortcuts
          ? [
              {
                section,
                label: 'Manage shortcuts…',
                apply(view: EditorView) {
                  if (
                    view === editorRef.current?.editor &&
                    scopeRef.current === scope &&
                    view.state.doc === context.state.doc
                  ) {
                    onManageDateShortcuts();
                  }
                },
              },
            ]
          : []),
      ];
    };
  }, [
    disabled,
    documentsFilter,
    fields,
    onManageDateShortcuts,
    shortcuts,
    scope,
    scopeRef,
    timezone,
  ]);

  const savedQueries = useMemo(() => {
    return [
      ...getOptionBasedQueries(optionName, 'recent', recentQueries),
      ...getOptionBasedQueries(optionName, 'favorite', favoriteQueries),
    ];
  }, [optionName, recentQueries, favoriteQueries]);

  const handleApplySavedQuery = useCommittedCallback(
    (query: SavedQuery['queryProperties'], source?: SavedQuery) => {
      // When we are applying a query from `filter` field, we want to apply the whole query,
      // otherwise we want to preserve the other fields that are already in the current query.
      const fieldsToPreserve =
        optionName === 'filter' && !source?.legacyRecent
          ? []
          : QUERY_PROPERTIES.filter((x) => x !== optionName);
      const recentId = source?.recentId;
      if (recentId && queryHistory?.has) {
        onApplyQuery(
          query,
          fieldsToPreserve,
          () => queryHistory.has?.(recentId, 'recent') ?? Promise.resolve(false)
        );
      } else {
        onApplyQuery(query, fieldsToPreserve);
      }
      if (!query[optionName]) {
        return;
      }
      void mapQueryToFormFields(
        { maxTimeMS: maxTimeMSPreference },
        {
          ...DEFAULT_FIELD_VALUES,
          ...query,
        }
      ).then((formFields) => {
        const optionFormField = formFields[optionName];
        if (optionFormField?.string) {
          // When we did apply something we want to move the cursor to the end of the input.
          editorRef.current?.cursorDocEnd();
        }
      });
    }
  );

  const completer = useMemo(() => {
    // eslint-disable-next-line react-hooks/refs -- CodeMirror calls the completion handlers after render.
    return createQueryWithHistoryAutocompleter({
      queryProperty: optionName,
      fieldValueCompletions,
      filterValueCompletions,
      savedQueries,
      options: {
        fields: schemaFields,
        serverVersion,
      },
      onApply: handleApplySavedQuery,
      theme: darkMode ? 'dark' : 'light',
    });
  }, [
    savedQueries,
    fieldValueCompletions,
    filterValueCompletions,
    schemaFields,
    serverVersion,
    handleApplySavedQuery,
    darkMode,
    optionName,
  ]);
  const track = useTelemetry();
  const linterAnnotationTheme = useMemo(
    () => getDiagnosticActionTooltipTheme(darkMode),
    [darkMode]
  );
  const { safeIntegerLinter, violations: safeIntegerViolations } =
    useSafeIntegerLinter({
      theme: linterAnnotationTheme,
      onFixViolation: (source) => `Long("${source}")`,
      onViolationFixed() {
        track('Safe Integer Fix Applied', {
          source: 'query-bar-editor',
        });
      },
    });
  useEffect(() => {
    if (safeIntegerViolations.length > 0) {
      onUnsafeInteger();
    }
  }, [safeIntegerViolations, onUnsafeInteger]);

  const [localError, setLocalError] =
    useState<ReturnType<typeof getQuerySyntaxError>>();
  React.useLayoutEffect(() => {
    const view = editorRef.current?.editor;
    if (!view) return;
    const error =
      filterDiagnostic?.code === 'invalid-filter' &&
      view.state.sliceDoc() === diagnosticText
        ? getQuerySyntaxError(view)
        : undefined;
    setLocalError(error);
    highlightQueryError(view, error?.range);
  }, [filterDiagnostic, diagnosticText]);

  const goToError = () => {
    const view = editorRef.current?.editor;
    if (!view || !localError || view.state.sliceDoc() !== diagnosticText)
      return;
    view.dispatch({
      selection: { anchor: localError.range.from },
      scrollIntoView: true,
    });
    view.focus();
  };

  const onFocus = () => {
    if (!disabled && insertEmptyDocOnFocus) {
      rafraf(() => {
        if (
          !editorRef.current?.editor?.state.readOnly &&
          (editorRef.current?.editorContents === '' ||
            editorRef.current?.editorContents === '{}')
        ) {
          editorRef.current?.applySnippet('\\{${}}');
          if (editorRef.current?.editor) editorRef.current?.startCompletion();
        }
      });
    }
  };

  const showIdList = (view: EditorView, list: IdList) => {
    const pastedDoc = view.state.doc;
    const selection = view.state.selection;
    const convert = () => {
      if (
        editorRef.current?.editor !== view ||
        view.state.readOnly ||
        scopeRef.current !== scope ||
        view.state.doc !== pastedDoc ||
        !view.state.selection.eq(selection)
      ) {
        clearPasteNotice();
        return;
      }
      replaceQueryText(
        view,
        0,
        view.state.doc.length,
        list.filter,
        'input',
        'start'
      );
      const convertedDoc = view.state.doc;
      const duplicates = list.duplicates
        ? ` · ${list.duplicates} duplicate${list.duplicates === 1 ? '' : 's'} removed`
        : '';
      setPasteNotice({
        scope,
        message: `${list.ids.length} ID${list.ids.length === 1 ? '' : 's'} pasted${duplicates}`,
        action: {
          label: 'Undo',
          run: () => {
            if (
              editorRef.current?.editor === view &&
              !view.state.readOnly &&
              scopeRef.current === scope &&
              view.state.doc === convertedDoc
            ) {
              undoQueryText(view);
              view.focus();
            }
            clearPasteNotice();
          },
        },
      });
      view.focus();
    };
    if (list.kind === 'hex') convert();
    else
      setPasteNotice({
        scope,
        action: { label: 'Use as text IDs', run: convert },
      });
  };

  const onPaste = async (event: React.ClipboardEvent<HTMLDivElement>) => {
    const view = editorRef.current?.editor;
    if (
      !view ||
      disabled ||
      view.state.readOnly ||
      view.state.selection.ranges.length !== 1
    )
      return;
    const { from, to } = view.state.selection.main;
    const inEmptyBraces =
      insertEmptyDocOnFocus &&
      view.state.doc.length === 2 &&
      from === 1 &&
      to === 1 &&
      view.state.sliceDoc() === '{}';
    const replacingDraft =
      documentsFilter && from === 0 && to === view.state.doc.length;
    if (!inEmptyBraces && !replacingDraft) return;

    const pasteContents = event.clipboardData.getData('text');
    const list = documentsFilter ? parseIdList(pasteContents) : undefined;
    if (!list && !inEmptyBraces) return;

    event.preventDefault();
    if (list === 'invalid-unicode') {
      setPasteNotice({ scope, message: INVALID_ID_UNICODE });
      return;
    }
    const normalized = pasteContents.replace(/\r\n?/g, '\n');
    if (
      inEmptyBraces &&
      normalized.trimStart().startsWith('{') &&
      exceedsIdListSize(pasteContents)
    ) {
      replaceQueryText(
        view,
        0,
        view.state.doc.length,
        normalized,
        'input.paste'
      );
      return;
    }
    replaceQueryText(view, from, to, normalized, 'input.paste');
    const pastedDoc = view.state.doc;

    if (list === 'too-large') {
      setPasteNotice({ scope, message: ID_LIST_TOO_LARGE });
      return;
    }
    if (list) {
      showIdList(view, list);
      return;
    }
    const trimmed = pasteContents.trim();
    if (
      documentsFilter &&
      !trimmed.startsWith('{') &&
      (/[,\n]/.test(trimmed) || trimmed.startsWith('['))
    )
      return;
    const snippet = await lenientlyFixQuery(`{${pasteContents}}`);
    if (
      snippet &&
      editorRef.current?.editor === view &&
      view.state.doc === pastedDoc
    ) {
      editorRef.current?.applySnippet(snippet);
    }
  };

  // Dropping a field dragged from the document list adds it to the filter
  // rather than pasting its text. Fields accumulate: a filter with two keys is
  // an implicit $and, and dropping the same field twice collects the values
  // into an $in. This is the same change the "Add to query" context menu makes.
  const [isDragOver, setIsDragOver] = useState(false);
  const acceptsDroppedFields =
    optionName === 'filter' && !disabled && !!onFilterChange;

  const hasDraggedField = (dataTransfer: DataTransfer) => {
    // `types` is readable during dragover, where the data itself is not.
    return Array.from(dataTransfer.types).includes(
      DocumentList.DOCUMENT_FIELD_DRAG_TYPE
    );
  };

  // Capture phase: the editor has its own drop handling that would insert the
  // text/plain version of the field, so the event has to be claimed before it
  // reaches it.
  const onDragOverCapture = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsDroppedFields || !hasDraggedField(event.dataTransfer)) {
        return;
      }
      // Without preventDefault the browser treats this as "no drop allowed"
      // and never fires the drop event.
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      setIsDragOver(true);
    },
    [acceptsDroppedFields]
  );

  const onDropCapture = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!acceptsDroppedFields) {
        return;
      }
      const dragged = DocumentList.getDraggedDocumentField(event.dataTransfer);
      if (!dragged) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setIsDragOver(false);
      onFilterChange?.({
        type: 'addDistinctValue',
        payload: { field: dragged.field, value: dragged.value },
      });
    },
    [acceptsDroppedFields, onFilterChange]
  );

  const onDragLeave = useCallback(() => {
    setIsDragOver(false);
  }, []);

  const appliedConversion = filterDiagnostic ? undefined : conversion;
  const hasNotice = Boolean(
    pageMessage ||
    pasteNotice ||
    dateNotice ||
    appliedConversion ||
    reserveDiagnostic
  );
  React.useLayoutEffect(() => {
    const notice = noticeRef.current;
    const view = editorRef.current?.editor;
    if (!hasNotice || !notice || !view) return;

    view.requestMeasure({
      read() {
        const opening = view.state.doc.line(1).text.search(/\S/);
        const start = view.coordsAtPos(Math.max(0, opening));
        return start && start.left - notice.getBoundingClientRect().left;
      },
      write(offset) {
        if (offset && notice === noticeRef.current) {
          notice.style.setProperty('--filter-text-offset', `${offset}px`);
        }
      },
    });
  }, [hasNotice]);

  return (
    <div
      className={filterEditorStackStyles}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          clearPasteNotice();
          clearPageValues();
          revealDiagnostic();
        }
      }}
    >
      <div
        className={cx(
          editorContainerStyles,
          filterErrorMarkStyles,
          !disabled && focusRingProps.className,
          hasError && editorWithErrorStyles,
          isDragOver &&
            (darkMode ? editorDropTargetDarkModeStyles : editorDropTargetStyles)
        )}
        ref={editorContainerRef}
        onDragOverCapture={onDragOverCapture}
        onDropCapture={onDropCapture}
        onDragLeave={onDragLeave}
        data-drag-over={isDragOver ? 'true' : undefined}
      >
        <Input
          editorRef={editorRef}
          optionName={optionName}
          onEdit={onEdit}
          id={id}
          text={value}
          showAnnotationsGutter={optionName === 'filter'}
          onChangeText={(text) => {
            clearPasteNotice();
            clearPageValues();
            setDiagnosticShown(false);
            showDiagnosticOnValidation.current = false;
            setDateNotice(undefined);
            onChange(text);
          }}
          placeholder={placeholder}
          completer={completer}
          customExtensions={completionListener}
          linter={safeIntegerLinter}
          commands={commands}
          data-testid={dataTestId}
          disabled={inputDisabled}
          readOnly={filterLocked}
          onFocus={onFocus}
          onPaste={(e) => void onPaste(e)}
          onBlur={onBlur}
        />
      </div>
      {hasNotice && (
        <div ref={noticeRef} className={filterNoticeStyles}>
          {appliedConversion ? (
            <FilterConversionNotice
              conversions={appliedConversion}
              onUndo={filterLocked ? undefined : onUndoFilterConversion}
            />
          ) : pasteNotice ? (
            <>
              {pasteNotice.message && (
                <span role="status">{pasteNotice.message} </span>
              )}
              {pasteNotice.action && (
                <Link
                  as="button"
                  type="button"
                  onClick={pasteNotice.action.run}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      clearPasteNotice();
                      editorRef.current?.focus();
                    }
                  }}
                >
                  {pasteNotice.action.label}
                </Link>
              )}
            </>
          ) : pageMessage ? (
            <span role="status">{pageMessage}</span>
          ) : dateNotice ? (
            <span role="status">{dateNotice}</span>
          ) : reserveDiagnostic ? (
            <div
              className={cx(
                filterErrorLineStyles,
                darkMode && darkFilterErrorLineStyles
              )}
            >
              {!completionVisible &&
                diagnosticShown &&
                filterDiagnostic &&
                (() => {
                  const reason = localError?.field
                    ? `Missing value after ${localError.field}:`
                    : localError?.delimiter
                      ? `Close the bracket with ${localError.delimiter}.`
                      : 'Invalid filter. Check the field names and values.';
                  const title = localError
                    ? `${reason} Line ${localError.line}, column ${localError.column}.`
                    : reason;
                  return (
                    <>
                      <span
                        role="status"
                        className={filterErrorMessageStyles}
                        title={title}
                      >
                        {reason}
                      </span>
                      {localError && (
                        <Link as="button" type="button" onClick={goToError}>
                          Go to error
                        </Link>
                      )}
                    </>
                  );
                })()}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
};

export function getOptionBasedQueries(
  optionName: QueryOptionOfTypeDocument,
  type: 'recent' | 'favorite',
  queries: (AutoCompleteRecentQuery | AutoCompleteFavoriteQuery)[]
) {
  const seenQueries = new Set<string>();
  return (
    queries
      .flatMap((query) => {
        const recentId = type === 'recent' ? query._id : undefined;
        const legacyRecent =
          !!recentId && !('_connectionId' in query && query._connectionId);
        if (legacyRecent && (optionName !== 'filter' || query.update))
          return [];
        return [
          {
            type,
            ...(recentId && { recentId, legacyRecent }),
            lastExecuted: query._lastExecuted,
            queryProperties: getQueryAttributes(
              legacyRecent
                ? { filter: query.filter }
                : optionName !== 'filter'
                  ? { [optionName]: query[optionName] }
                  : query
            ),
          },
        ];
      })
      // Filter the query if:
      // - its empty
      // - its an `update` query
      // - its a duplicate
      .filter((query) => {
        const key = JSON.stringify(query.queryProperties);
        const isDuplicate = seenQueries.has(key);
        seenQueries.add(key);
        const queryIsUpdate = 'update' in query.queryProperties;
        const queryIsEmpty = Object.keys(query.queryProperties).length === 0;
        return !queryIsEmpty && !queryIsUpdate && !isDuplicate;
      })
      .sort((a, b) => a.lastExecuted.getTime() - b.lastExecuted.getTime())
      // Only take the most recent 5 queries.
      .slice(-5)
  );
}

const mapStateToProps = (
  {
    queryBar: {
      fields,
      namespace,
      serverVersion,
      recentQueries,
      favoriteQueries,
      filterDiagnostic,
      appliedFilter,
      conditions,
    },
  }: RootState,
  { optionName }: Pick<OptionEditorProps, 'optionName'>
) => ({
  hasError: !fields[optionName].valid,
  filterLocked: optionName === 'filter' && !!conditions,
  filterDiagnostic: optionName === 'filter' ? filterDiagnostic : undefined,
  conversion:
    optionName === 'filter' &&
    appliedFilter?.text === fields.filter.string &&
    (appliedFilter.dates.length || appliedFilter.convertedText.length)
      ? appliedFilter
      : undefined,
  diagnosticText:
    optionName === 'filter' && filterDiagnostic
      ? fields.filter.string
      : undefined,
  Input: ConnectedOptionInput,
  namespace,
  serverVersion,
  recentQueries,
  favoriteQueries,
});

const readPageValueSource =
  (): QueryBarThunkAction<PageValueSource | undefined> =>
  (_dispatch, _getState, services) =>
    services.pageValueSource;

const mapDispatchToProps = {
  getPageValueSource: readPageValueSource,
  onApplyQuery: applyFromHistory,
  onFilterChange: applyFilterChange,
  onManageDateShortcuts: openDateShortcutSettings,
};

export default connect(mapStateToProps, mapDispatchToProps)(OptionEditor);
