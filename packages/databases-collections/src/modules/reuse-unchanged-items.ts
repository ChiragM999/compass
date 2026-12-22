import isEqual from 'lodash/isEqual';

export function reuseUnchangedItems<T extends { _id: string }>(
  previous: T[],
  next: T[]
): T[] {
  const previousById = new Map(
    previous.map((item): [string, T] => [item._id, item])
  );
  const items = next.map((item) => {
    const previousItem = previousById.get(item._id);
    return previousItem && isEqual(previousItem, item) ? previousItem : item;
  });
  return items.length === previous.length &&
    items.every((item, index) => item === previous[index])
    ? previous
    : items;
}
