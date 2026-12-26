import {
  Button,
  css,
  ProgressBar,
  spacing,
  useDrawerState,
} from '@mongodb-js/compass-components';
import React from 'react';
import { connect } from 'react-redux';
import type { DataModelingState } from '../store/reducer';
import { cancelAnalysis, showAnalysisLog } from '../store/analysis-process';
import { ANALYSIS_PHASES, type AnalysisLog } from '../store/analysis-log';

const viewportStyles = css({
  minHeight: '100%',
  display: 'grid',
  placeItems: 'center',
});

const containerStyles = css({
  width: 'min(90%, 540px)',
  display: 'grid',
  gap: spacing[200],
});

const actionsStyles = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: spacing[200],
});

export const AnalysisProgressStatus: React.FC<{
  log: AnalysisLog | null;
  logVisible: boolean;
  onCancelClick: () => void;
  onShowLog: () => void;
}> = ({ log, logVisible, onCancelClick, onShowLog }) => {
  if (!log) return null;
  const phase = log.phases[log.phase];
  const label = `Step ${log.phase + 1} of ${ANALYSIS_PHASES.length}: ${ANALYSIS_PHASES[log.phase].progress}`;
  const total = phase.total ?? log.phases[0].total ?? 0;
  const remaining = Math.max(0, total - phase.count - log.skipped);
  const names =
    log.active.length > 0
      ? log.active.slice(-3).map(({ name }) => name)
      : log.recent;
  const problems = new Set(log.problems.map(({ name }) => name)).size;
  return (
    <div className={viewportStyles}>
      <div className={containerStyles}>
        <strong aria-live="polite">{label}</strong>
        <ProgressBar
          aria-label={label}
          variant="success"
          {...(log.phase < 3 && total > 0
            ? {
                isIndeterminate: false,
                maxValue: total,
                value: phase.count,
                formatValue: 'fraction',
              }
            : { isIndeterminate: true })}
        />
        {problems > 0 && (
          <span>
            {problems === 1
              ? 'One collection had a problem. The others carry on.'
              : `${problems} collections had a problem. The others carry on.`}
          </span>
        )}
        {log.phase < 3 && (
          <span>
            {remaining} collections left.
            {names.length > 0 &&
              ` ${log.active.length > 0 ? 'Working on' : 'Most recent:'} ${names.join(', ')}.`}
          </span>
        )}
        <div className={actionsStyles}>
          {log.save === 'saving' ? (
            <span>Finishing save…</span>
          ) : (
            <Button onClick={onCancelClick}>Cancel</Button>
          )}
          {!logVisible && <Button onClick={onShowLog}>Show log</Button>}
        </div>
      </div>
    </div>
  );
};

const ConnectedAnalysisProgressStatus = connect(
  (state: DataModelingState, { logVisible }: { logVisible: boolean }) => ({
    log: state.analysisProgress.log,
    logVisible: logVisible && state.analysisProgress.showLog,
  }),
  { onCancelClick: cancelAnalysis, onShowLog: showAnalysisLog }
)(AnalysisProgressStatus);

export default function AnalysisProgressWithDrawer() {
  const { isDrawerOpen } = useDrawerState();
  return <ConnectedAnalysisProgressStatus logVisible={isDrawerOpen} />;
}
