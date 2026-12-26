import type { Document, Element } from '@mongodb-js/hadron-document';
import type { DocumentList } from '@mongodb-js/compass-components';
import { canRevealChildren } from '../utils/search-field';

function showThrough(owner: Document | Element, index: number) {
  if (index >= owner.maxVisibleElementsCount) {
    owner.setMaxVisibleElementsCount(Math.ceil((index + 1) / 25) * 25);
  }
}

export function revealLoadedField(
  doc: Document,
  path: readonly (string | number)[],
  layout: DocumentList.DocumentFields
): Element | undefined {
  if (!canRevealChildren(doc.elements)) return;
  const first = doc.get(String(path[0]));
  if (!first) return;
  if (layout.only && !layout.fields.includes(String(path[0]))) {
    layout.setRevealed(doc, true);
  } else if (!layout.only) {
    const elements = [...doc.elements];
    const chosen = new Set(layout.fields);
    const ordered = [
      ...layout.fields.flatMap((key) => doc.get(key) ?? []),
      ...elements.filter((element) => !chosen.has(String(element.currentKey))),
    ];
    showThrough(doc, ordered.indexOf(first));
  }

  let field = first;
  for (const key of path.slice(1)) {
    if (typeof key === 'number' && key >= 1000) break;
    const children = field.elements;
    if (!children || !canRevealChildren(children)) break;
    const child = children.get(key);
    if (!child) break;
    if (!field.expanded) field.expand();
    showThrough(field, [...children].indexOf(child));
    field = child;
  }
  return field;
}
