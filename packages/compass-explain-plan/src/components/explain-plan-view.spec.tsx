import React from 'react';
import {
  render as _render,
  screen,
  within,
} from '@mongodb-js/testing-library-compass';
import type {
  SerializedExplainPlan,
  Stage,
} from '@mongodb-js/explain-plan-helper';
import { ExplainPlan } from '@mongodb-js/explain-plan-helper';
import { expect } from 'chai';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { reducer } from '../stores/explain-plan-modal-store';
import type { ExplainComparisonSummary } from '../stores/explain-plan-comparison';
import { ExplainPlanView } from './explain-plan-view';

const simpleExplainData = {
  queryPlanner: {
    plannerVersion: 1,
    namespace: 'test.test',
    indexFilterSet: false,
    parsedQuery: {},
    optimizedPipeline: true,
    winningPlan: {
      stage: 'COLLSCAN',
      direction: 'forward',
    },
    rejectedPlans: [],
  },
  executionStats: {
    executionSuccess: true,
    nReturned: 1000,
    executionTimeMillis: 5,
    totalKeysExamined: 0,
    totalDocsExamined: 1000,
    executionStages: {
      stage: 'COLLSCAN',
      nReturned: 1000,
      executionTimeMillisEstimate: 0,
      works: 1002,
      advanced: 1000,
      needTime: 1,
      needYield: 0,
      saveState: 1,
      restoreState: 1,
      isEOF: 1,
      direction: 'forward',
      docsExamined: 1000,
    },
    allPlansExecution: [],
  },
  ok: 1,
} as unknown as Stage;

function render(props: React.ComponentProps<typeof ExplainPlanView>) {
  const store = createStore(reducer);
  return _render(
    <Provider store={store}>
      <ExplainPlanView {...props}></ExplainPlanView>
    </Provider>
  );
}

