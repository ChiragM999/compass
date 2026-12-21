import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDndMonitor, useDroppable } from '@dnd-kit/core';
import type { CollisionDetection } from '@dnd-kit/core';
import { pointerWithin, rectIntersection } from '@dnd-kit/core';
import { css, cx } from '@leafygreen-ui/emotion';
import { palette } from '@leafygreen-ui/palette';
import { spacing } from '@leafygreen-ui/tokens';
import { rgba } from 'polished';
import type { ContextMenuItem } from '../context-menu';

type SplitSide = 'left' | 'right';

/** Which tabs are shown side by side, the selected one is always one of them */
export type WorkspaceTabsSplit = {
  otherTabId: string | null;
  activeSide: SplitSide;
};

export type WorkspaceTabSplitAction =
  | 'split-left'
  | 'split-right'
  | 'duplicate-left'
  | 'duplicate-right'
  | 'swap-sides'
  | 'end-split';

export function getSplitSide(
  tabId: string,
  isSelected: boolean,
  split?: WorkspaceTabsSplit | null
): SplitSide | undefined {
  if (!split) {
    return undefined;
  }
  if (isSelected) {
    return split.activeSide;
  }
  if (tabId === split.otherTabId) {
    return split.activeSide === 'left' ? 'right' : 'left';
  }
  return undefined;
}

export function getSplitMenuItems(
  splitSide: SplitSide | undefined,
  onSplitAction: (action: WorkspaceTabSplitAction) => void
): ContextMenuItem[] {
  const item = (label: string, action: WorkspaceTabSplitAction) => ({
    label,
    onAction: () => {
      onSplitAction(action);
    },
  });
  return [
    ...(splitSide === 'right'
      ? []
      : [item('Move tab to group 2 (Ctrl+Alt+Right)', 'split-right')]),
    ...(splitSide === 'left'
      ? []
      : [item('Move tab to group 1 (Ctrl+Alt+Left)', 'split-left')]),
    splitSide === 'right'
      ? item('Duplicate to the left', 'duplicate-left')
      : item('Duplicate to the right', 'duplicate-right'),
    ...(splitSide
      ? [
          item('Swap sides', 'swap-sides'),
          item('End split view (Ctrl+\\)', 'end-split'),
        ]
      : []),
  ];
}

const DROP_ZONE_IDS = {
  left: 'workspace-tab-drop-zone-left',
  right: 'workspace-tab-drop-zone-right',
} as const;

/** Returns the side that a tab was dropped on */
export function getDropSide(overId?: string | number): SplitSide | undefined {
  return overId === DROP_ZONE_IDS.left
    ? 'left'
    : overId === DROP_ZONE_IDS.right
    ? 'right'
    : undefined;
}

// The zones go by the pointer, sorting tabs goes by the dragged tab itself
export const tabsCollisionDetection: CollisionDetection = (args) => {
  const zones = pointerWithin(args).filter(({ id }) => getDropSide(id));
  return zones.length > 0
    ? zones
    : rectIntersection(args).filter(({ id }) => !getDropSide(id));
};

const dropZoneStyles = css({
  position: 'absolute',
  inset: 0,
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: spacing[400],
  textAlign: 'center',
  overflowWrap: 'anywhere',
  border: `1px dashed ${rgba(palette.blue.base, 0.5)}`,
  color: 'transparent',
});

const dropZoneOverStyles = css({
  border: `2px solid ${palette.blue.base}`,
  backgroundColor: rgba(palette.blue.dark3, 0.85),
  color: palette.white,
});

const edgeZoneStyles = {
  left: css({ right: 'auto', width: '25%' }),
  right: css({ left: 'auto', width: '25%' }),
};

const sideZoneStyles = {
  left: css({ gridColumn: '1 / 2' }),
  right: css({ gridColumn: '2 / 3' }),
};

const draggedLabelStyles = css({
  position: 'fixed',
  top: 0,
  left: 0,
  zIndex: 2,
  visibility: 'hidden',
  pointerEvents: 'none',
  maxWidth: 192,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  padding: `${spacing[100]}px ${spacing[200]}px`,
  fontSize: 12,
  borderRadius: 4,
  backgroundColor: palette.gray.dark3,
  color: palette.white,
});

type TabLabel = { id: string; label?: string };

const DropZone: React.FunctionComponent<{
  side: SplitSide;
  draggedTab: TabLabel;
  replacedTab?: TabLabel;
}> = ({ side, draggedTab, replacedTab }) => {
  const { setNodeRef, isOver } = useDroppable({ id: DROP_ZONE_IDS[side] });
  const isInPlace = replacedTab?.id === draggedTab.id;
  return (
    <div
      ref={setNodeRef}
      data-testid={DROP_ZONE_IDS[side]}
      className={cx(
        dropZoneStyles,
        replacedTab ? sideZoneStyles[side] : edgeZoneStyles[side],
        isOver && !isInPlace && dropZoneOverStyles
      )}
    >
      {isInPlace
        ? null
        : replacedTab
        ? `Move to the ${side}`
        : `Open on the ${side}`}
    </div>
  );
};

/**
 * Covers the sides of the content area while a tab is being dragged
 */
export const SplitDropZones: React.FunctionComponent<{
  container: HTMLElement;
  tabs: TabLabel[];
  draggedTabId: string | number;
  selectedTabId?: string;
  split?: WorkspaceTabsSplit | null;
}> = ({ container, tabs, draggedTabId, selectedTabId, split }) => {
  const labelRef = useRef<HTMLDivElement>(null);

  // Writes to the element directly to not render on every mouse move
  useDndMonitor({
    onDragMove({ activatorEvent, delta }) {
      if (!labelRef.current || !(activatorEvent instanceof MouseEvent)) {
        return;
      }
      const x = activatorEvent.clientX + delta.x;
      const y = activatorEvent.clientY + delta.y;
      const { style } = labelRef.current;
      // In the strip the tab itself follows the pointer
      style.visibility =
        y > container.getBoundingClientRect().top ? 'visible' : 'hidden';
      style.transform = `translate(${x + 12}px, ${y + 12}px)`;
    },
  });

  const draggedTab = tabs.find((tab) => tab.id === draggedTabId);
  if (!draggedTab) {
    return null;
  }
  const getReplacedTab = (side: SplitSide) => {
    return (
      split &&
      tabs.find((tab) => {
        return getSplitSide(tab.id, tab.id === selectedTabId, split) === side;
      })
    );
  };

  return createPortal(
    <>
      <DropZone
        side="left"
        draggedTab={draggedTab}
        replacedTab={getReplacedTab('left') ?? undefined}
      />
      <DropZone
        side="right"
        draggedTab={draggedTab}
        replacedTab={getReplacedTab('right') ?? undefined}
      />
      <div ref={labelRef} className={draggedLabelStyles}>
        {draggedTab.label}
      </div>
    </>,
    container
  );
};
