import type {
  ExplainPlan,
  SerializedExplainPlan,
} from '@mongodb-js/explain-plan-helper';
import { isEqual, isEqualWith, isPlainObject } from 'lodash';

export type ExplainInputSnapshot = {
  namespace: string;
  operation: 'query' | 'aggregation';
  filterOrPipeline: unknown;
  options: unknown;
};

type ShardDetails = { shard: string | null; names: string[] };

export type ExplainComparisonSummary = ExplainInputSnapshot & {
  returned: number | null;
  documentsExamined: number | null;
  keysExamined: number | null;
  time: number | null;
  timeIsShardMaximum: boolean;
  stages: ShardDetails[];
  indexes: ShardDetails[];
  shards: string[];
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function collectPlanDetails(
  root: unknown,
  stages: Map<string | null, string[]>,
  shards: Set<string>,
  indexes: Map<string | null, Set<string>>,
  parentShard: string | null = null
) {
  if (!record(root)) return;

  const shard =
    typeof root.shardName === 'string' ? root.shardName : parentShard;
  if (shard !== null) shards.add(shard);
  if (typeof root.indexName === 'string')
    addIndex(indexes, shard, root.indexName);

  for (const key of [
    'inputStage',
    'executionStages',
    'innerStage',
    'outerStage',
    'thenStage',
    'elseStage',
    'winningPlan',
    'queryPlan',
  ]) {
    collectPlanDetails(root[key], stages, shards, indexes, shard);
  }
  for (const child of [...list(root.shards), ...list(root.inputStages)]) {
    collectPlanDetails(child, stages, shards, indexes, shard);
  }
  if (typeof root.stage === 'string') {
    appendStage(stages, shard, root.stage);
  }
}

function addIndex(
  indexes: Map<string | null, Set<string>>,
  shard: string | null,
  name: string
) {
  let names = indexes.get(shard);
  if (!names) {
    names = new Set();
    indexes.set(shard, names);
  }
  names.add(name);
}

function appendStage(
  stages: Map<string | null, string[]>,
  shard: string | null,
  name: string
) {
  const names = stages.get(shard);
  if (names) {
    names.push(name);
  } else {
    stages.set(shard, [name]);
  }
}

function appendAggregationStages(
  value: unknown,
  stages: Map<string | null, string[]>,
  shard: string | null
) {
  for (const stage of list(value)) {
    if (!record(stage)) continue;
    const operator = Object.keys(stage).find((key) => key.startsWith('$'));
    if (operator && operator !== '$cursor' && operator !== '$geoNearCursor') {
      appendStage(stages, shard, operator);
    }
  }
}

function isReported(value: unknown) {
  return value !== null && value !== undefined;
}

function hasMetric(explain: unknown, key: string): boolean {
  if (!record(explain)) return false;
  if (record(explain.executionStats)) {
    return isReported(explain.executionStats[key]);
  }

  const stages = list(explain.stages);
  const [cursor, ...rest] = stages;
  const lastStage = rest[rest.length - 1];
  if (record(cursor)) {
    if (key === 'nReturned' && rest.length) {
      return record(lastStage) && isReported(lastStage.nReturned);
    }
    return (
      hasMetric(cursor.$cursor ?? cursor.$geoNearCursor, key) ||
      (key === 'executionTimeMillis' &&
        record(lastStage) &&
        isReported(lastStage.executionTimeMillisEstimate))
    );
  }

  if (record(explain.shards)) {
    const shards = Object.values(explain.shards);
    return shards.length > 0 && shards.every((shard) => hasMetric(shard, key));
  }
  return false;
}

export function summarizeExplain(
  plan: ExplainPlan,
  serialized: SerializedExplainPlan,
  input: ExplainInputSnapshot,
  hasExecutionStats: boolean
): ExplainComparisonSummary {
  const stages = new Map<string | null, string[]>();
  const shards = new Set<string>();
  const indexes = new Map<string | null, Set<string>>();
  const raw = plan.originalExplainData;
  const rawWinningPlan: unknown = record(raw.queryPlanner)
    ? raw.queryPlanner.winningPlan
    : undefined;
  const winningPlan =
    record(rawWinningPlan) && Array.isArray(rawWinningPlan.shards)
      ? rawWinningPlan
      : plan.winningPlan;
  collectPlanDetails(
    plan.executionStats?.executionStages ?? winningPlan,
    stages,
    shards,
    indexes
  );

  if (!plan.executionStats?.executionStages) {
    appendAggregationStages(raw.stages, stages, null);
  }
  if (record(raw.splitPipeline)) {
    appendAggregationStages(raw.splitPipeline.mergerPart, stages, null);
  }
  if (record(raw.shards)) {
    for (const [name, shard] of Object.entries(raw.shards)) {
      shards.add(name);
      if (!record(shard) || stages.has(name)) continue;
      const [cursorStage] = list(shard.stages);
      const cursor = record(cursorStage)
        ? (cursorStage.$cursor ?? cursorStage.$geoNearCursor)
        : shard;
      if (record(cursor)) {
        collectPlanDetails(cursor.queryPlanner, stages, shards, indexes, name);
      }
      appendAggregationStages(shard.stages, stages, name);
    }
  }

  for (const { shard, index } of serialized.usedIndexes) {
    if (shard !== null) shards.add(shard);
    if (typeof index === 'string' && (shard !== null || shards.size === 0)) {
      addIndex(indexes, shard, index);
    }
  }

  function metric(
    key:
      | 'nReturned'
      | 'totalDocsExamined'
      | 'totalKeysExamined'
      | 'executionTimeMillis'
  ) {
    const value = serialized[key];
    // A shard's output can still be filtered or grouped by the merger.
    if (
      key === 'nReturned' &&
      record(raw.splitPipeline) &&
      list(raw.splitPipeline.mergerPart).length > 0 &&
      !record(raw.executionStats)
    ) {
      return null;
    }
    return hasExecutionStats && Number.isFinite(value) && hasMetric(raw, key)
      ? value
      : null;
  }

  const sortedShards = [...shards].sort();
  return {
    ...input,
    returned: metric('nReturned'),
    documentsExamined: metric('totalDocsExamined'),
    keysExamined: metric('totalKeysExamined'),
    time: metric('executionTimeMillis'),
    timeIsShardMaximum: record(raw.shards) && !record(raw.executionStats),
    stages: [...sortedShards, null].flatMap((shard) => {
      const names = stages.get(shard);
      return names ? [{ shard, names }] : [];
    }),
    indexes: [
      ...sortedShards.map((shard) => ({
        shard,
        names: [...(indexes.get(shard) ?? [])].sort(),
      })),
      ...(indexes.has(null)
        ? [{ shard: null, names: [...(indexes.get(null) ?? [])].sort() }]
        : []),
    ],
    shards: sortedShards,
  };
}

function sameInput(first: unknown, second: unknown): boolean {
  return isEqualWith(first, second, (left: unknown, right: unknown) => {
    // Field order matters in sort specs and in literal BSON documents.
    if (
      record(left) &&
      record(right) &&
      isPlainObject(left) &&
      isPlainObject(right)
    ) {
      return isEqual(Object.keys(left), Object.keys(right)) ? undefined : false;
    }
    return undefined;
  });
}

export function comparisonDifferences(
  baseline: ExplainComparisonSummary,
  current: ExplainComparisonSummary
): string[] {
  const differences = [];
  if (baseline.operation !== current.operation) {
    differences.push('operation');
  } else if (!sameInput(baseline.filterOrPipeline, current.filterOrPipeline)) {
    differences.push(current.operation === 'query' ? 'filter' : 'pipeline');
  }
  if (baseline.namespace !== current.namespace) differences.push('collection');
  if (!sameInput(baseline.options, current.options))
    differences.push('options');
  if (!sameInput(baseline.shards, current.shards)) differences.push('shards');
  return differences;
}
