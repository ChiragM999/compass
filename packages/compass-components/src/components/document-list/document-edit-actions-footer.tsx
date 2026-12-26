import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type HadronDocument from '@mongodb-js/hadron-document';
import { DocumentEvents, ElementEvents } from '@mongodb-js/hadron-document';
import { css } from '@leafygreen-ui/emotion';
import { palette } from '@leafygreen-ui/palette';
import { spacing } from '@leafygreen-ui/tokens';
import { Button } from '../leafygreen';
import { useDarkMode } from '../../hooks/use-theme';
import { showErrorDetails } from '../../hooks/use-error-details';

type Status =
  | 'Initial'
  | 'Editing'
  | 'Modified'
  | 'ContainsErrors'
  | 'UpdateStart'
  | 'UpdateBlocked'
  | 'UpdateSuccess'
  | 'UpdateError'
  | 'Deleting'
  | 'DeleteStart'
  | 'DeleteSuccess'
  | 'DeleteError';

function isDeleting(status: Status): boolean {
  return ['Deleting', 'DeleteStart', 'DeleteSuccess', 'DeleteError'].includes(
    status
  );
}

function isSuccess(status: Status): boolean {
  return ['DeleteSuccess', 'UpdateSuccess'].includes(status);
}

function isPrimaryActionDisabled(status: Status): boolean {
  return [
    'Editing',
    'ContainsErrors',
    'UpdateStart',
    'UpdateSuccess',
    'DeleteStart',
    'DeleteSuccess',
  ].includes(status);
}

function isCancelDisabled(status: Status): boolean {
  return [
    'UpdateStart',
    'UpdateSuccess',
    'DeleteStart',
    'DeleteSuccess',
  ].includes(status);
}

const StatusMessages: Record<Status, string> = {
  ['Initial']: '',
  ['Editing']: '',
  ['Deleting']: 'Document flagged for deletion.',
  ['Modified']: 'Document modified.',
  ['ContainsErrors']: 'Update not permitted while document contains errors.',
  ['UpdateStart']: 'Updating document…',
  ['UpdateError']: '',
  ['UpdateBlocked']:
    'This document changed in the database. Review the latest values before saving.',
  ['UpdateSuccess']: 'Document updated.',
  ['DeleteStart']: 'Removing document…',
  ['DeleteError']: '',
  ['DeleteSuccess']: 'Document deleted.',
} as const;

