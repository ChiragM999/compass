import React, { useContext, useMemo } from 'react';
import HadronDocument from '@mongodb-js/hadron-document';
import { DocumentList, RenderInView } from '@mongodb-js/compass-components';
import type { BSONObject } from '../stores/crud-store';
import type { EditableDocumentProps } from './editable-document';
import EditableDocument from './editable-document';
import type { ReadonlyDocumentProps } from './readonly-document';
import ReadonlyDocument from './readonly-document';
import {
  countChosenFields,
  estimateDocumentHeight,
} from './estimate-document-height';

export type DocumentProps = {
  doc: HadronDocument | BSONObject;
  editable: boolean;
  /** Render a read-only document only once it is near the visible area */
  lazy?: boolean;
  isTimeSeries?: boolean;
  onUpdateQuery?: (field: string, value: unknown) => void;
  query?: BSONObject | (() => Record<string, unknown> | undefined);
} & Omit<EditableDocumentProps, 'doc' | 'expandAll'> &
  Pick<ReadonlyDocumentProps, 'copyToClipboard' | 'openInsertDocumentDialog'>;

function isHadronDocument(
  doc: HadronDocument | BSONObject
): doc is HadronDocument {
  // COMPASS-5872 If doc is a plain js object rather than an instance of hadron-document Document
  // it may have an isRoot prop, which would cause the isRoot() to throw an error.
  return typeof doc?.isRoot === 'function' && !!doc.isRoot();
}

function toHadronDocument(doc: HadronDocument | BSONObject): HadronDocument {
  return isHadronDocument(doc) ? doc : new HadronDocument(doc);
}

function countFields(doc: HadronDocument | BSONObject): number {
  return isHadronDocument(doc)
    ? doc.elements.size
    : Object.keys(doc ?? {}).length;
}

function makeLazyDocument(
  source: HadronDocument | BSONObject
): () => HadronDocument {
  let doc: HadronDocument | undefined;
  return () => (doc ??= toHadronDocument(source));
}

const Document = (props: DocumentProps) => {
  'use no memo';

  // The document model can add or remove fields without changing object identity.
  const {
    editable,
    lazy = true,
    isTimeSeries,
    copyToClipboard,
    openInsertDocumentDialog,
    doc: _doc,
    onUpdateQuery,
    query,
  } = props;

  const layout = useContext(DocumentList.DocumentFieldsContext);
  const getDoc = useMemo(() => makeLazyDocument(_doc), [_doc]);

  if (!editable) {
    const render = () => (
      <ReadonlyDocument
        doc={getDoc()}
        copyToClipboard={copyToClipboard}
        onUpdateQuery={onUpdateQuery}
        query={query}
      />
    );
    return lazy ? (
      <RenderInView
        estimatedHeight={
          layout?.only
            ? estimateDocumentHeight(
                Math.max(1, countChosenFields(_doc, layout.fields)),
                Infinity,
                true
              )
            : estimateDocumentHeight(countFields(_doc))
        }
      >
        {render}
      </RenderInView>
    ) : (
      render()
    );
  }

  const doc = getDoc();

  if (isTimeSeries) {
    return (
      <ReadonlyDocument
        doc={doc}
        copyToClipboard={copyToClipboard}
        openInsertDocumentDialog={(doc, cloned) => {
          void openInsertDocumentDialog?.(doc, cloned);
        }}
        onUpdateQuery={onUpdateQuery}
        query={query}
      />
    );
  }

  return (
    <EditableDocument
      {...props}
      doc={doc}
      onUpdateQuery={onUpdateQuery}
      query={query}
    />
  );
};

export default React.memo(Document);
