import React, { useCallback, useRef, useState } from 'react';
import {
  Icon,
  ResizeDirection,
  ResizeHandle,
  css,
  cx,
  palette,
  rafraf,
  spacing,
  useContextMenuGroups,
  useDOMRect,
  useDarkMode,
  useHotkeys,
  hasOpenWorkspaceDialog,
} from '@mongodb-js/compass-components';
import type { SplitSide, visibleSplit } from '../stores/workspaces';
import {
  IsActiveWorkspaceTabContext,
  IsVisibleWorkspaceTabContext,
} from './active-tab-context';

const MIN_SIDE_WIDTH = 480;

// Too narrow for two sides: only the active one is shown
const NARROW = `@container workspace-split (max-width: ${
  2 * MIN_SIDE_WIDTH - 1
}px)`;

const SWITCH_WIDTH = spacing[800];

export function getSplitColumns(ratio: number): string {
  return `clamp(${MIN_SIDE_WIDTH}px, ${
    ratio * 100
  }%, calc(100% - ${MIN_SIDE_WIDTH}px)) minmax(0, 1fr)`;
}

export const splitContainerStyles = css({
  containerType: 'inline-size',
  containerName: 'workspace-split',
  display: 'grid',
});

// TabCloseHandler uses display: contents. Flex stretches the workspace through
// it without the repeated layout measurements of a nested grid.
const tabStyles = css({
  display: 'flex',
  position: 'absolute',
  inset: 0,
});

// Unlike `display: none` this keeps the layout and the scroll position, while
// the browser still skips all rendering work and focus for the content. Don't
// use inherited styles here (like `visibility`): changing those restyles every
// element in the tab on each switch
const backgroundTabStyles = css({
  contentVisibility: 'hidden',
  zIndex: -1,
});

const sideStyles = css({
  // The toolbars still fit, and so do two sides in a window of default size
  '& > *': { minWidth: 560 },
  overflowX: 'auto',
  overflowY: 'hidden',
  // Keeps the content below the divider
  zIndex: 0,
  '&:focus': { outline: 'none' },
});

const sideColumnStyles = {
  left: css({ gridColumn: '1 / 2' }),
  right: css({ gridColumn: '2 / 3' }),
};

const activeSideStyles = {
  left: css({ [NARROW]: { gridColumn: '1 / -1', right: SWITCH_WIDTH } }),
  right: css({ [NARROW]: { gridColumn: '1 / -1', left: SWITCH_WIDTH } }),
};

const inactiveSideStyles = css({
  [NARROW]: { contentVisibility: 'hidden', zIndex: -1 },
});

type TabPosition = SplitSide | 'full' | 'background';

export function getTabPosition(
  tabId: string,
  activeTabId: string | undefined,
  split: NonNullable<ReturnType<typeof visibleSplit>> | null
): TabPosition {
  if (tabId === activeTabId) {
    return split ? split.activeSide : 'full';
  }
  if (tabId === split?.otherTabId) {
    return split.activeSide === 'left' ? 'right' : 'left';
  }
  return 'background';
}

// Where the focus was when it left a side
const lastFocused = new WeakMap<Element, WeakRef<HTMLElement>>();

function rememberFocus(evt: React.FocusEvent<HTMLElement>) {
  // Events also come from dialogs that were opened in the tab
  if (
    evt.target instanceof HTMLElement &&
    evt.currentTarget.contains(evt.target)
  ) {
    lastFocused.set(evt.currentTarget, new WeakRef(evt.target));
  }
}

export function focusSide(
  container: HTMLElement | null,
  side: SplitSide | 'full'
) {
  const element = container?.querySelector<HTMLElement>(
    `:scope > [data-split-side="${side}"]`
  );
  if (!element || element.contains(document.activeElement)) {
    return;
  }
  const previous = lastFocused.get(element)?.deref();
  const target =
    previous && element.contains(previous)
      ? previous
      : (element.querySelector<HTMLElement>('[contenteditable="true"]') ??
        element);
  target.focus({ preventScroll: true });
}

type WorkspaceTabContentProps = {
  tabId: string;
  position: TabPosition;
  isActive: boolean;
  onActivate: (tabId: string) => void;
  children: React.ReactNode;
};

/**
 * Places the content of a mounted tab. All of them are siblings that only
 * change their styles, so that showing, splitting and swapping tabs never
 * mounts them again.
 */
