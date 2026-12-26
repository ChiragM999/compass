import React, {
  useCallback,
  useEffect,
  useState,
  useRef,
  useMemo,
} from 'react';
import {
  Banner,
  BannerVariant,
  css,
  cx,
  DocumentList,
  Link,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { Double, Int32, Long, EJSON } from 'bson';
import { isPlainObject } from 'lodash';
import type { Document } from '@mongodb-js/hadron-document';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  CodemirrorMultilineEditor,
  generatedJSONFolds,
  JSONView,
  MAX_JSON_VIEW_LENGTH,
  useSafeIntegerLinter,
} from '@mongodb-js/compass-editor';
import type { EditorRef, Action, JSONFold } from '@mongodb-js/compass-editor';
import { usePreference } from '@mongodb-js/compass-preferences-model/provider';
import { useTelemetry } from '@mongodb-js/compass-telemetry/provider';
import { parseInsertEJSON, type CrudActions } from '../stores/crud-store';
import { useDocumentAutocompleter } from '../hooks/use-document-autocompleter';
import { getSafeIntegerViolationMessage } from '../utils';
import { getJSONDocumentEditRestriction } from '../utils/ejson-conversion';

const editorStyles = css({
  minHeight: spacing[800] + spacing[400],
  // Special case only for this view that doesn't make sense to make part of
  // the editor component
  '& .cm-editor': {
    backgroundColor: `${palette.white} !important`,
  },
  '& .cm-gutters': {
    backgroundColor: `${palette.white} !important`,
  },
});

const editorDarkModeStyles = css({
  '& .cm-editor': {
    backgroundColor: `${palette.black} !important`,
  },
  '& .cm-gutters': {
    backgroundColor: `${palette.black} !important`,
  },
});

const actionsGroupStyles = css({
  padding: spacing[200],
});

const bannerContentStyles = css({
  display: 'flex',
  flexDirection: 'row',
  gap: spacing[200],
  justifyContent: 'flex-start',
});

const footerActionButtonStyles = css({
  flexShrink: 0,
});

type ViewAction = Omit<Action, 'action'> & { action: () => boolean | void };

export type JSONEditorProps = {
  namespace: string;
  doc: Document;
  editable: boolean;
  isTimeSeries?: boolean;
  removeDocument?: CrudActions['removeDocument'];
  replaceDocument?: CrudActions['replaceDocument'];
  updateDocument?: CrudActions['updateDocument'];
  copyToClipboard?: CrudActions['copyToClipboard'];
  openInsertDocumentDialog?: CrudActions['openInsertDocumentDialog'];
};

function updateJSONEditorValue(
  value: string,
  doc: JSONEditorProps['doc'],
  setDocValidationError: (error: Error | null) => void,
  setValue: (value: string) => void
) {
  try {
    parseReplacement(value);
    setDocValidationError(null);
  } catch (error) {
    setDocValidationError(
      error instanceof Error ? error : new Error(String(error))
    );
  } finally {
    setValue(value);
    doc.setModifiedEJSONString(value);
  }
}

function replaceJSONEditorDocument(
  doc: JSONEditorProps['doc'],
  replaceDocument: JSONEditorProps['replaceDocument'],
  value: string,
  force: boolean,
  setDocValidationError: (error: Error | null) => void
) {
  try {
    const parsed = parseReplacement(value);
    const raw: unknown = JSON.parse(value);
    const replacement = Object.fromEntries(
      Object.entries(parsed).map(([key, entry]) => [
        key,
        preserveNumericTypes(
          entry,
          isPlainDocument(raw) ? raw[key] : undefined,
          Object.hasOwn(doc.doc, key) ? doc.doc[key] : undefined
        ),
      ])
    );
    void replaceDocument?.(doc, {
      replacement,
      force: force && doc.updateBlockedReason === 'guard-unavailable',
      ...(force && doc.updateBlockedReason === 'conflict'
        ? { review: true }
        : {}),
    });
  } catch (error) {
    setDocValidationError(
      error instanceof Error ? error : new Error(String(error))
    );
  }
}

