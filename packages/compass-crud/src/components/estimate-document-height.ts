import HadronDocument from '@mongodb-js/hadron-document';
import { spacing } from '@mongodb-js/compass-components';
import type { BSONObject } from '../stores/crud-store';
import {
  documentPaddingTop,
  documentPaddingBottom,
} from './document-card-styles';

export function countChosenFields(
  doc: HadronDocument | BSONObject,
  chosen: readonly string[]
) {
  if (!(doc instanceof HadronDocument)) {
    return chosen.filter((field) =>
      Object.prototype.hasOwnProperty.call(doc, field)
    ).length;
  }
  const source = doc.elements.untouchedSource;
  return chosen.filter((field) =>
    source
      ? Object.prototype.hasOwnProperty.call(source, field)
      : !!doc.get(field)
  ).length;
}

export const estimateDocumentHeight = (
  fieldCount: number,
  limit = 25,
  onlyChosen = false
) => {
  const keylineCardBorder = spacing[25] + spacing[25];
  // top and bottom padding taken up by the document card
  const occupiedStaticSizePerItem = documentPaddingTop + documentPaddingBottom;
  // total size occupied by the "Show more fields" button whenever visible
  const showMoreButtonSize = onlyChosen
    ? spacing[500]
    : limit < fieldCount
      ? spacing[400] + spacing[200]
      : 0;
  // total size occupied by initially rendered fields
  const visibleFieldsSize =
    Math.min(limit, fieldCount) * (spacing[400] + spacing[25]);

  return (
    keylineCardBorder +
    occupiedStaticSizePerItem +
    showMoreButtonSize +
    visibleFieldsSize
  );
};
