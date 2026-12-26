import React, {
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { css, cx } from '@leafygreen-ui/emotion';
import { palette } from '@leafygreen-ui/palette';
import { spacing } from '@leafygreen-ui/tokens';
import { rgba } from 'polished';

import {
  DndContext,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import type { UniqueIdentifier } from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
} from '@dnd-kit/sortable';

import { useDarkMode } from '../../hooks/use-theme';
import type { FocusState } from '../../hooks/use-focus-hover';
import { FocusStates, useFocusState } from '../../hooks/use-focus-hover';
import { Icon, IconButton } from '../leafygreen';
import { mergeProps } from '../../utils/merge-props';

import type { Tab, WorkspaceTabCoreProps } from './tab';
import type { WorkspaceTabSplitAction, WorkspaceTabsSplit } from './split-tabs';
import {
  SplitDropZones,
  getDropSide,
  getSplitSide,
  tabsCollisionDetection,
} from './split-tabs';

export const scrollbarThumbLightTheme = rgba(palette.gray.base, 0.65);
export const scrollbarThumbDarkTheme = rgba(palette.gray.base, 0.65);

const tabsContainerStyles = css({
  margin: 0,
  padding: 0,
  flexShrink: 0, // Don't shrink when the tab contents tries to grow.
  position: 'relative',
  overflow: 'overlay',
  whiteSpace: 'nowrap',
  '::-webkit-scrollbar': {
    ':horizontal': {
      height: spacing[100],
    },
  },
  minHeight: 'var(--workspace-tab-strip-min-height, 36px)',
});

const tabsContainerLightStyles = css({
  background: palette.gray.light3,
  boxShadow: `inset 0px -1px 0 0 ${palette.gray.light2}`,
  '::-webkit-scrollbar-thumb': {
    backgroundColor: scrollbarThumbLightTheme,
  },
});

const tabsContainerDarkStyles = css({
  backgroundColor: palette.gray.dark3,
  boxShadow: `inset 0px -1px 0 0 ${palette.gray.dark2}`,
  '::-webkit-scrollbar-thumb': {
    backgroundColor: scrollbarThumbDarkTheme,
  },
});

const tabsListContainerStyles = css({
  display: 'flex',
  flexDirection: 'row',
});

const tabsListStyles = css({
  display: 'inline-flex',
});

const newTabContainerStyles = css({
  flex: 'none',
  alignSelf: 'center',
});

const createNewTabButtonStyles = css({
  margin: `var(--workspace-new-tab-margin, ${spacing[100]}px)`,
});

const sortableItemContainerStyles = css({
  display: 'inline-flex',
});

function useTabListKeyboardNavigation<HTMLDivElement>({
  tabsCount,
  onSelectTab,
  selectedTabIndex,
}: {
  tabsCount: number;
  onSelectTab: (tabIndex: number) => void;
  selectedTabIndex: number;
}): [React.HTMLProps<HTMLDivElement>] {
  const onKeyDown = useCallback(
    (evt: React.KeyboardEvent<HTMLDivElement>) => {
      if (evt.altKey || evt.ctrlKey) return;
      let nextTabbable = -1;

      if (evt.key === 'ArrowLeft') {
        evt.stopPropagation();
        nextTabbable = selectedTabIndex - 1;
      }

      if (evt.key === 'ArrowRight') {
        evt.stopPropagation();
        nextTabbable = selectedTabIndex + 1;
      }

      if (evt.key === 'Home') {
        evt.preventDefault();
        evt.stopPropagation();
        // Select the first tab.
        nextTabbable = 0;
      }

      if (evt.key === 'End') {
        evt.preventDefault();
        evt.stopPropagation();
        // Select the last tab.
        nextTabbable = tabsCount - 1;
      }

      if (
        tabsCount > 0 &&
        nextTabbable !== selectedTabIndex &&
        nextTabbable >= 0 &&
        nextTabbable < tabsCount
      ) {
        onSelectTab(nextTabbable);
      }
    },
    [selectedTabIndex, tabsCount, onSelectTab]
  );

  return [{ onKeyDown }];
}

type TabItem = {
  id: string;
  /** Short name of the tab, for the places that can't show the tab itself */
  label?: string;
  subtitle?: string;
  glyph?: React.ComponentProps<typeof Icon>['glyph'];
  renderTab: (props: WorkspaceTabCoreProps) => ReturnType<typeof Tab>;
};

type SplitProps = {
  split?: WorkspaceTabsSplit | null;
  onSplitAction?: (action: WorkspaceTabSplitAction, tabIndex: number) => void;
};

type SortableItemProps = SplitProps & {
  tab: TabItem;
  index: number;
  selectedTabIndex: number;
  activeId: UniqueIdentifier | null;
  onSelect: (tabIndex: number) => void;
  onDuplicate: (tabIndex: number) => void;
  onClose: (tabIndex: number) => void;
  onCloseAllOthers: (tabIndex: number) => void;
};

type SortableListProps = SplitProps & {
  splitContainerRef?: React.RefObject<HTMLElement>;
  tabs: TabItem[];
  selectedTabIndex: number;
  onMove: (oldTabIndex: number, newTabIndex: number) => void;
  onSelect: (tabIndex: number) => void;
  onDuplicate: (tabIndex: number) => void;
  onClose: (tabIndex: number) => void;
  onCloseAllOthers: (tabIndex: number) => void;
};

type WorkspaceTabsProps = SplitProps & {
  onToggleSplit?: () => void;
  focused?: boolean;
  onPreviewSelect?: (index: number) => void;
  /** Element that shows the tab contents, accepts dragged tabs */
  splitContainerRef?: React.RefObject<HTMLElement>;
  'aria-label': string;
  onCreateNewTab: () => void;
  onSelectTab: (tabIndex: number) => void;
  onSelectNextTab: () => void;
  onSelectPrevTab: () => void;
  onDuplicateTab: (tabIndex: number) => void;
  onCloseTab: (tabIndex: number) => void;
  onReopenTab?: () => void;
  onCloseAllOtherTabs: (tabIndex: number) => void;
  onMoveTab: (oldTabIndex: number, newTabIndex: number) => void;
  tabs: TabItem[];
  selectedTabIndex: number;
};

export function useRovingTabIndex<T extends HTMLElement = HTMLElement>({
  currentTabbable,
}: {
  currentTabbable: number;
}): React.HTMLProps<T> {
  const rootNode = useRef<T | null>(null);
  const [focusProps, focusState] = useFocusState();

  const focusTabbable = useCallback(() => {
    const selector = `[role="tab"]:nth-child(${
      currentTabbable + 1 /* nth child starts at 1. */
    })`;
    rootNode.current?.querySelector<T>(selector)?.focus();
  }, [rootNode, currentTabbable]);

  useEffect(() => {
    if (
      (
        [
          FocusStates.Focus,
          FocusStates.FocusVisible,
          FocusStates.FocusWithin,
          FocusStates.FocusWithinVisible,
        ] as FocusState[]
      ).includes(focusState)
    ) {
      focusTabbable();
    }
  }, [focusState, focusTabbable]);

  return { ref: rootNode, ...focusProps };
}

const SortableList = ({
  tabs,
  onMove,
  onSelect,
  selectedTabIndex,
  onDuplicate,
  onClose,
  onCloseAllOthers,
  split,
  onSplitAction,
  splitContainerRef,
}: SortableListProps) => {
  const items = tabs.map((tab) => tab.id);
  const [activeId, setActiveId] = useState<UniqueIdentifier | null>(null);
  const [dropContainer, setDropContainer] = useState<HTMLElement | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, {
      // Require the mouse to move by 10 pixels before activating.
      activationConstraint: {
        distance: 10,
      },
    }),
    useSensor(TouchSensor, {
      // Press delay of 250ms, with tolerance of 5px of movement.
      activationConstraint: {
        delay: 250,
        tolerance: 5,
      },
    })
  );

  const onSortEnd = useCallback(
    ({
      oldIndex,
      newIndex,
    }: {
      oldIndex: UniqueIdentifier;
      newIndex: UniqueIdentifier;
    }) => {
      const from = tabs.findIndex((tab) => tab.id === oldIndex);
      const to = tabs.findIndex((tab) => tab.id === newIndex);
      onMove(from, to);
    },
    [onMove, tabs]
  );

  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      collisionDetection={tabsCollisionDetection}
      onDragStart={({ active }) => {
        if (!active) {
          return;
        }

        setActiveId(active.id);
        setDropContainer(splitContainerRef?.current ?? null);
      }}
      onDragEnd={({ active, over, activatorEvent, delta }) => {
        setActiveId(null);
        const strip =
          split && activatorEvent instanceof MouseEvent
            ? document
                .elementFromPoint(
                  activatorEvent.clientX + delta.x,
                  activatorEvent.clientY + delta.y
                )
                ?.closest<HTMLElement>('[data-strip-side]')?.dataset.stripSide
            : undefined;
        const side =
          strip && strip !== split?.activeSide ? strip : getDropSide(over?.id);
        if (side) {
          onSplitAction?.(
            side === 'left' ? 'split-left' : 'split-right',
            tabs.findIndex((tab) => tab.id === active.id)
          );
          return;
        }
        if (over && active.id !== over.id) {
          onSortEnd({ oldIndex: active.id, newIndex: over.id });
        }
      }}
      onDragCancel={() => setActiveId(null)}
    >
      <SortableContext items={items} strategy={horizontalListSortingStrategy}>
        <div className={sortableItemContainerStyles}>
          {tabs.map((tab: TabItem, index: number) => (
            <SortableItem
              key={tab.id}
              index={index}
              tab={tab}
              activeId={activeId}
              onSelect={onSelect}
              onDuplicate={onDuplicate}
              onClose={onClose}
              onCloseAllOthers={onCloseAllOthers}
              selectedTabIndex={selectedTabIndex}
              split={split}
              onSplitAction={onSplitAction}
            />
          ))}
        </div>
      </SortableContext>
      {activeId !== null && onSplitAction && dropContainer && (
        <SplitDropZones
          container={dropContainer}
          tabs={tabs}
          draggedTabId={activeId}
          selectedTabId={tabs[selectedTabIndex]?.id}
          split={split}
        />
      )}
    </DndContext>
  );
};