describe('ExplainPlanView', function () {
  let simpleExplain: SerializedExplainPlan;

  before(async function () {
    simpleExplain = await new ExplainPlan(simpleExplainData).serialize();
  });

  it('shows the two summaries with textual changes and missing values', function () {
    const baseline: ExplainComparisonSummary = {
      namespace: 'test.test',
      operation: 'query',
      filterOrPipeline: { status: 'open' },
      options: { sort: { a: 1, b: 1 } },
      returned: 4,
      documentsExamined: 1000,
      keysExamined: 0,
      time: 5,
      timeIsShardMaximum: false,
      stages: [{ shard: null, names: ['COLLSCAN'] }],
      indexes: [],
      shards: ['shard-0'],
    };
    render({
      explainPlan: simpleExplain,
      baseline,
      currentSummary: {
        ...baseline,
        filterOrPipeline: { status: 'closed' },
        options: { sort: { b: 1, a: 1 } },
        documentsExamined: 4,
        keysExamined: null,
        stages: [{ shard: null, names: ['IXSCAN', 'FETCH'] }],
        indexes: [{ shard: 'shard-1', names: ['status_1'] }],
        shards: ['shard-1'],
      },
    });

    const comparison = within(
      screen.getByRole('region', { name: 'Explain plan comparison' })
    );
    expect(
      comparison
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).to.deep.equal(['Kept', 'Now', 'Difference']);
    expect(comparison.getByText('IXSCAN → FETCH')).to.exist;
    expect(comparison.getByText('996 fewer')).to.exist;
    expect(comparison.getByText('Unavailable')).to.exist;
    expect(comparison.getByText('COLLSCAN')).to.exist;
    expect(comparison.getByText('shard-1: status_1')).to.exist;
    expect(comparison.getByText('Filter, options, and shards are different.'))
      .to.exist;
    expect(comparison.getByText(/one run per plan/i)).to.exist;
  });

  it('shows changed index assignments when two shards swap indexes', function () {
    const baseline: ExplainComparisonSummary = {
      namespace: 'test.test',
      operation: 'aggregation',
      filterOrPipeline: [],
      options: {},
      returned: 4,
      documentsExamined: 10,
      keysExamined: 12,
      time: 17,
      timeIsShardMaximum: true,
      stages: [
        { shard: 'A', names: ['IXSCAN', 'FETCH'] },
        { shard: null, names: ['SHARD_MERGE'] },
      ],
      indexes: [
        { shard: 'A', names: ['x'] },
        { shard: 'B', names: ['y'] },
        { shard: 'C', names: [] },
      ],
      shards: ['A', 'B', 'C'],
    };
    render({
      baseline,
      currentSummary: {
        ...baseline,
        time: null,
        indexes: [
          { shard: 'A', names: ['y'] },
          { shard: 'B', names: ['x'] },
          { shard: 'C', names: [] },
        ],
      },
    });
    expect(screen.getByText('Changed')).to.exist;
    expect(screen.getAllByText('A: IXSCAN → FETCH')).to.have.lengthOf(2);
    for (const assignment of ['A: x', 'A: y', 'B: x', 'B: y']) {
      expect(screen.getByText(assignment)).to.exist;
    }
    expect(screen.getAllByText('C: None reported')).to.have.lengthOf(2);
    expect(screen.getByText('Unavailable')).to.exist;
  });

  it('labels shard timing separately from whole-run timing', function () {
    const baseline: ExplainComparisonSummary = {
      namespace: 'test.test',
      operation: 'aggregation',
      filterOrPipeline: [],
      options: {},
      returned: 4,
      documentsExamined: 10,
      keysExamined: 12,
      time: 17,
      timeIsShardMaximum: true,
      stages: [{ shard: null, names: ['IXSCAN'] }],
      indexes: [],
      shards: ['A', 'B'],
    };
    render({
      baseline,
      currentSummary: { ...baseline, time: 25, timeIsShardMaximum: false },
    });
    expect(screen.getByText('Slowest shard (17 ms)')).to.exist;
    expect(screen.getByText('25 ms')).to.exist;
  });

  it('should render explain plan', function () {
    render({
      explainPlan: simpleExplain,
      rawExplainPlan: simpleExplain.originalExplainData,
    });
    expect(screen.getByText('COLLSCAN')).to.exist;
    expect(screen.getByText('Query Performance Summary')).to.exist;
    expect(screen.getByTestId('docsReturned'))
      .to.have.property('textContent')
      .match(/1000\xa0documents returned/);
    expect(screen.getByTestId('docsExamined'))
      .to.have.property('textContent')
      .match(/1000\xa0documents examined/);
    expect(screen.getByTestId('executionTimeMs'))
      .to.have.property('textContent')
      .match(/5\xa0ms\xa0execution time/);
    expect(screen.getByTestId('sortedInMemory'))
      .to.have.property('textContent')
      .match(/Is not\xa0sorted in memory/);
    expect(screen.getByTestId('indexKeysExamined'))
      .to.have.property('textContent')
      .match(/0\xa0index keys examined/);
  });

  it('should render error when there is no explain plan', function () {
    render({ error: 'No explain plan' });
    expect(screen.getByText('No explain plan')).to.exist;
  });

  it('should render raw explain when explain was not parsed successfully', function () {
    render({
      rawExplainPlan: simpleExplain.originalExplainData,
      error: "Can't parse explain plan",
      initialViewType: 'tree',
    });
    expect(
      screen.getByText(
        'Visual explain plan is not supported with this query on this collection in this Compass release',
        { exact: false }
      )
    ).to.exist;

    function parentButton(el: Node | null): Node | null {
      if (!el) return null;
      if (el.parentNode?.nodeName === 'BUTTON') return el.parentNode;
      return parentButton(el.parentNode);
    }

    expect(parentButton(screen.getByText('Visual Tree'))).to.have.property(
      'disabled'
    );
    expect(parentButton(screen.getByText('Raw Output'))).to.have.property(
      'disabled'
    );

    const doc = (
      screen.getByTestId('raw-explain-plan') as unknown as { _cm: any }
    )._cm.state.sliceDoc();

    expect(doc).to.eq(`{
  "queryPlanner": {
    "plannerVersion": 1,
    "namespace": "test.test",
    "indexFilterSet": false,
    "parsedQuery": {},
    "optimizedPipeline": true,
    "winningPlan": {
      "stage": "COLLSCAN",
      "direction": "forward"
    },
    "rejectedPlans": []
  },
  "executionStats": {
    "executionSuccess": true,
    "nReturned": 1000,
    "executionTimeMillis": 5,
    "totalKeysExamined": 0,
    "totalDocsExamined": 1000,
    "executionStages": {
      "stage": "COLLSCAN",
      "nReturned": 1000,
      "executionTimeMillisEstimate": 0,
      "works": 1002,
      "advanced": 1000,
      "needTime": 1,
      "needYield": 0,
      "saveState": 1,
      "restoreState": 1,
      "isEOF": 1,
      "direction": "forward",
      "docsExamined": 1000
    },
    "allPlansExecution": []
  },
  "ok": 1
}`);
  });
});
