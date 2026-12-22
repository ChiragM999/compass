import React, { useLayoutEffect, useRef, useState } from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import { spacing } from '@leafygreen-ui/tokens';
import { palette } from '@leafygreen-ui/palette';

import { useDarkMode } from '../hooks/use-theme';
import { HiddenContentContext } from '../hooks/use-hidden-content';
import { Tabs, Tab } from './leafygreen';

const containerStyles = css({
  flexGrow: 1,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  overflow: 'hidden',
});

const tabsContainerStyles = css({
  flex: 'none',
  padding: `0 ${spacing[400]}px`,
});

const compactTabsContainerStyles = css({
  '& [role=tab]': {
    minHeight: 32,
    height: 32,
    paddingBlock: 0,
  },
});

const tabsContainerDarkStyles = css({
  background: palette.black,
});

const tabsContainerLightStyles = css({
  background: palette.white,
});

const tabPanesStyles = css({
  position: 'relative',
  flex: 1,
  minHeight: 0,
});

const tabStyles = css({
  display: 'flex',
  position: 'absolute',
  inset: 0,
});

// Same as for background workspace tabs: unlike `display: none` this keeps the
// layout and the scroll position, and still takes the content out of rendering,
// focus order and accessibility tree
const hiddenTabStyles = css({
  contentVisibility: 'hidden',
  zIndex: -1,
});

type TabNavBarProps = {
  'data-testid'?: string;
  'aria-label': string;
  activeTabIndex: number;
  compact?: boolean;
  onTabClicked: (tabIndex: number) => void;
  tabs: Array<{
    name: string;
    content: React.ReactNode;
    title: React.ReactNode;
    /** Keep the content mounted, but hidden, after the first visit */
    keepMounted?: boolean;
  }>;
};

// LeafyGreen calls plain function components in tab names to get their text.
const TabTitleContent = React.memo(function TabTitleContent({
  title,
}: {
  children: string;
  title: React.ReactNode;
}) {
  return <>{title}</>;
});

function TabPane({
  name,
  isHidden,
  children,
}: {
  name: string;
  isHidden: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Hidden content keeps its last elements, so that rendering the tab bar does
  // not render it. It still gets updates from its own stores
  const [shownChildren, setShownChildren] = useState(children);
  if (!isHidden && shownChildren !== children) {
    setShownChildren(children);
  }

  // The browser only moves the focus with the next frame, a key press before
  // that would still go to the hidden element
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (
      isHidden &&
      focused instanceof HTMLElement &&
      ref.current?.contains(focused)
    ) {
      focused.blur();
    }
  }, [isHidden]);

  return (
    <div
      ref={ref}
      className={cx(tabStyles, isHidden && hiddenTabStyles)}
      data-testid={
        isHidden
          ? undefined
          : `${name.toLowerCase().replace(/ /g, '-')}-content`
      }
    >
      <HiddenContentContext.Provider value={isHidden}>
        {isHidden ? shownChildren : children}
      </HiddenContentContext.Provider>
    </div>
  );
}

/**
 * This component displays tabs with the tab content inside of
 * a container that scrolls when it overflows, while keeping
 * the tabs in the same location.
 */
function TabNavBar({
  'data-testid': dataTestId,
  'aria-label': ariaLabel,
  activeTabIndex,
  compact = false,
  onTabClicked,
  tabs,
}: TabNavBarProps): React.ReactElement | null {
  const darkMode = useDarkMode();

  const [visited, setVisited] = useState<string[]>([]);
  const activeTab = tabs[activeTabIndex];
  if (activeTab?.keepMounted && !visited.includes(activeTab.name)) {
    setVisited([...visited, activeTab.name]);
  }

  return (
    <div className={containerStyles}>
      <div
        className={cx(
          tabsContainerStyles,
          compact && compactTabsContainerStyles,
          darkMode ? tabsContainerDarkStyles : tabsContainerLightStyles
        )}
      >
        <Tabs
          data-testid={dataTestId}
          aria-label={ariaLabel}
          className="test-tab-nav-bar-tabs"
          onValueChange={onTabClicked}
          value={activeTabIndex}
        >
          {tabs.map(({ name, title }, idx) => {
            return (
              <Tab
                className="test-tab-nav-bar-tab"
                key={`tab-${idx}`}
                data-testid={`${name}-tab-button`}
                name={<TabTitleContent title={title}>{name}</TabTitleContent>}
              />
            );
          })}
        </Tabs>
      </div>
      <div className={tabPanesStyles}>
        {tabs.map(({ name, content, keepMounted }, idx) => {
          const isActive = idx === activeTabIndex;
          if (isActive || (keepMounted && visited.includes(name))) {
            return (
              <TabPane
                key={`tab-content-${name}`}
                name={name}
                isHidden={!isActive}
              >
                {content}
              </TabPane>
            );
          }
        })}
      </div>
    </div>
  );
}

export { TabNavBar };