function useHadronDocumentStatus(
  doc: HadronDocument,
  editing: boolean,
  deleting: boolean,
  initialError: Error | null = null
) {
  const [status, setStatus] = useState<Status>(() => {
    if (doc.writePending) return deleting ? 'DeleteStart' : 'UpdateStart';
    if (deleting) return 'Deleting';
    if (!editing) return 'Initial';
    if (doc.getInvalidElements().size) return 'ContainsErrors';
    if (doc.updateBlockedReason) return 'UpdateBlocked';
    return doc.isModified() ? 'Modified' : 'Editing';
  });
  const [error, setError] = useState<{
    message: string;
    details?: Record<string, unknown>;
  } | null>(null);

  const updateStatus = useCallback(
    (
      newStatus: Status,
      error: Error | null = null,
      errorDetails?: Record<string, unknown>
    ) => {
      setStatus(newStatus);
      setError(
        error
          ? {
              message: error?.message,
              details: errorDetails,
            }
          : null
      );
    },
    []
  );

  useEffect(() => {
    const onUpdate = () => {
      if (doc.writePending) return;
      doc.updateBlockedReason = undefined;
      updateStatus(
        doc.getInvalidElements().size
          ? 'ContainsErrors'
          : doc.isModified()
            ? 'Modified'
            : 'Editing'
      );
    };
    const onUpdateStart = () => {
      updateStatus('UpdateStart');
    };
    const onUpdateBlocked = () => {
      updateStatus('UpdateBlocked');
    };
    const onUpdateSuccess = () => {
      updateStatus('UpdateSuccess');
    };
    const onUpdateError = (
      err: Error,
      errorDetails?: Record<string, unknown>
    ) => {
      updateStatus('UpdateError', err, errorDetails);
    };
    const onRemoveStart = () => {
      updateStatus('DeleteStart');
    };
    const onRemoveSuccess = () => {
      updateStatus('DeleteSuccess');
    };
    const onRemoveError = (
      err: Error,
      errorDetails?: Record<string, unknown>
    ) => {
      updateStatus('DeleteError', err, errorDetails);
    };

    const onEditingFinished = () => {
      updateStatus('Initial');
    };

    doc.on(ElementEvents.Added, onUpdate);
    doc.on(ElementEvents.Edited, onUpdate);
    doc.on(ElementEvents.Removed, onUpdate);
    doc.on(ElementEvents.Reverted, onUpdate);
    doc.on(ElementEvents.Invalid, onUpdate);
    doc.on(ElementEvents.Valid, onUpdate);
    doc.on(DocumentEvents.UpdateStarted, onUpdateStart);
    doc.on(DocumentEvents.UpdateBlocked, onUpdateBlocked);
    doc.on(DocumentEvents.UpdateSuccess, onUpdateSuccess);
    doc.on(DocumentEvents.UpdateError, onUpdateError);
    doc.on(DocumentEvents.RemoveStarted, onRemoveStart);
    doc.on(DocumentEvents.RemoveSuccess, onRemoveSuccess);
    doc.on(DocumentEvents.RemoveError, onRemoveError);
    doc.on(DocumentEvents.EditingFinished, onEditingFinished);

    return () => {
      doc.off(ElementEvents.Added, onUpdate);
      doc.off(ElementEvents.Edited, onUpdate);
      doc.off(ElementEvents.Removed, onUpdate);
      doc.off(ElementEvents.Reverted, onUpdate);
      doc.off(ElementEvents.Invalid, onUpdate);
      doc.off(ElementEvents.Valid, onUpdate);
      doc.off(DocumentEvents.UpdateStarted, onUpdateStart);
      doc.off(DocumentEvents.UpdateBlocked, onUpdateBlocked);
      doc.off(DocumentEvents.UpdateSuccess, onUpdateSuccess);
      doc.off(DocumentEvents.UpdateError, onUpdateError);
      doc.off(DocumentEvents.RemoveStarted, onRemoveStart);
      doc.off(DocumentEvents.RemoveSuccess, onRemoveSuccess);
      doc.off(DocumentEvents.RemoveError, onRemoveError);
      doc.off(DocumentEvents.EditingFinished, onEditingFinished);
    };
  }, [doc, updateStatus]);

  useEffect(() => {
    if (isSuccess(status)) {
      const timeoutId = setTimeout(() => {
        updateStatus('Initial');
      }, 2000);
      return () => {
        clearTimeout(timeoutId);
      };
    }
  }, [status, updateStatus]);

  const derivedStatus = useMemo(() => {
    if (status !== 'Initial') {
      return status;
    }
    if (editing) {
      if (doc.getInvalidElements().size) return 'ContainsErrors';
      if (doc.updateBlockedReason) return 'UpdateBlocked';
      return doc.isModified() ? 'Modified' : 'Editing';
    }
    if (deleting) {
      return 'Deleting';
    }
    return status;
  }, [status, editing, deleting, doc]);

  const derivedError = useMemo(() => {
    if (error) {
      return error;
    }
    if (initialError) {
      return {
        message: initialError.message,
      };
    }
    return null;
  }, [error, initialError]);

  return { status: derivedStatus, updateStatus, error: derivedError };
}

const container = css({
  display: 'flex',
  paddingTop: spacing[200],
  paddingRight: spacing[200],
  paddingBottom: spacing[200],
  paddingLeft: spacing[400],
  alignItems: 'center',
  gap: spacing[200],
  borderBottomLeftRadius: 'inherit',
  borderBottomRightRadius: 'inherit',
});

const buttonGroup = css({
  display: 'flex',
  marginLeft: 'auto',
  gap: spacing[200],
  flexShrink: 0,
});

const button = css({
  flex: 'none',
});

