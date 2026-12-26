import React from 'react';
import type HadronDocument from '@mongodb-js/hadron-document';
import {
  css,
  cx,
  KeylineCard,
  useMergeRefs,
} from '@mongodb-js/compass-components';
import type { JSONEditorProps } from './json-editor';
import { documentCardStyles } from './document-card-styles';
import ScrolledJSONEditor from './scrolled-json-editor';
import { useDocumentItemContextMenu } from './use-document-item-context-menu';

const keylineCardStyles = css({
  overflow: 'hidden',
  position: 'relative',
});

export type DocumentJsonViewItemProps = {
  doc: HadronDocument;
  docRef: React.Ref<HTMLDivElement>;
  docIndex: number;
  namespace: string;
  isEditable: boolean;
  isTimeSeries?: boolean;
  scrollTriggerRef?: React.Ref<HTMLDivElement>;
} & Pick<
  JSONEditorProps,
  | 'copyToClipboard'
  | 'removeDocument'
  | 'replaceDocument'
  | 'updateDocument'
  | 'openInsertDocumentDialog'
>;

const DocumentJsonViewItem: React.FC<DocumentJsonViewItemProps> = ({
  doc,
  docRef,
  docIndex,
  namespace,
  isEditable,
  isTimeSeries,
  scrollTriggerRef,
  copyToClipboard,
  removeDocument,
  replaceDocument,
  updateDocument,
  openInsertDocumentDialog,
}) => {
  const contextMenuRef = useDocumentItemContextMenu({
    doc,
    isEditable,
    isJSONView: true,
    isTimeSeries,
    copyToClipboard,
    openInsertDocumentDialog,
  });

  const mergedRef = useMergeRefs([docRef, contextMenuRef]);

  return (
    <KeylineCard
      className={cx(documentCardStyles, keylineCardStyles)}
      ref={mergedRef}
      data-loaded-search-json
      data-id={doc.uuid}
    >
      {scrollTriggerRef && docIndex === 0 && <div ref={scrollTriggerRef} />}
      <ScrolledJSONEditor
        doc={doc}
        key={doc.uuid}
        namespace={namespace}
        editable={isEditable}
        isTimeSeries={isTimeSeries}
        copyToClipboard={copyToClipboard}
        removeDocument={removeDocument}
        replaceDocument={replaceDocument}
        updateDocument={updateDocument}
        openInsertDocumentDialog={openInsertDocumentDialog}
      />
    </KeylineCard>
  );
};

export { DocumentJsonViewItem };
