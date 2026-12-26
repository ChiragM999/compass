import type HadronDocument from '@mongodb-js/hadron-document';
import { useContextMenuGroups } from '@mongodb-js/compass-components';

import { getJSONDocumentEditRestriction } from '../utils/ejson-conversion';
import type { DocumentProps } from './document';

export type UseDocumentItemContextMenuProps = {
  doc: HadronDocument;
  isEditable: boolean;
  isJSONView?: boolean;
  isTimeSeries?: boolean;
} & Pick<DocumentProps, 'copyToClipboard' | 'openInsertDocumentDialog'>;

export function useDocumentItemContextMenu({
  doc,
  isEditable,
  isJSONView = false,
  isTimeSeries,
  copyToClipboard,
  openInsertDocumentDialog,
}: UseDocumentItemContextMenuProps) {
  return useContextMenuGroups(
    ({ target }) => {
      if (
        target instanceof Element &&
        target.closest('[data-linked-document]')
      ) {
        return [];
      }

      const { expanded: isExpanded, editing: isEditing } = doc;
      const canEdit =
        isEditable &&
        !isTimeSeries &&
        !doc.isJSONEditing &&
        !doc.writePending &&
        !doc.markedForDeletion &&
        (!isJSONView || (!isEditing && !getJSONDocumentEditRestriction(doc)));

      return [
        {
          telemetryLabel: 'Document Expand Collapse',
          items: [
            {
              label: isExpanded ? 'Collapse all fields' : 'Expand all fields',
              onAction: () => {
                if (isExpanded) {
                  doc.collapse();
                } else {
                  doc.expand();
                }
              },
            },
          ],
        },
        {
          telemetryLabel: 'Document Item',
          items: [
            canEdit
              ? {
                  label: isEditing ? 'Cancel editing' : 'Edit document',
                  onAction: () => {
                    if (isEditing) {
                      if (
                        doc.editing &&
                        !doc.isJSONEditing &&
                        !doc.markedForDeletion
                      ) {
                        doc.cancel();
                      }
                    } else if (isJSONView) {
                      if (!getJSONDocumentEditRestriction(doc)) {
                        doc.startJSONEditing();
                      }
                    } else {
                      doc.startEditing();
                    }
                  },
                }
              : undefined,
            {
              label: 'Copy document as Shell Syntax',
              onAction: () => {
                copyToClipboard?.(doc, 'shell-syntax');
              },
            },
            {
              label: 'Copy document as EJSON',
              onAction: () => {
                copyToClipboard?.(doc, 'ejson');
              },
            },
            isEditable
              ? {
                  label: 'Clone document...',
                  onAction: () => {
                    const clonedDoc = doc.generateObject({
                      excludeInternalFields: true,
                    });
                    void openInsertDocumentDialog?.(clonedDoc, true);
                  },
                }
              : undefined,
          ],
        },
        isEditable && !isEditing && !doc.writePending && !doc.markedForDeletion
          ? {
              telemetryLabel: 'Document Item Delete',
              items: [
                {
                  label: 'Delete document',
                  onAction: () => {
                    doc.markForDeletion();
                  },
                },
              ],
            }
          : undefined,
      ];
    },
    [
      doc,
      isEditable,
      isJSONView,
      isTimeSeries,
      copyToClipboard,
      openInsertDocumentDialog,
    ]
  );
}
