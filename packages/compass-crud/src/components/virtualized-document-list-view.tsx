import React, { useCallback, useMemo } from 'react';
import HadronDocument from '@mongodb-js/hadron-document';
import {
  css,
  DocumentList,
  spacing,
  VirtualList,
  type VirtualListItemRenderer,
  type VirtualListRef,
} from '@mongodb-js/compass-components';

import { type BSONObject } from '../stores/crud-store';
import type { DocumentProps } from './document';
import { DocumentListViewItem } from './document-list-view-item';
import {
  countChosenFields,
  estimateDocumentHeight,
} from './estimate-document-height';

const spacingStyles = css({
  padding: spacing[400],
  paddingTop: 0,
  paddingRight: spacing[150],
});

const ALL_FIELDS: readonly string[] = [];

const estimateDocumentInitialHeight = (doc: HadronDocument) => {
  return estimateDocumentHeight(doc.elements.size);
};

type VirtualizedDocumentListViewProps = {
  docs: (HadronDocument | BSONObject)[];
  isEditable: boolean;
  initialScrollTop?: number;
  scrollTriggerRef?: React.Ref<HTMLDivElement>;
  scrollableContainerRef?: React.Ref<HTMLDivElement>;
  listRef?: VirtualListRef;
  fieldLayout?: DocumentList.DocumentFields;
  __TEST_OVERSCAN_COUNT?: number;
  __TEST_LIST_HEIGHT?: number;
} & Pick<
  DocumentProps,
  | 'isTimeSeries'
  | 'copyToClipboard'
  | 'removeDocument'
  | 'updateDocument'
  | 'openInsertDocumentDialog'
>;

const VirtualizedDocumentListView: React.FC<
  VirtualizedDocumentListViewProps
> = ({
  docs: _docs,
  isEditable,
  isTimeSeries,
  initialScrollTop,
  scrollTriggerRef,
  scrollableContainerRef,
  copyToClipboard,
  removeDocument,
  updateDocument,
  openInsertDocumentDialog,
  listRef,
  fieldLayout,
  __TEST_OVERSCAN_COUNT,
  __TEST_LIST_HEIGHT,
}) => {
  const docs = useMemo(() => {
    return _docs.map((_doc) => {
      // COMPASS-5872 If doc is a plain js object rather than an instance of hadron-document Document
      // it may have an isRoot prop, which would cause the isRoot() to throw an error.
      if (typeof _doc?.isRoot === 'function' && _doc?.isRoot()) {
        return _doc as HadronDocument;
      }
      return new HadronDocument(_doc as any);
    });
  }, [_docs]);

  const renderItem: VirtualListItemRenderer<HadronDocument> = useCallback(
    (
      doc: HadronDocument,
      docRef: React.Ref<HTMLDivElement>,
      docIndex: number
    ) => {
      return (
        <DocumentListViewItem
          doc={doc}
          docRef={docRef}
          docIndex={docIndex}
          isEditable={isEditable}
          isTimeSeries={isTimeSeries}
          scrollTriggerRef={scrollTriggerRef}
          copyToClipboard={copyToClipboard}
          removeDocument={removeDocument}
          updateDocument={updateDocument}
          openInsertDocumentDialog={openInsertDocumentDialog}
        />
      );
    },
    [
      isEditable,
      isTimeSeries,
      scrollTriggerRef,
      copyToClipboard,
      openInsertDocumentDialog,
      removeDocument,
      updateDocument,
    ]
  );

  const chosen = fieldLayout?.only ? fieldLayout.fields : undefined;
  const estimateHeight = useCallback(
    (doc: HadronDocument) => {
      if (!chosen) return estimateDocumentInitialHeight(doc);
      return estimateDocumentHeight(
        Math.max(1, countChosenFields(doc, chosen)),
        Infinity,
        true
      );
    },
    [chosen]
  );

  return (
    <DocumentList.DocumentFieldsContext.Provider value={fieldLayout ?? null}>
      <VirtualList
        items={docs}
        renderItem={renderItem}
        estimateItemInitialHeight={estimateHeight}
        estimateRevision={fieldLayout ? (chosen ?? ALL_FIELDS) : undefined}
        rowGap={spacing[200]}
        dataTestId="document-list"
        itemDataTestId="document-list-item"
        listOuterContainerClassName={spacingStyles}
        initialScrollTop={initialScrollTop}
        scrollableContainerRef={scrollableContainerRef}
        listRef={listRef}
        overScanCount={__TEST_OVERSCAN_COUNT}
        __TEST_LIST_HEIGHT={__TEST_LIST_HEIGHT}
      />
    </DocumentList.DocumentFieldsContext.Provider>
  );
};

export default VirtualizedDocumentListView;