const SortableItem = ({
  tab: { id: tabId, renderTab },
  index,
  selectedTabIndex,
  activeId,
  onSelect,
  onDuplicate,
  onClose,
  onCloseAllOthers,
  split,
  onSplitAction,
}: SortableItemProps) => {
  const onTabSelected = useCallback(() => {
    onSelect(index);
  }, [onSelect, index]);

  const onTabDuplicated = useCallback(() => {
    onDuplicate(index);
  }, [onDuplicate, index]);

  const onTabClosed = useCallback(() => {
    onClose(index);
  }, [onClose, index]);

  const onAllOthersTabsClosed = useCallback(() => {
    onCloseAllOthers(index);
  }, [onCloseAllOthers, index]);

  const onTabSplitAction = useCallback(
    (action: WorkspaceTabSplitAction) => {
      onSplitAction?.(action, index);
    },
    [onSplitAction, index]
  );

  const isSelected = useMemo(
    () => selectedTabIndex === index,
    [selectedTabIndex, index]
  );

  const isDragging = useMemo(() => tabId === activeId, [tabId, activeId]);

  return renderTab({
    isSelected,
    isDragging,
    tabContentId: tabId,
    onSelect: onTabSelected,
    onDuplicate: onTabDuplicated,
    onClose: onTabClosed,
    onCloseAllOthers: onAllOthersTabsClosed,
    splitSide: getSplitSide(tabId, isSelected, split),
    onSplitAction: onSplitAction && onTabSplitAction,
  });
};

