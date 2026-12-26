import React from 'react';
import type HadronDocument from '@mongodb-js/hadron-document';
import { KeylineCard, useMergeRefs } from '@mongodb-js/compass-components';
import { useGetQueryBarFilter } from '@mongodb-js/compass-query-bar';
import { useUpdateFieldQuery } from '../hooks/use-update-field-query';
import Document, { type DocumentProps } from './document';
import { useDocumentItemContextMenu } from './use-document-item-context-menu';
import { documentCardStyles } from './document-card-styles';

export type DocumentListViewItemProps = {
  doc: HadronDocument;
  docRef: React.Ref<HTMLDivElement>;
  docIndex: number;
  isEditable: boolean;
  isTimeSeries?: boolean;
  scrollTriggerRef?: React.Ref<HTMLDivElement>;
} & Pick<
  DocumentProps,
  | 'copyToClipboard'
  | 'removeDocument'
  | 'updateDocument'
  | 'openInsertDocumentDialog'
>;

const DocumentListViewItem: React.FC<DocumentListViewItemProps> = ({
  doc,
  docRef,
  docIndex,
  isEditable,
  isTimeSeries,
  scrollTriggerRef,
  copyToClipboard,
  removeDocument,
  updateDocument,
  openInsertDocumentDialog,
}) => {
  const contextMenuRef = useDocumentItemContextMenu({
    doc,
    isEditable,
    isTimeSeries,
    copyToClipboard,
    openInsertDocumentDialog,
  });

  const updateFieldQuery = useUpdateFieldQuery();
  const getFilter = useGetQueryBarFilter();

  const mergedRef = useMergeRefs([docRef, contextMenuRef]);

  return (
    <KeylineCard className={documentCardStyles} ref={mergedRef}>
      {scrollTriggerRef && docIndex === 0 && <div ref={scrollTriggerRef} />}
      <Document
        doc={doc}
        key={doc.uuid}
        query={getFilter}
        onUpdateQuery={updateFieldQuery}
        editable={isEditable}
        isTimeSeries={isTimeSeries}
        copyToClipboard={copyToClipboard}
        removeDocument={removeDocument}
        updateDocument={updateDocument}
        openInsertDocumentDialog={openInsertDocumentDialog}
      />
    </KeylineCard>
  );
};

export { DocumentListViewItem };