function getColorStyles(
  status: Status,
  darkMode?: boolean
): React.CSSProperties {
  switch (status) {
    case 'Editing':
      return {
        backgroundColor: darkMode ? palette.black : palette.gray.light2,
      };
    case 'ContainsErrors':
    case 'UpdateError':
    case 'UpdateBlocked':
    case 'Deleting':
    case 'DeleteError':
    case 'DeleteStart':
      return {
        backgroundColor: darkMode ? palette.red.dark3 : palette.red.light2,
        color: darkMode ? palette.red.light2 : palette.red.dark3,
      };
    case 'UpdateStart':
      return {
        backgroundColor: palette.blue.light2,
        color: palette.blue.dark3,
      };
    case 'DeleteSuccess':
    case 'UpdateSuccess':
      return {
        backgroundColor: palette.green.light2,
        color: palette.green.dark3,
      };
    default:
      return {
        backgroundColor: palette.yellow.light2,
        color: palette.yellow.dark3,
      };
  }
}

const renderPlainStatusMessage = (message: string) => message;

const EditActionsFooter: React.FunctionComponent<{
  doc: HadronDocument;
  editing: boolean;
  deleting: boolean;
  modified?: boolean;
  validationError?: Error | null;
  isReplacement?: boolean;
  writesBlocked?: boolean;
  renderStatusMessage?(message: string): React.ReactNode;
  onUpdate(force: boolean): void;
  onDelete(): void;
  onCancel?: () => void;
}> = ({
  doc,
  editing,
  deleting,
  modified = false,
  validationError: initialError = null,
  isReplacement = false,
  writesBlocked = false,
  renderStatusMessage = renderPlainStatusMessage,
  onUpdate,
  onDelete,
  onCancel,
}) => {
  const {
    status: _status,
    updateStatus,
    error,
  } = useHadronDocumentStatus(doc, editing, deleting, initialError);
  const darkMode = useDarkMode();

  // Allow props to override event based status of the document (helpful for
  // JSON editor where changing the document text doesn't really generate any
  // changes of the HadronDocument)
  const status = initialError
    ? 'ContainsErrors'
    : modified && _status === 'Editing'
      ? 'Modified'
      : _status;

  const guardUnavailable =
    status === 'UpdateBlocked' &&
    doc.updateBlockedReason === 'guard-unavailable';
  const deleted =
    status === 'UpdateBlocked' && doc.updateBlockedReason === 'deleted';
  const statusMessage = deleted
    ? 'This document was deleted'
    : guardUnavailable
      ? 'Compass cannot check for concurrent changes to this document. Replacing it may overwrite newer changes.'
      : StatusMessages[status];

  if (status === 'Initial') {
    return null;
  }

  return (
    <div
      className={container}
      style={getColorStyles(status, darkMode)}
      data-testid="document-footer"
      data-status={status}
    >
      <div data-testid="document-footer-message">
        {renderStatusMessage(error?.message ?? statusMessage)}
      </div>
      {!isSuccess(status) && (
        <div className={buttonGroup}>
          {error?.details && (
            <Button
              className={button}
              size="xsmall"
              onClick={() =>
                showErrorDetails({
                  details: error.details!,
                  closeAction: 'close',
                })
              }
              data-testid="edit-actions-footer-error-details-button"
            >
              VIEW ERROR DETAILS
            </Button>
          )}
          <Button
            type="button"
            size="xsmall"
            className={button}
            data-testid="cancel-button"
            onClick={() => {
              if (doc.writePending) return;
              doc.cancel();
              onCancel?.();
              updateStatus('Initial');
            }}
            disabled={doc.writePending || isCancelDisabled(status)}
          >
            Cancel
          </Button>
          {!deleted && (
            <Button
              type="button"
              size="xsmall"
              className={button}
              data-testid={
                isDeleting(status) ? 'delete-button' : 'update-button'
              }
              onClick={() => {
                if (doc.writePending || writesBlocked) return;
                if (isDeleting(status)) {
                  onDelete();
                } else if (doc.getInvalidElements().size) {
                  updateStatus('ContainsErrors');
                } else {
                  onUpdate(status === 'UpdateBlocked');
                }
              }}
              disabled={
                doc.writePending ||
                writesBlocked ||
                isPrimaryActionDisabled(status)
              }
            >
              {isDeleting(status)
                ? 'Delete'
                : guardUnavailable
                  ? 'Replace without conflict check'
                  : status === 'UpdateBlocked'
                    ? 'Review changes'
                    : isReplacement
                      ? 'Replace'
                      : 'Update'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};

export default EditActionsFooter;