export function hasOpenWorkspaceDialog() {
  const dialogs = document.querySelectorAll(
    'dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]'
  );
  return Array.from(dialogs).some((dialog) => {
    if (dialog.closest('dialog:not([open]), [hidden], [aria-hidden="true"]')) {
      return false;
    }
    for (let node: Element | null = dialog; node; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden')
        return false;
    }
    return true;
  });
}

function WorkspaceTabs({
  'aria-label': ariaLabel,
  focused = true,
  onToggleSplit,
  onPreviewSelect,
  onCreateNewTab,
  onDuplicateTab,
  onCloseTab,
  onReopenTab,
  onCloseAllOtherTabs,
  onMoveTab,
  onSelectTab,
  onSelectNextTab,
  onSelectPrevTab,
  tabs,
  selectedTabIndex,
  split,
  onSplitAction,
  splitContainerRef,
}: WorkspaceTabsProps) {
  const darkMode = useDarkMode();
  const rovingFocusProps = useRovingTabIndex<HTMLDivElement>({
    currentTabbable: selectedTabIndex,
  });
  const [navigationProps] = useTabListKeyboardNavigation<HTMLDivElement>({
    selectedTabIndex,
    onSelectTab,
    tabsCount: tabs.length,
  });

  const tabContainerProps = mergeProps<HTMLDivElement>(
    rovingFocusProps,
    navigationProps
  );

  const strip = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const priorFocus = useRef<HTMLElement | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const index = tabs.findIndex((t) => t.id === target);
  const choose = (i: number) => {
    setTarget(null);
    if (tabs[i]) (onPreviewSelect ?? onSelectTab)(i);
  };
  const handlers = useRef<{
    down: (event: KeyboardEvent) => void;
    up: (event: KeyboardEvent) => void;
    cancel: () => void;
  } | null>(null);
  useLayoutEffect(() => {
    const cancel = () => {
      if (!target) return;
      setTarget(null);
      priorFocus.current?.focus({ preventScroll: true });
    };
    const down = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.getModifierState('AltGraph') ||
        !(e.ctrlKey || e.metaKey || target)
      )
        return;
      if (hasOpenWorkspaceDialog()) {
        setTarget(null);
        return;
      }
      // Sidebar tree items consume letter keys before document-level hotkeys.
      if (!e.altKey && (e.ctrlKey || e.metaKey) && !e.defaultPrevented) {
        const action = e.shiftKey
          ? e.code === 'BracketRight'
            ? onSelectNextTab
            : e.code === 'BracketLeft'
              ? onSelectPrevTab
              : e.code === 'KeyT'
                ? onReopenTab
                : undefined
          : e.code === 'KeyT'
            ? onCreateNewTab
            : e.code === 'KeyW'
              ? () => onCloseTab(selectedTabIndex)
              : undefined;
        if (action) {
          e.preventDefault();
          e.stopPropagation();
          setTarget(null);
          action();
          return;
        }
      }
      if (e.key === 'Escape' && target) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      const isArrow =
        target !== null && (e.key === 'ArrowDown' || e.key === 'ArrowUp');
      if (
        !(isArrow || (e.key === 'Tab' && e.ctrlKey)) ||
        e.altKey ||
        e.metaKey ||
        !tabs.length
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (!target && document.activeElement instanceof HTMLElement)
        priorFocus.current = document.activeElement;
      const back = isArrow ? e.key === 'ArrowUp' : e.shiftKey;
      setTarget((previous) => {
        const i = tabs.findIndex((t) => t.id === previous);
        return tabs[
          ((i < 0 ? selectedTabIndex : i) + (back ? -1 : 1) + tabs.length) %
            tabs.length
        ].id;
      });
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Control' && target) {
        if (hasOpenWorkspaceDialog()) setTarget(null);
        else choose(index);
      }
    };
    handlers.current = { down, up, cancel };
  });
  useEffect(() => {
    if (!focused) {
      setTarget(null);
      return;
    }
    const down = (event: KeyboardEvent) => handlers.current?.down(event);
    const up = (event: KeyboardEvent) => handlers.current?.up(event);
    const cancel = () => handlers.current?.cancel();
    // Window capture gives the workspace leader first refusal.
    document.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', cancel);
    };
  }, [focused]);
  const previewing = target !== null;
  useEffect(() => {
    if (!previewing) return;
    const cancelIfModal = () => {
      if (hasOpenWorkspaceDialog()) setTarget(null);
    };
    const observer = new MutationObserver(cancelIfModal);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        'open',
        'role',
        'aria-modal',
        'aria-hidden',
        'hidden',
        'style',
        'class',
      ],
    });
    cancelIfModal();
    return () => observer.disconnect();
  }, [previewing]);
  useEffect(() => {
    list.current?.focus({ preventScroll: true });
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [target]);
  const bounds = target ? strip.current?.getBoundingClientRect() : null;
  const pane = target
    ? splitContainerRef?.current?.getBoundingClientRect()
    : null;
  return (
    <div
      ref={strip}
      className={cx(
        tabsContainerStyles,
        darkMode ? tabsContainerDarkStyles : tabsContainerLightStyles
      )}
    >
      {focused &&
        index >= 0 &&
        bounds &&
        createPortal(
          <div
            ref={list}
            role="listbox"
            aria-label="Switch tab"
            aria-activedescendant={'preview-' + target}
            tabIndex={-1}
            className={css({
              position: 'fixed',
              transform: 'translate(-50%,-50%)',
              zIndex: 10000,
              overflowY: 'auto',
              borderRadius: 8,
              padding: 8,
              boxShadow: '0 8px 36px rgba(0,0,0,.32)',
              background: darkMode ? palette.gray.dark3 : palette.white,
              color: darkMode ? palette.white : palette.gray.dark3,
            })}
            style={{
              left: bounds.left + bounds.width / 2,
              top: pane ? pane.top + pane.height / 2 : '50%',
              width: Math.min(420, bounds.width - 24),
              maxHeight: (pane?.height ?? window.innerHeight) * 0.72,
            }}
          >
            {tabs.map((tab, i) => (
              <div
                role="option"
                key={tab.id}
                id={'preview-' + tab.id}
                aria-selected={i === index}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                className={css({
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  cursor: 'pointer',
                  padding: '8px 12px',
                  borderRadius: 5,
                  '&[aria-selected=true]': {
                    background: darkMode
                      ? palette.green.dark2
                      : palette.green.light3,
                  },
                  '&:hover': {
                    boxShadow: 'inset 0 0 0 1px ' + palette.green.base,
                  },
                })}
              >
                <Icon glyph={tab.glyph ?? 'Folder'} />
                <div
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {tab.label ?? tab.id}
                  <br />
                  <small>
                    {[
                      strip.current?.querySelectorAll<HTMLElement>(
                        '[role=tab]'
                      )[i]?.dataset.connectionName,
                      tab.subtitle,
                    ]
                      .filter(Boolean)
                      .join(' / ')}
                  </small>
                </div>
              </div>
            ))}
          </div>,
          document.body
        )}
      <div className={tabsListContainerStyles}>
        <div
          className={tabsListStyles}
          role="tablist"
          aria-label={ariaLabel}
          aria-orientation="horizontal"
          {...tabContainerProps}
        >
          <SortableList
            tabs={tabs}
            onMove={onMoveTab}
            onSelect={onSelectTab}
            onDuplicate={onDuplicateTab}
            onClose={onCloseTab}
            onCloseAllOthers={onCloseAllOtherTabs}
            selectedTabIndex={selectedTabIndex}
            split={split}
            onSplitAction={onSplitAction}
            splitContainerRef={splitContainerRef}
          />
        </div>
        <div className={newTabContainerStyles}>
          <IconButton
            className={createNewTabButtonStyles}
            aria-label="Create new tab"
            onClick={onCreateNewTab}
          >
            <Icon role="presentation" glyph="Plus" />
          </IconButton>
          {onToggleSplit && (split || tabs.length > 0) && (
            <IconButton
              aria-label={split ? 'End split view' : 'Split view'}
              onClick={onToggleSplit}
            >
              <Icon role="presentation" glyph="SplitVertical" />
            </IconButton>
          )}
        </div>
      </div>
    </div>
  );
}

export { WorkspaceTabs };
