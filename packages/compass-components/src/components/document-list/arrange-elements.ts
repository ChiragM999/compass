import type { Element } from '@mongodb-js/hadron-document';

export function arrangeElements(
  elements: readonly Element[],
  fields: readonly string[],
  fixed: readonly Element[] | undefined
): { chosen: Element[]; rest: Element[] } {
  if (
    !fixed &&
    fields.every((field, index) => elements[index]?.currentKey === field)
  ) {
    return {
      chosen: elements.slice(0, fields.length),
      rest: elements.slice(fields.length),
    };
  }
  const positions = new Map(
    (fixed ?? fields).map((key, index) => [key, index])
  );
  const groups = new Map<number, Element[]>();
  const rest: Element[] = [];
  let previousGroup: Element[] | undefined;
  for (const element of elements) {
    const position = positions.get(
      fixed ? element : String(element.currentKey)
    );
    if (position !== undefined) {
      previousGroup = [element];
      groups.set(position, previousGroup);
    } else if (fixed && previousGroup && element.isAdded()) {
      previousGroup.push(element);
    } else {
      rest.push(element);
      previousGroup = undefined;
    }
  }
  const chosen: Element[] = [];
  for (let i = 0; i < positions.size; i++) {
    const group = groups.get(i);
    if (group) chosen.push(...group);
  }
  return { chosen, rest };
}
