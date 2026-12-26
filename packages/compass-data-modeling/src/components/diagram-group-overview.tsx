import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { cx, TextInput, useDarkMode } from '@mongodb-js/compass-components';
import {
  MAX_OVERVIEW_PNG_CARDS,
  type CurrentDiagramPngView,
} from '../services/export-current-diagram-view';
import type {
  DiagramLinkIndex,
  groupDiagramCollections,
} from '../utils/diagram-navigation';
import {
  DiagramCollectionList,
  chooseFirstCollection,
  filterDiagramCollections,
  VIRTUAL_COLLECTION_LIST_LIMIT,
} from './diagram-collection-list';
import { diagramScrollbarStyles } from './diagram-scrollbar-styles';
import {
  buttonStyles,
  cardStyles,
  darkStyles,
  groupCountStyles,
  groupHeadingStyles,
  groupStyles,
  groupCollectionStyles,
  groupListStyles,
  overviewGridStyles,
  overviewSearchStyles,
  overviewSearchResultsStyles,
  overviewStyles,
  quietStyles,
  searchStyles,
  titleStyles,
  viewStyles,
} from './large-diagram-styles';

type Group = ReturnType<typeof groupDiagramCollections>[number];

export function DiagramGroupOverview({
  index,
  groups,
  current,
  pngViewRef,
  onChoose,
}: {
  index: DiagramLinkIndex;
  groups: Group[];
  current?: string;
  pngViewRef: React.Ref<() => CurrentDiagramPngView | undefined>;
  onChoose: (ns: string) => void;
}) {
  const dark = useDarkMode();
  const [open, setOpen] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [query, setQuery] = useState('');
  const allGroups = useRef<HTMLButtonElement>(null);
  const groupGrid = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const active = groups.find((group) => group.id === open);
  const highlighted = hovered ?? focused;
  const highlightedGroup = groups.find((group) => group.id === highlighted);
  useEffect(() => {
    if (!restoreFocus.current) return;
    restoreFocus.current = false;
    if (active) allGroups.current?.focus();
    else groupGrid.current?.querySelector('button')?.focus();
  }, [active]);

  useImperativeHandle(pngViewRef, () => () => {
    const groupCard = (group: Group) => ({
      label: group.name,
      detail: `${group.collections.length} collections`,
    });
    const collectionSection = (heading: string, namespaces: string[]) => ({
      heading,
      total: namespaces.length,
      cards: namespaces.slice(0, MAX_OVERVIEW_PNG_CARDS).flatMap((ns) => {
        const item = index.collections.get(ns);
        return item
          ? [{ label: item.name, detail: `${item.count} links` }]
          : [];
      }),
    });
    if (query.trim()) {
      return {
        kind: 'Overview',
        name: 'Search results',
        sections: [
          collectionSection(
            'Search results',
            filterDiagramCollections(index.sorted, query)
          ),
        ],
      };
    }
    if (active) {
      const linked = groups.filter(({ id }) => active.linkedGroups.has(id));
      return {
        kind: 'Overview',
        name: active.name,
        sections: [
          collectionSection(
            `${active.name} · ${active.collections.length} collections`,
            active.collections
          ),
          ...(linked.length
            ? [
                {
                  heading: 'Linked groups',
                  cards: linked.map(groupCard),
                  total: linked.length,
                },
              ]
            : []),
        ],
      };
    }
    return {
      kind: 'Overview',
      sections: [
        {
          heading: `${index.collections.size} collections in ${groups.length} groups`,
          cards: groups.map(groupCard),
          total: groups.length,
        },
      ],
    };
  });

  function openGroup(id?: string) {
    restoreFocus.current = true;
    setOpen(id);
    setHovered(undefined);
    setFocused(undefined);
  }

  function renderGroup(group: Group, linked?: boolean) {
    return (
      <button
        type="button"
        key={group.id}
        data-testid={linked ? 'diagram-linked-group' : 'diagram-group-card'}
        data-group={group.id}
        data-highlighted={group.id === highlighted || undefined}
        data-dimmed={
          (!!highlightedGroup &&
            !linked &&
            group.id !== highlighted &&
            !highlightedGroup.linkedGroups.has(group.id)) ||
          undefined
        }
        data-linked={
          linked || highlightedGroup?.linkedGroups.has(group.id) || undefined
        }
        className={cx(buttonStyles, cardStyles, groupStyles)}
        aria-label={`Group ${group.name}, ${group.collections.length} collections`}
        title={group.name}
        onMouseEnter={() => setHovered(group.id)}
        onMouseLeave={() => setHovered(undefined)}
        onFocus={() => setFocused(group.id)}
        onBlur={() => setFocused(undefined)}
        onClick={() => openGroup(group.id)}
      >
        <strong className={titleStyles}>{group.name}</strong>
        <span className={groupCountStyles}>
          {group.collections.length} collections
        </span>
      </button>
    );
  }

  return (
    <section
      aria-label="Diagram overview"
      data-testid="diagram-view-overview"
      className={cx(viewStyles, dark && darkStyles, diagramScrollbarStyles)}
    >
      <div
        ref={content}
        className={cx(
          overviewStyles,
          query.trim() && overviewSearchResultsStyles
        )}
      >
        <div className={overviewSearchStyles}>
          <TextInput
            className={searchStyles}
            aria-label="Search all collections"
            placeholder="Search all collections"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => chooseFirstCollection(event, content.current)}
          />
        </div>
        {query.trim() ? (
          <DiagramCollectionList
            index={index}
            current={current}
            onChoose={onChoose}
            query={query}
          />
        ) : active ? (
          <>
            <h2 className={groupHeadingStyles}>
              <button
                ref={allGroups}
                type="button"
                className={cx(buttonStyles, quietStyles)}
                aria-label="All groups"
                onClick={() => openGroup()}
              >
                ‹ All groups
              </button>
              {active.name} · {active.collections.length} collections
            </h2>
            {active.collections.length >= VIRTUAL_COLLECTION_LIST_LIMIT ? (
              <div
                className={groupListStyles}
                role="group"
                aria-label="Group collections"
              >
                <DiagramCollectionList
                  index={index}
                  current={current}
                  namespaces={active.collections}
                  onChoose={onChoose}
                  rowTestId="diagram-group-collection"
                  itemHeight={46}
                />
              </div>
            ) : (
              <div
                className={overviewGridStyles}
                aria-label="Group collections"
                role="group"
              >
                {active.collections.map((ns) => {
                  const item = index.collections.get(ns);
                  return (
                    item && (
                      <button
                        key={ns}
                        type="button"
                        className={cx(
                          buttonStyles,
                          cardStyles,
                          groupStyles,
                          groupCollectionStyles
                        )}
                        data-testid="diagram-group-collection"
                        data-namespace={ns}
                        aria-current={ns === current || undefined}
                        title={item.name}
                        onClick={() => onChoose(ns)}
                      >
                        <span className={titleStyles}>{item.name}</span>
                        <span className={groupCountStyles}>
                          {item.count} links
                        </span>
                      </button>
                    )
                  );
                })}
              </div>
            )}
            <h3 className={groupHeadingStyles}>
              {active.linkedGroups.size ? 'Linked groups' : 'No linked groups'}
            </h3>
            <div className={overviewGridStyles}>
              {groups
                .filter(({ id }) => active.linkedGroups.has(id))
                .map((group) => renderGroup(group, true))}
            </div>
          </>
        ) : (
          <>
            <h2 className={groupHeadingStyles}>
              {index.collections.size} collections in {groups.length} groups
            </h2>
            <div className={overviewGridStyles} ref={groupGrid}>
              {groups.map((group) => renderGroup(group))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