const JSONEditor: React.FunctionComponent<JSONEditorProps> = ({
  namespace,
  doc,
  editable,
  isTimeSeries = false,
  removeDocument,
  replaceDocument,
  copyToClipboard,
  openInsertDocumentDialog,
}) => {
  const darkMode = useDarkMode();
  // `editable` is also false when the query bar changed since the last find.
  // An open draft has to stay usable then.
  const writesBlocked = usePreference('readOnly');
  const editorRef = useRef<EditorRef>(null);
  const [expanded, setExpanded] = useState<boolean>(doc.expanded);
  const [editing, setEditing] = useState(doc.isJSONEditing);
  const [fieldsEditing, setFieldsEditing] = useState(
    () => doc.editing && !doc.isJSONEditing
  );
  const [writePending, setWritePending] = useState(doc.writePending);
  const [deleting, setDeleting] = useState<boolean>(doc.markedForDeletion);
  const editRestriction = getJSONDocumentEditRestriction(doc);
  const readJSON = useCallback(
    () =>
      editRestriction
        ? EJSON.stringify(doc.doc, null, 2, { relaxed: false })
        : doc.toEJSON(),
    [doc, editRestriction]
  );
  const [initialValue, setInitialValue] = useState(readJSON);
  const [editBaseline, setEditBaseline] = useState(() =>
    doc.isJSONEditing ? editableJSON(doc) : initialValue
  );
  const [value, setValue] = useState<string>(
    () => doc.modifiedEJSONString ?? editBaseline
  );
  const [docValidationError, setDocValidationError] = useState<Error | null>(
    () => {
      if (doc.modifiedEJSONString === null) return null;
      try {
        parseReplacement(doc.modifiedEJSONString);
        return null;
      } catch (error) {
        return error instanceof Error ? error : new Error(String(error));
      }
    }
  );
  const isShort = initialValue.length <= MAX_JSON_VIEW_LENGTH;
  const [folds, setFolds] = useState<readonly JSONFold[]>(() =>
    expanded || !isShort ? [] : generatedJSONFolds(initialValue)
  );
  const isUnchanged = value === initialValue;
  const handleCopy = useCallback(() => {
    copyToClipboard?.(doc, 'ejson');
  }, [copyToClipboard, doc]);

  const handleClone = useCallback(() => {
    const clonedDoc = doc.generateObject({
      excludeInternalFields: true,
    });
    void openInsertDocumentDialog?.(clonedDoc, true);
  }, [doc, openInsertDocumentDialog]);

  const onChange = useCallback(
    (value: string) => {
      if (!doc.isJSONEditing || doc.writePending) return;
      updateJSONEditorValue(value, doc, setDocValidationError, setValue);
    },
    [doc]
  );

  const onCancel = useCallback(() => {
    if (doc.writePending) return;
    if (editing) {
      doc.finishEditing();
    } else if (deleting) {
      doc.finishDeletion();
    }
    setValue(readJSON());
    setDocValidationError(null);
  }, [doc, editing, deleting, readJSON]);

  const onEdit = useCallback(() => {
    if (!editRestriction) doc.startJSONEditing();
  }, [doc, editRestriction]);

  const onEditingStarted = useCallback(() => {
    setEditing(doc.isJSONEditing);
    setFieldsEditing(!doc.isJSONEditing);
    if (doc.isJSONEditing) {
      const text = editableJSON(doc);
      setEditBaseline(text);
      setValue(doc.modifiedEJSONString ?? text);
    }
  }, [doc]);

  const onUpdate = useCallback(
    (force: boolean) => {
      if (!doc.isJSONEditing || doc.writePending) return;
      replaceJSONEditorDocument(
        doc,
        replaceDocument,
        value,
        force,
        setDocValidationError
      );
    },
    [doc, replaceDocument, value]
  );

  const onEditingFinished = useCallback(() => {
    setEditing(false);
    setFieldsEditing(false);
    // The first text can include List or Table edits that were cancelled since
    const text = readJSON();
    setValue(text);
    if (text === initialValue) return;
    setInitialValue(text);
    setFolds(
      doc.expanded || text.length > MAX_JSON_VIEW_LENGTH
        ? []
        : generatedJSONFolds(text)
    );
  }, [doc, initialValue, readJSON]);

  const onMarkForDeletion = useCallback(() => {
    doc.markForDeletion();
  }, [doc]);

  const onDeletionStarted = useCallback(() => {
    setDeleting(true);
  }, []);

  const onDelete = useCallback(() => {
    void removeDocument?.(doc);
  }, [doc, removeDocument]);

  const onDeletionFinished = useCallback(() => {
    setDeleting(false);
  }, []);

  const onExpanded = useCallback(() => {
    setExpanded(true);
    setFolds([]);
  }, []);

  const onCollapsed = useCallback(() => {
    setExpanded(false);
    setFolds(generatedJSONFolds(initialValue));
  }, [initialValue]);

  const completer = useDocumentAutocompleter(namespace);

  const isEditable =
    editable && !deleting && !isTimeSeries && !fieldsEditing && !writePending;

  const actions = useMemo<ViewAction[]>(() => {
    if (editing) {
      return [];
    }

    const all: (ViewAction | false)[] = [
      isEditable &&
        !editRestriction && {
          icon: 'Edit',
          label: 'Edit',
          action() {
            onEdit();
          },
        },
      {
        icon: 'Copy',
        label: 'Copy',
        action() {
          handleCopy();
          return true;
        },
      },
      isEditable && {
        icon: 'Clone',
        label: 'Clone',
        action: handleClone,
      },
      isEditable && {
        icon: 'Trash',
        label: 'Delete',
        action() {
          onMarkForDeletion();
        },
      },
    ];
    return all.filter((action) => action !== false);
  }, [
    editing,
    onEdit,
    onMarkForDeletion,
    handleClone,
    handleCopy,
    isEditable,
    editRestriction,
  ]);

  useEffect(() => {
    const writeEvents = [
      HadronDocument.Events.UpdateStarted,
      HadronDocument.Events.UpdateSuccess,
      HadronDocument.Events.UpdateBlocked,
      HadronDocument.Events.UpdateError,
      HadronDocument.Events.RemoveStarted,
      HadronDocument.Events.RemoveSuccess,
      HadronDocument.Events.RemoveError,
    ];
    const onWriteState = () => setWritePending(doc.writePending);
    for (const event of writeEvents) doc.on(event, onWriteState);
    doc.on(HadronDocument.Events.Cancel, onCancel);
    doc.on(HadronDocument.Events.Expanded, onExpanded);
    doc.on(HadronDocument.Events.Collapsed, onCollapsed);
    doc.on(HadronDocument.Events.EditingStarted, onEditingStarted);
    doc.on(HadronDocument.Events.EditingFinished, onEditingFinished);
    doc.on(HadronDocument.Events.MarkedForDeletion, onDeletionStarted);
    doc.on(HadronDocument.Events.DeletionFinished, onDeletionFinished);

    return () => {
      for (const event of writeEvents) doc.off(event, onWriteState);
      doc.removeListener(HadronDocument.Events.Cancel, onCancel);
      doc.removeListener(HadronDocument.Events.Expanded, onExpanded);
      doc.removeListener(HadronDocument.Events.Collapsed, onCollapsed);
      doc.removeListener(
        HadronDocument.Events.EditingStarted,
        onEditingStarted
      );
      doc.removeListener(
        HadronDocument.Events.EditingFinished,
        onEditingFinished
      );
      doc.removeListener(
        HadronDocument.Events.MarkedForDeletion,
        onDeletionStarted
      );
      doc.removeListener(
        HadronDocument.Events.DeletionFinished,
        onDeletionFinished
      );
    };
  }, [
    doc,
    onCancel,
    onExpanded,
    onCollapsed,
    onEditingStarted,
    onEditingFinished,
    onDeletionStarted,
    onDeletionFinished,
  ]);

  const toggleExpandCollapse = useCallback(() => {
    if (doc.expanded) {
      doc.collapse();
    } else {
      doc.expand();
    }
  }, [doc]);

  // Trying to change CodeMirror editor state when an update "effect" is in
  // progress results in an error which is why we timeout the code mirror update
  // itself.
  const previousExpanded = useRef(expanded);
  const editorFoldUnfoldTimeoutRef = useRef<NodeJS.Timeout | undefined>();
  useEffect(() => {
    if (previousExpanded.current === expanded) return;
    previousExpanded.current = expanded;
    if (editorFoldUnfoldTimeoutRef.current) {
      clearTimeout(editorFoldUnfoldTimeoutRef.current);
    }

    editorFoldUnfoldTimeoutRef.current = setTimeout(() => {
      if (!editorRef.current) {
        return;
      }

      if (expanded) {
        editorRef.current.unfoldAll();
      } else {
        editorRef.current.foldAll();
      }
    }, 0);
  }, [expanded]);

  const track = useTelemetry();
  const {
    safeIntegerLinter,
    violations: safeIntegerViolations,
    onFixViolations: onFixSafeIntegerViolations,
  } = useSafeIntegerLinter({
    editorRef,
    onFixViolation: (source: string) => `{"$numberLong": "${source}"}`,
    onViolationFixed: () => {
      track('Safe Integer Fix Applied', {
        source: 'document-json-editor',
      });
    },
  });

  return (
    <div data-testid="editable-json">
      {editable && editRestriction && (
        <Banner variant={BannerVariant.Warning}>{editRestriction}</Banner>
      )}
      {isShort && isUnchanged && !editing ? (
        <JSONView
          text={initialValue}
          folds={folds}
          onFoldsChange={setFolds}
          className={cx(editorStyles, darkMode && editorDarkModeStyles)}
          actions={actions}
          actionsClassName={actionsGroupStyles}
          onExpand={toggleExpandCollapse}
          expanded={expanded}
        />
      ) : (
        <CodemirrorMultilineEditor
          ref={editorRef}
          data-testid="json-editor"
          language="json"
          generatedJSON={!editing && isUnchanged}
          initialJSONFoldAll={!expanded}
          initialFolds={isShort && isUnchanged ? folds : undefined}
          text={value}
          onChangeText={onChange}
          // Document list card uses its own custom actions
          copyable={false}
          formattable={false}
          customActions={actions}
          minLines={3}
          readOnly={
            writesBlocked || !editing || writePending || !!editRestriction
          }
          showLineNumbers={editing}
          className={cx(editorStyles, darkMode && editorDarkModeStyles)}
          actionsClassName={actionsGroupStyles}
          completer={completer}
          onExpand={editing ? undefined : toggleExpandCollapse}
          expanded={expanded}
          linter={safeIntegerLinter}
        />
      )}
      {fieldsEditing && <div>Finish or discard in List or Table view.</div>}
      <DocumentList.DocumentEditActionsFooter
        doc={doc}
        isReplacement
        writesBlocked={writesBlocked}
        editing={!!editing}
        deleting={!!deleting}
        modified={value !== editBaseline}
        validationError={
          docValidationError ??
          (safeIntegerViolations.length > 0
            ? new Error(
                getSafeIntegerViolationMessage(safeIntegerViolations.length)
              )
            : null)
        }
        onUpdate={onUpdate}
        onDelete={onDelete}
        onCancel={onCancel}
        renderStatusMessage={(message) => {
          return (
            <div className={bannerContentStyles}>
              <span>{message}</span>
              {!writePending &&
                !docValidationError &&
                safeIntegerViolations.length > 0 && (
                  <Link
                    as="button"
                    data-testid="fix-safe-integer-violations-button"
                    onClick={onFixSafeIntegerViolations}
                    className={footerActionButtonStyles}
                  >
                    {safeIntegerViolations.length === 1
                      ? 'Convert to Long'
                      : 'Convert all to Long'}
                  </Link>
                )}
            </div>
          );
        }}
      />
    </div>
  );
};

