import React from 'react';
import { css, cx, Link, useDarkMode } from '@mongodb-js/compass-components';
import { mutedDarkStyles, mutedLightStyles } from './query-item/styles';

export type HistoryRow = {
  id: string;
  date: Date;
  element: React.ReactElement;
};

const groupStyles = css({
  margin: '10px 8px 2px',
  fontSize: 12,
  fontWeight: 500,
  lineHeight: '17px',
});

const moreStyles = css({ margin: 8, textTransform: 'none' });

function dateGroup(date: Date): string {
  const day = new Date();
  if (date.toDateString() === day.toDateString()) return 'Today';
  day.setDate(day.getDate() - 1);
  if (date.toDateString() === day.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

export function HistoryRows({ rows }: { rows: HistoryRow[] }) {
  const darkMode = useDarkMode();
  const sorted = [...rows].sort((a, b) => b.date.getTime() - a.date.getTime());
  const groups = sorted.map(({ date }) => dateGroup(date));
  return (
    <>
      {sorted.map(({ id, element }, index) => (
        <React.Fragment key={id}>
          {groups[index] !== groups[index - 1] && (
            <h3
              className={cx(
                groupStyles,
                darkMode ? mutedDarkStyles : mutedLightStyles
              )}
            >
              {groups[index]}
            </h3>
          )}
          {element}
        </React.Fragment>
      ))}
    </>
  );
}

export function MoreButton({
  children,
  onClick,
}: React.PropsWithChildren<{ onClick: () => void }>) {
  return (
    <Link as="button" type="button" className={moreStyles} onClick={onClick}>
      {children}
    </Link>
  );
}
