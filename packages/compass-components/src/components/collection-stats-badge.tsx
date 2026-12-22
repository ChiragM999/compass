import React, { useCallback, useRef } from 'react';
import { css } from '@leafygreen-ui/emotion';
import { spacing } from '@leafygreen-ui/tokens';
import { Badge, Tooltip } from './leafygreen';
import { SpinLoader } from './loader';

const badgeStyles = css({
  boxSizing: 'content-box',
  width: '7ch',
  justifyContent: 'center',
});

const tooltipContentStyles = css({
  listStyleType: 'none',
  padding: 0,
  margin: 0,
  textAlign: 'left',
});

const loadingTooltipStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const spinnerStyles = css({
  display: 'inline-flex',
  alignItems: 'center',
  verticalAlign: 'middle',
});

export function CollectionStatsSpinner({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const setSpinnerRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) {
      // Blink can retain running animations in a content-visibility: hidden pane.
      ref.current
        ?.getAnimations?.({ subtree: true })
        .forEach((animation) => animation.cancel());
    }
    ref.current = element;
  }, []);

  return (
    <div
      ref={setSpinnerRef}
      className={spinnerStyles}
      role="status"
      aria-label={label}
    >
      <SpinLoader />
    </div>
  );
}

export function CollectionStatsBadge({
  text,
  details,
  loading,
  loadingLabel,
}: {
  text: string;
  details: string[];
  loading: boolean;
  loadingLabel: string;
}) {
  return (
    <div data-testid="collection-stats">
      <Tooltip
        data-testid="collection-stats-tooltip"
        align="bottom"
        justify="middle"
        trigger={
          // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
          <div
            onClick={() => {
              // LeafyGreen needs a trigger handler for clicks to reach the tab.
            }}
          >
            <Badge className={badgeStyles}>
              {loading ? <CollectionStatsSpinner label={loadingLabel} /> : text}
            </Badge>
          </div>
        }
      >
        {loading ? (
          <div className={loadingTooltipStyles}>
            <CollectionStatsSpinner label={loadingLabel} />
            <span aria-hidden="true">{loadingLabel}</span>
          </div>
        ) : (
          <ol className={tooltipContentStyles}>
            {details.map((detail, i) => (
              <li data-testid={`tooltip-detail-${i}`} key={i}>
                {detail}
              </li>
            ))}
          </ol>
        )}
      </Tooltip>
    </div>
  );
}
