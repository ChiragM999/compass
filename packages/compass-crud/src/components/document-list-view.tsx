import React from 'react';
import { KeylineCard, css, cx, spacing } from '@mongodb-js/compass-components';

import type HadronDocument from '@mongodb-js/hadron-document';
import type { BSONObject } from '../stores/crud-store';
import type { DocumentProps } from './document';
import Document from './document';
import { documentCardStyles } from './document-card-styles';

const listStyles = css({
  listStyle: 'none',
  position: 'relative',
  width: '100%',
});

const listItemStyles = css({
  position: 'relative',
  marginBottom: spacing[200],

  '&:last-child': {
    marginBottom: 0,
    borderBottom: '0 solid transparent',
  },
});

export type DocumentListViewProps = {
  docs: (HadronDocument | BSONObject)[];
  className?: string;
  isEditable: boolean;
} & Pick<
  DocumentProps,
  | 'isTimeSeries'
  | 'copyToClipboard'
  | 'removeDocument'
  | 'updateDocument'
  | 'openInsertDocumentDialog'
>;

/**
 * Represents the list view of the documents tab.
 */
class DocumentListView extends React.Component<DocumentListViewProps> {
  /**
   * Get the document list item components.
   *
   * @param {Array} docs - The raw documents.
   *
   * @return {Array} The document list item components.
   */
  renderDocuments() {
    return this.props.docs.map((doc, index) => {
      return (
        <li
          className={listItemStyles}
          data-testid="document-list-item"
          key={index}
        >
          <KeylineCard className={documentCardStyles}>
            <Document
              doc={doc}
              editable={this.props.isEditable}
              isTimeSeries={this.props.isTimeSeries}
              copyToClipboard={this.props.copyToClipboard}
              removeDocument={this.props.removeDocument}
              updateDocument={this.props.updateDocument}
              openInsertDocumentDialog={this.props.openInsertDocumentDialog}
            />
          </KeylineCard>
        </li>
      );
    });
  }

  /**
   * Render the document list view.
   *
   * @returns {React.Component} The component.
   */
  render() {
    return (
      <ol
        className={cx(listStyles, this.props.className)}
        data-testid="document-list"
      >
        {this.renderDocuments()}
      </ol>
    );
  }

  static displayName = 'DocumentListView';
}
export default DocumentListView;