function isPlainDocument(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value);
}

function parseReplacement(text: string): Record<string, unknown> {
  const value = parseInsertEJSON(text);
  if (!isPlainDocument(value)) {
    throw new Error('The provided definition is not a valid document.');
  }
  return value;
}

function editableJSON(doc: Document): string {
  const text = doc.toEJSON();
  const value: unknown = JSON.parse(text);
  // Array indexes do not identify values after inserts, deletes or moves.
  return showArrayNumericTypes(value, doc.doc)
    ? JSON.stringify(value, null, 2)
    : text;
}

function showArrayNumericTypes(
  value: unknown,
  original: unknown,
  insideArray = false
): boolean {
  if (
    value === null ||
    typeof value !== 'object' ||
    original === null ||
    typeof original !== 'object'
  ) {
    return false;
  }
  const wrap = insideArray || Array.isArray(value);
  let changed = false;
  const entries: [string, unknown][] = Object.entries(value);
  const originalEntries = new Map<string, unknown>(Object.entries(original));
  for (const [key, entry] of entries) {
    const source = originalEntries.get(key);
    if (
      wrap &&
      typeof entry === 'number' &&
      (source instanceof Double || source instanceof Int32)
    ) {
      Reflect.set(value, key, EJSON.serialize(source, { relaxed: false }));
      changed = true;
    } else if (showArrayNumericTypes(entry, source, wrap)) {
      changed = true;
    }
  }
  return changed;
}

function preserveNumericTypes(
  value: unknown,
  raw: unknown,
  original: unknown
): unknown {
  if (
    typeof raw === 'number' &&
    (value instanceof Int32 || value instanceof Long)
  ) {
    if (original instanceof Double) {
      return new Double(raw);
    }
    if (
      value instanceof Int32 &&
      original instanceof Long &&
      original._bsontype === 'Long'
    ) {
      return Long.fromNumber(raw);
    }
  }
  if (
    isPlainDocument(value) &&
    isPlainDocument(raw) &&
    isPlainDocument(original)
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        preserveNumericTypes(
          entry,
          raw[key],
          Object.hasOwn(original, key) ? original[key] : undefined
        ),
      ])
    );
  }
  return value;
}

export default JSONEditor;
