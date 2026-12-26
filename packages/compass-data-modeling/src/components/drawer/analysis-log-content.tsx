import React, { useEffect, useMemo, useState } from 'react';
import { connect } from 'react-redux';
import {
  Body,
  Button,
  css,
  cx,
  Icon,
  palette,
  spacing,
  useDarkMode,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import type { DataModelingState } from '../../store/reducer';
import {
  ANALYSIS_PHASES,
  copyAnalysisLog,
  formatAnalysisTime,
  describeAnalysisProblem,
  describeNotableCutoff,
  type AnalysisLog,
} from '../../store/analysis-log';
import { skipAnalysisCollection } from '../../store/analysis-process';
import '../diagram-scrollbar-styles';

const sectionStyles = css({
  padding: spacing[300],
  borderBottom: `1px solid ${palette.gray.light2}`,
  overflowWrap: 'anywhere',
});

const darkSectionStyles = css({ borderColor: palette.gray.dark2 });

const rowStyles = css({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr) auto auto',
  gap: spacing[200],
  alignItems: 'baseline',
  '& + &': { marginTop: spacing[100] },
});

const stepRowStyles = css({
  gridTemplateColumns: '16px minmax(0, 1fr) auto auto',
  columnGap: spacing[100],
  alignItems: 'center',
});

const copyRowStyles = css({
  display: 'flex',
  justifyContent: 'flex-end',
  marginBottom: spacing[200],
});

const workRowStyles = css({
  alignItems: 'center',
  rowGap: spacing[50],
  '& + &': { marginTop: spacing[300] },
});

const problemListStyles = css({
  listStyle: 'none',
  padding: 0,
  margin: `${spacing[200]}px 0 0`,
  display: 'grid',
  rowGap: spacing[200],
});

const workDetailStyles = css({ gridColumn: '1 / -1' });

const filterStyles = css({
  display: 'flex',
  flexWrap: 'wrap',
  gap: spacing[100],
});

const listStyles = css({
  padding: 0,
  listStyle: 'none',
  margin: `${spacing[200]}px 0`,
  fontVariantNumeric: 'tabular-nums',
});

const logRowStyles = css({
  display: 'grid',
  gridTemplateColumns: 'auto minmax(0, 1fr)',
  gap: spacing[200],
  paddingBottom: spacing[100],
});

const PAGE_SIZE = 25;

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'slow', label: 'Slow' },
  { id: 'problems', label: 'Problems' },
];

function getWindowMemory() {
  const memory = 'memory' in performance ? performance.memory : undefined;
  if (
    memory &&
    typeof memory === 'object' &&
    'usedJSHeapSize' in memory &&
    typeof memory.usedJSHeapSize === 'number'
  ) {
    return Math.round(memory.usedJSHeapSize / (1024 * 1024));
  }
}

