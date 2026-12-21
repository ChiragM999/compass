import {
  isAggregationExplain,
  isShardedAggregationExplain,
  getStageCursorKey,
} from 'mongodb-explain-compat';

import type { Stage, IndexInformation } from './index';

export type ExecutionStats = Partial<{
  executionSuccess: boolean;
  nReturned: number;
  executionTimeMillis: number;
  totalKeysExamined: number;
  totalDocsExamined: number;
  executionStages: Stage;
  allPlansExecution: unknown[];
  stageIndexes: IndexInformation[];
  collectionScanStages: string[];
}>;

export const getExecutionStats = (
  explain: Stage
): ExecutionStats | undefined => {
  const executionStats = isAggregationExplain(explain)
    ? _getAggregationStats(explain)
    : _getFindStats(explain);
  return executionStats;
};
const _getAggregationStats = (explain: Stage): ExecutionStats => {
  return isShardedAggregationExplain(explain)
    ? _getShardedAggregationStats(explain)
    : _getUnshardedAggregationStats(explain);
};
const _getUnshardedAggregationStats = (explain: Stage): ExecutionStats => {
  const firstStage = explain.stages[0];
  const cursorKey = getStageCursorKey(firstStage);
  if (!cursorKey) {
    throw new Error('Can not find a cursor stage.');
  }

  const stats = _getFindStats(firstStage[cursorKey]) ?? {};
  const remainingStages: Stage[] = explain.stages.slice(1);
  const lastStage = remainingStages[remainingStages.length - 1];
  let executionStages = stats.executionStages;
  let { totalKeysExamined, totalDocsExamined } = stats;
  const collectionScanStages = new Set<string>();

  for (const stage of remainingStages) {
    const operator = Object.keys(stage).find((key) => key.startsWith('$'));
    if (stage.totalKeysExamined !== undefined) {
      totalKeysExamined =
        (totalKeysExamined ?? 0) + Number(stage.totalKeysExamined);
    }
    if (stage.totalDocsExamined !== undefined) {
      totalDocsExamined =
        (totalDocsExamined ?? 0) + Number(stage.totalDocsExamined);
    }
    if (operator && Number(stage.collectionScans) > 0) {
      collectionScanStages.add(operator);
    }
    if (operator && executionStages) {
      executionStages = {
        ...stage,
        stage: operator,
        inputStage: executionStages,
        nReturned: Number(stage.nReturned ?? executionStages.nReturned),
        executionTimeMillisEstimate:
          stage.executionTimeMillisEstimate === undefined
            ? undefined
            : Number(stage.executionTimeMillisEstimate),
      };
    }
  }

  return {
    ...stats,
    nReturned:
      lastStage?.nReturned === undefined
        ? stats.nReturned
        : Number(lastStage.nReturned),
    stageIndexes: getIndexesFromStages(explain.stages),
    executionTimeMillis: Math.max(
      Number(stats.executionTimeMillis ?? 0),
      Number(lastStage?.executionTimeMillisEstimate ?? 0)
    ),
    totalKeysExamined,
    totalDocsExamined,
    executionStages,
    ...(collectionScanStages.size && {
      collectionScanStages: [...collectionScanStages],
    }),
  };
};
const _getShardedAggregationStats = (explain: Stage): ExecutionStats => {
  const shardStats = [];
  let stageIndexes: IndexInformation[] = [];
  for (const shardName in explain.shards) {
    const stats = explain.shards[shardName].stages
      ? _getUnshardedAggregationStats(explain.shards[shardName])
      : _getFindStats(explain.shards[shardName]);

    shardStats.push({
      shardName,
      ...stats,
    });
    stageIndexes = stageIndexes.concat(
      getIndexesFromStages(explain.shards[shardName].stages ?? [], shardName)
    );
  }

  const nReturned = sumArrayProp(shardStats, 'nReturned');
  const executionTimeMillis = Math.max(
    0,
    ...shardStats.map((stats) => Number(stats.executionTimeMillis ?? 0))
  );
  const collectionScanStages = [
    ...new Set(shardStats.flatMap((stats) => stats.collectionScanStages ?? [])),
  ];
  const totalKeysExamined = sumArrayProp(shardStats, 'totalKeysExamined');
  const totalDocsExamined = sumArrayProp(shardStats, 'totalDocsExamined');
  const response = {
    nReturned,
    executionTimeMillis,
    totalKeysExamined,
    totalDocsExamined,
    allPlansExecution: [],
    executionSuccess: true,
    stageIndexes,
    ...(collectionScanStages.length && { collectionScanStages }),
    executionStages: {
      stage: shardStats.length === 1 ? 'SINGLE_SHARD' : 'SHARD_MERGE',
      nReturned,
      executionTimeMillis,
      totalKeysExamined,
      totalDocsExamined,
      shards: shardStats,
    },
  };

  return response;
};
const _getFindStats = (explain: Stage): ExecutionStats => {
  return explain.executionStats;
};

function sumArrayProp<T>(arr: T[], prop: keyof T): number {
  return arr.reduce((acc, x) => acc + Number(x[prop] ?? 0), 0);
}

/**
 *
 * @param stages List of all stages in the explain plan
 * @param shard Shard name
 * @returns Indexes used in the stages
 */
function getIndexesFromStages(
  stages: Stage[],
  shard?: string
): IndexInformation[] {
  return stages
    .reduce((acc: string[], x: Stage) => acc.concat(x?.indexesUsed ?? []), [])
    .map((index: string) => ({ index, shard: shard ?? null, fields: {} }));
}