export const WorkspaceTabContent = React.memo(function WorkspaceTabContent({
  tabId,
  position,
  isActive,
  onActivate,
  children,
}: WorkspaceTabContentProps) {
  const side = position === 'left' || position === 'right' ? position : null;
  const activate =
    side && !isActive
      ? () => {
          onActivate(tabId);
        }
      : undefined;
  return (
    <div
      className={cx(
        tabStyles,
        position === 'background' && backgroundTabStyles,
        side && sideStyles,
        side && sideColumnStyles[side],
        side && (isActive ? activeSideStyles[side] : inactiveSideStyles)
      )}
      // In the capture phase, so that the click that follows already acts on
      // this tab
      onPointerDownCapture={activate}
      onFocusCapture={activate}
      onBlurCapture={rememberFocus}
      {...(position === 'full' && { 'data-split-side': 'full', tabIndex: -1 })}
      {...(side && {
        role: 'region',
        'aria-label': side === 'left' ? 'Left side' : 'Right side',
        tabIndex: -1,
        'data-split-side': side,
      })}
    >
      <IsActiveWorkspaceTabContext.Provider value={isActive}>
        <IsVisibleWorkspaceTabContext.Provider
          value={position !== 'background'}
        >
          {children}
        </IsVisibleWorkspaceTabContext.Provider>
      </IsActiveWorkspaceTabContext.Provider>
    </div>
  );
});

const fullWidthStyles = css({
  position: 'absolute',
  inset: '0 0 auto 0',
  height: 0,
  gridColumn: '1 / -1',
});

const dividerStyles = css({
  position: 'absolute',
  inset: '0 auto 0 0',
  gridColumn: '2 / 3',
  width: 1,
  zIndex: 1,
  backgroundColor: palette.gray.light2,
  [NARROW]: { display: 'none' },
});

const dividerDarkStyles = css({
  backgroundColor: palette.gray.dark2,
});

const activeLineStyles = css({
  position: 'absolute',
  inset: '0 0 auto 0',
  height: 2,
  zIndex: 1,
  pointerEvents: 'none',
  backgroundColor: palette.green.dark1,
  [NARROW]: { display: 'none' },
});

const activeLineDarkStyles = css({
  backgroundColor: palette.green.base,
});

const switchStyles = css({
  all: 'unset',
  display: 'none',
  position: 'absolute',
  gridColumn: '1 / -1',
  width: SWITCH_WIDTH,
  zIndex: 1,
  boxSizing: 'border-box',
  cursor: 'pointer',
  fontSize: 12,
  color: palette.gray.dark1,
  backgroundColor: palette.gray.light3,
  '&:hover, &:focus-visible': { backgroundColor: palette.gray.light2 },
  [NARROW]: { display: 'flex' },
});

const switchDarkStyles = css({
  color: palette.gray.light1,
  backgroundColor: palette.gray.dark3,
  '&:hover, &:focus-visible': { backgroundColor: palette.gray.dark2 },
});

const switchSideStyles = {
  left: css({ inset: '0 auto 0 0' }),
  right: css({ inset: '0 0 0 auto' }),
};

const switchLabelStyles = css({
  writingMode: 'vertical-rl',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: spacing[100],
  width: '100%',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
});

type SplitControlsProps = {
  split: NonNullable<ReturnType<typeof visibleSplit>>;
  otherTabLabel: string;
  onRatioChange: (ratio: number) => void;
  onSelectSide: (side: SplitSide) => void;
  onSwapSides: () => void;
  onEndSplit: () => void;
};

/**
 * Divider, mark of the active side, and the button that replaces the second
 * side in a narrow window. Only mounted during a split.
 */
