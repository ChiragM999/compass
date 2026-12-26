import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import {
  render,
  screen,
  userEvent,
  within,
} from '@mongodb-js/testing-library-compass';
import {
  AnalysisRun,
  copyAnalysisLog,
  type AnalysisLog,
} from '../store/analysis-log';
import { AnalysisProgressStatus } from './analysis-progress-status';
import { AnalysisLogContent } from './drawer/analysis-log-content';

describe('AnalysisProgressStatus', () => {
  function renderProgress(logVisible: boolean) {
    const run = new AnalysisRun('run', 'create', 3, 100, () => undefined);
    run.phase(1, 3);
    run.log.phases[1].count = 1;
    run.startWork('test.coll2', 'coll2', '100 documents, reading fields');
    run.flush();
    const onCancelClick = sinon.spy();
    const onShowLog = sinon.spy();
    render(
      <AnalysisProgressStatus
        log={{
          ...run.log,
          active: Array.from(run.work.values(), ({ row }) => row),
        }}
        logVisible={logVisible}
        onCancelClick={onCancelClick}
        onShowLog={onShowLog}
      />
    );
    return { onCancelClick, onShowLog };
  }

  it('shows the running step, counts, and working collections', () => {
    renderProgress(true);
    expect(screen.getByText('Step 2 of 5: Reading fields')).to.be.visible;
    expect(screen.getByText('1/3')).to.be.visible;
    expect(screen.getByText('2 collections left. Working on coll2.')).to.be
      .visible;
    expect(screen.queryByRole('button', { name: 'Show log' })).not.to.exist;
  });

  it('opens the log and allows cancellation', () => {
    const { onShowLog, onCancelClick } = renderProgress(false);
    userEvent.click(screen.getByRole('button', { name: 'Show log' }));
    userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onShowLog.calledOnce).to.be.true;
    expect(onCancelClick.calledOnce).to.be.true;
  });

  it('pages the log and filters slow entries and problems', () => {
    let log: AnalysisLog | undefined;
    const run = new AnalysisRun('run', 'create', 400, 100, (snapshot) => {
      log = snapshot;
    });
    run.line('Slow collection', true);
    run.problem('private', 'permission');
    for (let index = 0; index < 1025; index++) run.line(`Collection ${index}`);
    run.finish('finished');
    if (!log) throw new Error('No analysis log');
    expect(log.lines).to.have.lengthOf(1000);
    expect(log.lines[0].text).to.equal('Collection 25');
    expect(copyAnalysisLog(log))
      .to.include('Slow collection')
      .and.to.include('private: No permission');
    render(<AnalysisLogContent log={log} onSkip={() => undefined} />);
    const summary = within(
      screen.getByRole('list', { name: 'Collection problems' })
    );
    expect(screen.getByText(/1 problem$/)).to.be.visible;
    expect(summary.getByText('private')).to.be.visible;
    expect(summary.getByText(/Left out of the diagram/)).to.be.visible;
    const entries = within(screen.getByRole('region', { name: 'Log entries' }));
    expect(entries.getAllByRole('listitem')).to.have.lengthOf(25);
    userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Page 2 of 40')).to.be.visible;
    userEvent.click(screen.getByRole('button', { name: 'Slow 1' }));
    expect(entries.getAllByRole('listitem')).to.have.lengthOf(1);
    expect(screen.getByText('Slow · Slow collection')).to.be.visible;
    userEvent.click(screen.getByRole('button', { name: 'Problems 1' }));
    expect(entries.getAllByRole('listitem')).to.have.lengthOf(1);
    expect(entries.getByText(/Left out of the diagram/)).to.be.visible;
  });
  it('caps the separate notable log and discloses the cutoff in the panel and Copy', () => {
    let log: AnalysisLog | undefined;
    const run = new AnalysisRun('run', 'create', 501, 100, (snapshot) => {
      log = snapshot;
    });
    for (let index = 0; index < 501; index++)
      run.line(`Slow collection ${index}`, true);
    run.finish('finished');
    if (!log) throw new Error('No analysis log');
    expect(log.notableLines).to.have.lengthOf(500);
    const cutoff =
      '1 older problem, slow entry or hint was omitted from the retained list.';
    expect(copyAnalysisLog(log)).to.include(cutoff);
    render(<AnalysisLogContent log={log} onSkip={() => undefined} />);
    userEvent.click(screen.getByRole('button', { name: 'Slow 501' }));
    expect(screen.getByText(cutoff)).to.be.visible;
    expect(screen.getByText('Page 1 of 20')).to.be.visible;
  });
});