export function AnalysisLogContent({
  log,
  onSkip,
}: {
  log: AnalysisLog;
  onSkip: (name: string) => void;
}) {
  const darkMode = useDarkMode();
  const [filter, setFilter] = useState('all');
  const [copyStatus, setCopyStatus] = useState('Copy');
  const [page, setPage] = useState(0);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    if (log.outcome !== 'running') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [log.outcome]);

  const visibleLines = useMemo(() => {
    if (filter === 'all') return [...log.lines].reverse();
    return log.notableLines
      .filter((line) =>
        filter === 'slow' ? line.slow : line.problem || line.hint
      )
      .reverse();
  }, [log.lines, log.notableLines, filter]);
  const lastPage = Math.max(0, Math.ceil(visibleLines.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const problemPage = log.problems.slice(0, PAGE_SIZE);
  const problemCount =
    log.hints +
    log.problems.length +
    Number(!!log.failure) +
    Number(log.save === 'failed');
  const windowMemory = getWindowMemory();
  const section = cx(sectionStyles, darkMode && darkSectionStyles);
  return (
    <div data-testid="diagram-analysis-log">
      <section aria-label="Analysis steps" className={section}>
        <div className={copyRowStyles}>
          <Button
            size="small"
            aria-label="Copy analysis log"
            onClick={() => {
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(copyAnalysisLog(log)))
                .then(
                  () => setCopyStatus('Copied'),
                  () => setCopyStatus('Copy failed')
                );
            }}
          >
            {copyStatus}
          </Button>
        </div>
        {ANALYSIS_PHASES.map(({ label }, index) => {
          const phase = log.phases[index];
          const state = !phase
            ? 'Waiting'
            : phase.ended === undefined
              ? 'In progress'
              : log.phase === index && log.outcome === 'failed'
                ? 'Failed'
                : log.phase === index && log.outcome === 'canceled'
                  ? 'Canceled'
                  : index === 4 && log.save === 'failed'
                    ? 'Failed'
                    : index === 4 && log.save === 'saving'
                      ? 'In progress'
                      : 'Done';
          return (
            <div className={cx(rowStyles, stepRowStyles)} key={label}>
              <span aria-hidden="true">
                {state === 'Done' ? (
                  <Icon glyph="Checkmark" size="small" />
                ) : state === 'In progress' ? (
                  <Icon glyph="CaretRight" size="small" />
                ) : (
                  '·'
                )}
              </span>
              <Body
                weight={
                  log.phase === index && state === 'In progress'
                    ? 'bold'
                    : 'regular'
                }
              >
                {label}
                <VisuallyHidden elementType="span">, {state}</VisuallyHidden>
              </Body>
              <span>
                {phase?.detail ??
                  (phase?.total === undefined
                    ? ''
                    : `${phase.count} / ${phase.total}`)}
              </span>
              <span>
                {phase
                  ? formatAnalysisTime((phase.ended ?? now) - phase.started)
                  : ''}
              </span>
            </div>
          );
        })}
      </section>
      {log.outcome === 'running' && log.active.length > 0 ? (
        <section className={section}>
          <Body as="h3" weight="medium">
            Working on now
          </Body>
          {log.active.map(({ name, started, detail, waitingSince }) => (
            <div className={cx(rowStyles, workRowStyles)} key={name}>
              <strong>{name}</strong>
              <span>
                {Math.max(
                  0,
                  Math.floor((now - (waitingSince ?? started)) / 1000)
                )}{' '}
                s
              </span>
              <Button
                size="small"
                aria-label={`Skip ${name}`}
                onClick={() => onSkip(name)}
              >
                Skip
              </Button>
              <span className={workDetailStyles}>
                {detail}
                {waitingSince !== undefined &&
                  now - waitingSince >= 10_000 &&
                  ' · Slow'}
              </span>
            </div>
          ))}
        </section>
      ) : null}
      {(log.outcome !== 'running' || log.problems.length > 0) && (
        <section className={section}>
          {log.outcome === 'running' ? (
            <Body as="h3" weight="medium">
              Problems
            </Body>
          ) : (
            <>
              <strong>
                {log.outcome === 'finished' && log.ended !== undefined
                  ? `Finished in ${formatAnalysisTime(log.ended - log.started)}`
                  : log.outcome === 'failed'
                    ? 'Analysis failed'
                    : 'Analysis canceled'}
              </strong>
              {log.failure && <div>{log.failure}</div>}
              {log.save === 'failed' && <div>Diagram open. Save failed.</div>}
              {log.outcome === 'finished' && (
                <div>
                  {log.collections} collections, {log.links} links,{' '}
                  {log.problems.length}{' '}
                  {log.problems.length === 1 ? 'problem' : 'problems'}
                </div>
              )}
            </>
          )}
          {problemPage.length > 0 && (
            <ul className={problemListStyles} aria-label="Collection problems">
              {problemPage.map(({ name, reason }) => (
                <li key={`${name}-${reason}`}>
                  <strong>{name}</strong>
                  <div>{describeAnalysisProblem(reason)}</div>
                </li>
              ))}
            </ul>
          )}
          {log.problems.length > PAGE_SIZE && (
            <Body>
              {log.problems.length - PAGE_SIZE} more in the Problems filter.
            </Body>
          )}
        </section>
      )}
      <section aria-label="Log entries" className={section}>
        <div className={filterStyles} role="group" aria-label="Filter log">
          {FILTERS.map(({ id, label }) => (
            <Button
              key={id}
              aria-pressed={filter === id}
              size="small"
              variant={filter === id ? 'primaryOutline' : 'default'}
              onClick={() => {
                setFilter(id);
                setPage(0);
              }}
            >
              {label}
              {id === 'slow'
                ? ` ${log.slow}`
                : id === 'problems'
                  ? ` ${problemCount}`
                  : ''}
            </Button>
          ))}
        </div>
        {log.notableDropped > 0 && <Body>{describeNotableCutoff(log)}</Body>}
        <ol className={listStyles}>
          {visibleLines
            .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
            .map(({ time, text, slow, problem, hint }, index) => (
              <li className={logRowStyles} key={`${time}-${index}`}>
                <span>{formatAnalysisTime(time - log.started)}</span>
                <span>
                  {problem
                    ? 'Problem · '
                    : hint
                      ? 'Hint · '
                      : slow
                        ? 'Slow · '
                        : ''}
                  {text}
                </span>
              </li>
            ))}
        </ol>
        {visibleLines.length === 0 && (
          <Body>No log entries match this filter.</Body>
        )}
        {lastPage > 0 && (
          <div className={rowStyles}>
            <span>
              Page {currentPage + 1} of {lastPage + 1}
            </span>
            <Button
              size="small"
              disabled={currentPage === 0}
              onClick={() => setPage(currentPage - 1)}
            >
              Previous
            </Button>
            <Button
              size="small"
              disabled={currentPage === lastPage}
              onClick={() => setPage(currentPage + 1)}
            >
              Next
            </Button>
          </div>
        )}
      </section>
      <div className={section}>
        Queries sent: {log.queries.toLocaleString()}
        {windowMemory !== undefined && ` · Window memory: ${windowMemory} MB`}
      </div>
    </div>
  );
}

const ConnectedLogContent = ({
  log,
  onSkip,
}: {
  log: AnalysisLog | null;
  onSkip: (name: string) => void;
}) =>
  log ? <AnalysisLogContent key={log.id} log={log} onSkip={onSkip} /> : null;

export default connect(
  (state: DataModelingState) => ({ log: state.analysisProgress.log }),
  { onSkip: skipAnalysisCollection }
)(ConnectedLogContent);