export const SplitControls: React.FunctionComponent<SplitControlsProps> = ({
  split: { ratio, activeSide },
  otherTabLabel,
  onRatioChange,
  onSelectSide,
  onSwapSides,
  onEndSplit,
}) => {
  const darkMode = useDarkMode();
  const [fullWidthProps, { width: fullWidth }] = useDOMRect<HTMLDivElement>();
  const dividerRef = useRef<HTMLDivElement | null>(null);
  // While resizing, the new ratio is only written to the container: putting
  // every step into the store would render all tabs
  const pendingRatio = useRef<number | null>(null);
  const [leftWidth, setLeftWidth] = useState<number | null>(null);

  const maxWidth = Math.max(MIN_SIDE_WIDTH, fullWidth - MIN_SIDE_WIDTH);
  const storedLeftWidth = Math.round(
    Math.min(maxWidth, Math.max(MIN_SIDE_WIDTH, ratio * fullWidth))
  );

  const onResize = (newLeftWidth: number) => {
    const container = dividerRef.current?.parentElement;
    if (!container || newLeftWidth === (leftWidth ?? storedLeftWidth)) {
      return;
    }
    pendingRatio.current = newLeftWidth / fullWidth;
    setLeftWidth(newLeftWidth);
    container.style.gridTemplateColumns = getSplitColumns(pendingRatio.current);
    const strips = container
      .closest('[data-testid="workspace-tabs-container"]')
      ?.querySelector<HTMLElement>('[data-workspace-strips]');
    if (strips)
      strips.style.gridTemplateColumns = container.style.gridTemplateColumns;
  };

  const onResizeEnd = () => {
    if (pendingRatio.current !== null) {
      onRatioChange(pendingRatio.current);
      pendingRatio.current = null;
      setLeftWidth(null);
    }
  };

  const contextMenuRef = useContextMenuGroups(
    () => [
      {
        telemetryLabel: 'Workspace Split Divider',
        items: [
          { label: 'Swap sides', onAction: onSwapSides },
          { label: 'End split view', onAction: onEndSplit },
        ],
      },
    ],
    [onSwapSides, onEndSplit]
  );

  const setDividerRef = useCallback(
    (element: HTMLDivElement | null) => {
      dividerRef.current = element;
      contextMenuRef(element);
    },
    [contextMenuRef]
  );

  const otherSide = activeSide === 'left' ? 'right' : 'left';

  return (
    <>
      <div className={fullWidthStyles} {...fullWidthProps}></div>
      <div
        className={cx(
          activeLineStyles,
          darkMode && activeLineDarkStyles,
          sideColumnStyles[activeSide]
        )}
        data-testid="workspace-split-active-line"
      ></div>
      {/* The handle inside is the interactive element */}
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        ref={setDividerRef}
        className={cx(dividerStyles, darkMode && dividerDarkStyles)}
        data-testid="workspace-split-divider"
        onMouseUp={onResizeEnd}
        onKeyUp={onResizeEnd}
        onBlur={onResizeEnd}
        onDoubleClick={() => {
          onRatioChange(0.5);
        }}
      >
        <ResizeHandle
          direction={ResizeDirection.RIGHT}
          value={leftWidth ?? storedLeftWidth}
          minValue={MIN_SIDE_WIDTH}
          maxValue={maxWidth}
          onChange={onResize}
          title="left side"
        />
      </div>
      <button
        type="button"
        className={cx(
          switchStyles,
          darkMode && switchDarkStyles,
          switchSideStyles[otherSide]
        )}
        data-testid="workspace-split-switch"
        aria-label={`Show ${otherTabLabel}`}
        onClick={() => {
          onSelectSide(otherSide);
        }}
      >
        <span className={switchLabelStyles}>
          <Icon glyph={otherSide === 'left' ? 'ChevronLeft' : 'ChevronRight'} />
          {otherTabLabel}
        </span>
      </button>
    </>
  );
};

type SplitHotkeysProps = {
  /** Element that contains the sides of the split */
  containerRef: React.RefObject<HTMLElement>;
  isSplit: boolean;
  onMove: (side: SplitSide) => void;
  onToggleSplit: () => void;
  onSelectSide: (side: SplitSide) => void;
};

// Unlike other shortcuts these should also work while typing a query
const HOTKEY_OPTIONS = {
  enableOnContentEditable: true,
  enableOnFormTags: true,
};

/**
 * A component and not a hook, so that it doesn't run on every tab switch
 */
export const SplitHotkeys = React.memo(function SplitHotkeys({
  containerRef,
  isSplit,
  onMove,
  onToggleSplit,
  onSelectSide,
}: SplitHotkeysProps) {
  useHotkeys(
    'ctrl + alt + right, ctrl + alt + left',
    (evt) => {
      if (
        evt.defaultPrevented ||
        evt.isComposing ||
        evt.keyCode === 229 ||
        evt.getModifierState('AltGraph') ||
        hasOpenWorkspaceDialog()
      )
        return;
      evt.preventDefault();
      if (evt.repeat) return;
      const side = evt.key === 'ArrowRight' ? 'right' : 'left';
      onMove(side);
      rafraf(() => focusSide(containerRef.current, side));
    },
    HOTKEY_OPTIONS,
    [onMove, containerRef]
  );
  useHotkeys(
    'mod + backslash',
    (evt) => {
      if (
        evt.defaultPrevented ||
        evt.isComposing ||
        evt.keyCode === 229 ||
        evt.getModifierState('AltGraph') ||
        hasOpenWorkspaceDialog()
      )
        return;
      evt.preventDefault();
      if (evt.repeat) return;
      onToggleSplit();
    },
    HOTKEY_OPTIONS,
    [onToggleSplit]
  );
  useHotkeys(
    'mod + 1, mod + 2',
    (evt) => {
      if (
        evt.defaultPrevented ||
        evt.isComposing ||
        evt.keyCode === 229 ||
        evt.getModifierState('AltGraph') ||
        hasOpenWorkspaceDialog()
      )
        return;
      evt.preventDefault();
      if (evt.repeat) return;
      const side = evt.code.endsWith('1') ? 'left' : 'right';
      onSelectSide(side);
      // The side can't take the focus before it is shown
      rafraf(() => {
        focusSide(containerRef.current, side);
      });
    },
    { ...HOTKEY_OPTIONS, enabled: isSplit },
    [containerRef, onSelectSide]
  );
  return null;
});
