import React, { useCallback, useMemo } from 'react';
import { cx, VirtualGrid } from '@mongodb-js/compass-components';
import type { DiagramLinkIndex } from '../utils/diagram-navigation';
import {
  buttonStyles,
  collectionListStyles,
  collectionRowStyles,
  titleStyles,
} from './large-diagram-styles';

export const VIRTUAL_COLLECTION_LIST_LIMIT = 100;

export function chooseFirstCollection(
  event: React.KeyboardEvent<HTMLInputElement>,
  container: HTMLElement | null
) {
  if (event.key !== 'ArrowDown' && event.key !== 'Enter') return;
  const first = container?.querySelector<HTMLButtonElement>(
    '[data-testid="diagram-collection-row"]'
  );
  if (!first) return;
  event.preventDefault();
  if (event.key === 'ArrowDown') first.focus();
  else first.click();
}

export function filterDiagramCollections(namespaces: string[], query: string) {
  const search = query.trim().toLowerCase();
  return search
    ? namespaces.filter((ns) => ns.toLowerCase().includes(search))
    : namespaces;
}

export function DiagramCollectionList({
  index,
  current,
  onChoose,
  query = '',
  namespaces = index.sorted,
  rowTestId = 'diagram-collection-row',
  itemHeight = 28,
}: {
  index: DiagramLinkIndex;
  current?: string;
  onChoose: (ns: string, origin: HTMLElement) => void;
  query?: string;
  namespaces?: string[];
  rowTestId?: string;
  itemHeight?: number;
}) {
  const filtered = useMemo(
    () => filterDiagramCollections(namespaces, query),
    [namespaces, query]
  );

  const renderRow = useCallback(
    (ns: string, tabIndex?: number, virtualIndex?: number) => {
      const item = index.collections.get(ns);
      if (!item) return null;
      return (
        <button
          key={ns}
          type="button"
          className={cx(buttonStyles, collectionRowStyles)}
          data-testid={rowTestId}
          data-namespace={ns}
          data-vlist-item-idx={virtualIndex}
          tabIndex={tabIndex}
          style={{ height: itemHeight }}
          aria-current={ns === current || undefined}
          aria-label={`${item.name}, ${item.count} links`}
          title={item.name}
          onClick={(event) => onChoose(ns, event.currentTarget)}
        >
          <span className={titleStyles}>{item.name}</span>
          <span>{item.count}</span>
        </button>
      );
    },
    [index, current, onChoose, rowTestId, itemHeight]
  );
  const renderVirtualRow = useCallback(
    ({
      index: row,
      tabIndex,
      'data-vlist-item-idx': virtualIndex,
    }: {
      index: number;
      tabIndex?: number;
      'data-vlist-item-idx': number;
    }) => (
      <div role="gridcell">
        {renderRow(filtered[row], tabIndex, virtualIndex)}
      </div>
    ),
    [filtered, renderRow]
  );

  return filtered.length >= VIRTUAL_COLLECTION_LIST_LIMIT ? (
    <VirtualGrid
      key={query}
      aria-label="Collections"
      data-testid="diagram-collection-list"
      itemMinWidth={120}
      itemHeight={itemHeight}
      itemsCount={filtered.length}
      colCount={1}
      renderItem={renderVirtualRow}
    />
  ) : (
    <div
      className={collectionListStyles}
      role="group"
      aria-label="Collections"
      data-testid="diagram-collection-list"
    >
      {filtered.length
        ? filtered.map((ns) => renderRow(ns))
        : 'No matching collections'}
    </div>
  );
}
