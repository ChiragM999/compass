import React from 'react';
import {
  Banner,
  css,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';
import { isEqual } from 'lodash';
import { comparisonDifferences } from '../stores/explain-plan-comparison';
import type { ExplainComparisonSummary } from '../stores/explain-plan-comparison';

const comparisonStyles = css({
  overflow: 'auto',
  display: 'grid',
  alignContent: 'start',
  gap: spacing[400],
  paddingBottom: spacing[400],
});

const tableStyles = css({
  width: '100%',
  tableLayout: 'fixed',
  borderCollapse: 'collapse',
  textAlign: 'left',
  '& th, & td': {
    padding: spacing[200],
    verticalAlign: 'top',
    overflowWrap: 'anywhere',
  },
});

const numberFormat = new Intl.NumberFormat();

function display(value: number | null, unit = '') {
  return value === null
    ? 'Unavailable'
    : `${numberFormat.format(value)}${unit}`;
}

type Change = { text: string; tone?: 'positive' | 'negative' };

function countChange(
  before: number | null,
  after: number | null,
  comparable: boolean
): Change | undefined {
  if (before === null || after === null) return;
  const delta = after - before;
  if (delta === 0) return { text: 'Unchanged' };

  return {
    text: `${numberFormat.format(Math.abs(delta))} ${delta < 0 ? 'fewer' : 'more'}`,
    tone: comparable ? (delta < 0 ? 'positive' : 'negative') : undefined,
  };
}

function listChange(
  before: ExplainComparisonSummary['indexes'],
  after: ExplainComparisonSummary['indexes']
): Change {
  return { text: isEqual(before, after) ? 'Unchanged' : 'Changed' };
}

function ComparisonRow({
  label,
  baseline,
  current,
  change,
}: {
  label: string;
  baseline: React.ReactNode;
  current: React.ReactNode;
  change?: Change;
}) {
  const darkMode = useDarkMode();
  const color =
    change?.tone === 'positive'
      ? darkMode
        ? palette.green.light1
        : palette.green.dark2
      : change?.tone === 'negative'
        ? darkMode
          ? palette.red.light1
          : palette.red.dark2
        : undefined;

  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{baseline}</td>
      <td>{current}</td>
      <td style={{ color }}>{change?.text}</td>
    </tr>
  );
}

function displayTime(summary: ExplainComparisonSummary) {
  const time = display(summary.time, ' ms');
  return summary.time !== null && summary.timeIsShardMaximum
    ? `Slowest shard (${time})`
    : time;
}

function displayDetails(
  details: ExplainComparisonSummary['indexes'],
  separator: string,
  fallback: string
) {
  if (details.length === 0) return fallback;
  return details.map(({ shard, names }) => (
    <div key={shard === null ? 'unscoped' : `shard:${shard}`}>
      {shard === null ? null : `${shard}: `}
      {names.length ? names.join(separator) : fallback}
    </div>
  ));
}

function differenceNotice(differences: string[]) {
  const [first, ...rest] = differences;
  if (rest.length === 0) {
    return `The ${first} ${first === 'options' || first === 'shards' ? 'are' : 'is'} different.`;
  }
  const last = differences[differences.length - 1];
  const start = differences.slice(0, -1).join(', ');
  const separator = differences.length > 2 ? ', and ' : ' and ';
  return `${start.charAt(0).toUpperCase()}${start.slice(1)}${separator}${last} are different.`;
}

export function ExplainPlanComparison({
  baseline,
  current,
}: {
  baseline: ExplainComparisonSummary;
  current: ExplainComparisonSummary;
}) {
  const differences = comparisonDifferences(baseline, current);
  const comparable =
    differences.length === 0 &&
    baseline.returned !== null &&
    baseline.returned === current.returned;

  return (
    <section aria-label="Explain plan comparison" className={comparisonStyles}>
      {differences.length > 0 && (
        <Banner variant="warning">{differenceNotice(differences)}</Banner>
      )}
      <table className={tableStyles} aria-label="Explain metrics">
        <thead>
          <tr>
            <td />
            <th scope="col">Kept</th>
            <th scope="col">Now</th>
            <th scope="col">Difference</th>
          </tr>
        </thead>
        <tbody>
          <ComparisonRow
            label="Documents returned"
            baseline={display(baseline.returned)}
            current={display(current.returned)}
            change={countChange(baseline.returned, current.returned, false)}
          />
          <ComparisonRow
            label="Documents examined"
            baseline={display(baseline.documentsExamined)}
            current={display(current.documentsExamined)}
            change={countChange(
              baseline.documentsExamined,
              current.documentsExamined,
              comparable
            )}
          />
          <ComparisonRow
            label="Index keys examined"
            baseline={display(baseline.keysExamined)}
            current={display(current.keysExamined)}
            change={countChange(
              baseline.keysExamined,
              current.keysExamined,
              comparable
            )}
          />
          <ComparisonRow
            label="Reported execution time"
            baseline={displayTime(baseline)}
            current={displayTime(current)}
          />
          <ComparisonRow
            label="Stages"
            baseline={displayDetails(baseline.stages, ' → ', 'Unavailable')}
            current={displayDetails(current.stages, ' → ', 'Unavailable')}
            change={listChange(baseline.stages, current.stages)}
          />
          <ComparisonRow
            label="Indexes used"
            baseline={displayDetails(baseline.indexes, ', ', 'None reported')}
            current={displayDetails(current.indexes, ', ', 'None reported')}
            change={listChange(baseline.indexes, current.indexes)}
          />
        </tbody>
      </table>
      <div>
        Execution time varies between runs. One run per plan is too little to
        establish a speed change.
      </div>
    </section>
  );
}
