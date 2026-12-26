import type { Reducer } from 'redux';
import {
  analyzeDocuments,
  type MongoDBJSONSchema,
} from '@mongodb-js/mongodb-schema';
import { type Document, UUID } from 'bson';
import { applyLayout } from '@mongodb-js/compass-components';
import { abortable } from '@mongodb-js/compass-events';
import { isEqual } from 'lodash';
import type { DataService } from '@mongodb-js/compass-connections/provider';
import { extractFieldsFromFieldData } from '../utils/schema';
import { foldIdKeys, restoreFoldedIdKeys } from '../utils/id-keys';
import {
  collectionToBaseNodeForLayout,
  relationshipToDiagramEdge,
} from '../utils/nodes-and-edges';
import {
  type Relationship,
  type StaticModel,
} from '../services/data-model-storage';
import { traverseSchema } from '../utils/schema-traversal';
import { LARGE_DIAGRAM_LIMIT } from '../utils/diagram-navigation';
import {
  type AnalyzedSample,
  collectRelationshipCandidates,
  inferForeignToLocalRelationshipsForCollection,
  mapWithLimit,
  collectSampleValues,
} from './relationships';
import {
  applySetModelEdit,
  DiagramActionTypes,
  saveOpenDiagram,
  selectIsSaveFailed,
  getCurrentDiagramFromState,
  selectCurrentModelFromState,
} from './diagram';
import type { DataModelingThunkAction } from './reducer';
import { getErrorCode, isAction } from './util';
import {
  AUTOMATIC_BATCH_SIZE,
  getAutomaticMaximum,
  getSamplingMode,
  type SamplingOptions,
} from './sampling-options';
import { analyzeAutomaticSample } from './automatic-sampling';
import {
  AnalysisRun,
  appendSaveResult,
  formatAnalysisTime,
  type AnalysisLog,
} from './analysis-log';
import { GenerateDiagramWizardActionTypes } from './generate-diagram-wizard';

async function getInitialLayout({
  collections,
  relations,
  layout = applyLayout,
}: {
  layout?: typeof applyLayout;
  collections: {
    ns: string;
    schema: MongoDBJSONSchema;
  }[];
  relations: Relationship[];
}) {
  const hasRelations = relations.length > 0;
  const nodes = collections.map((coll) => {
    return collectionToBaseNodeForLayout({
      ns: coll.ns,
      fieldData: coll.schema,
      displayPosition: [0, 0],
    });
  });
  if (collections.length > LARGE_DIAGRAM_LIMIT) return await layout({ nodes });
  return await layout({
    nodes,
    edges: hasRelations
      ? relations.map((rel) => relationshipToDiagramEdge(rel, false))
      : [],
    direction: hasRelations ? 'STAR' : 'RECTANGLE',
  });
}

// Keeps the number of documents that are in memory at the same time about equal
function getMaxCollectionsAtOnce(sampling: SamplingOptions): number {
  const mode = getSamplingMode(sampling);
  if (mode === 'allDocuments') return 2;
  const documentsHeld =
    mode === 'automatic' ? AUTOMATIC_BATCH_SIZE : sampling.sampleSize;
  return Math.min(6, Math.max(2, Math.floor(3_000 / documentsHeld)));
}

function getTelemetrySampleSize(
  options: SamplingOptions
): number | 'all_documents' {
  const mode = getSamplingMode(options);
  if (mode === 'allDocuments') return 'all_documents';
  return mode === 'automatic'
    ? getAutomaticMaximum(options)
    : options.sampleSize;
}

async function getSampleForNamespace({
  samplingOptions,
  dataService,
  ns,
  abortSignal,
  maxTimeMS,
}: {
  samplingOptions: SamplingOptions;
  dataService: Pick<DataService, 'find' | 'sample'>;
  ns: string;
  abortSignal?: AbortSignal;
  maxTimeMS: number;
}): Promise<Document[]> {
  if (samplingOptions.allDocuments) {
    return await dataService.find(
      ns,
      {},
      { promoteValues: false, maxTimeMS },
      { abortSignal, fallbackReadPreference: 'secondaryPreferred' }
    );
  }
  return await dataService.sample(
    ns,
    { size: samplingOptions.sampleSize },
    { promoteValues: false, maxTimeMS },
    {
      abortSignal,
      fallbackReadPreference: 'secondaryPreferred',
    }
  );
}

type AnalyzedCollection = {
  ns: string;
  schema: MongoDBJSONSchema;
  position: { x: number; y: number };
};

export type AnalysisOptions = {
  automaticallyInferRelations: boolean;
  samplingOptions: SamplingOptions;
};

type AnalysisRequest = {
  mode: 'create' | 'add';
  name: string;
  connectionId: string;
  database: string;
  collections: string[];
  options: AnalysisOptions;
};

export type AnalysisProcessState = {
  request: AnalysisRequest | null;
  log: AnalysisLog | null;
  openRequest: string | null;
  showLog: boolean;
};

export const AnalysisProcessActionTypes = {
  ANALYZING_COLLECTIONS_START: 'data-modeling/analysis/START',
  ANALYSIS_FINISHED: 'data-modeling/analysis/CREATE',
  ANALYSIS_UPDATED: 'data-modeling/analysis/UPDATE',
  SHOW_ANALYSIS_LOG: 'data-modeling/analysis/SHOW_LOG',
  HIDE_ANALYSIS_LOG: 'data-modeling/analysis/HIDE_LOG',
  OPEN_REQUEST_HANDLED: 'data-modeling/analysis/OPEN_REQUEST_HANDLED',
} as const;

export type AnalysisFinishedAction = {
  type: typeof AnalysisProcessActionTypes.ANALYSIS_FINISHED;
  runId: string;
  name: string;
  connectionId: string;
  database: string;
  collections: AnalyzedCollection[];
  relations: Relationship[];
};

export type AnalysisProgressActions =
  | {
      type: typeof AnalysisProcessActionTypes.ANALYZING_COLLECTIONS_START;
      request: AnalysisRequest;
      log: AnalysisLog;
    }
  | AnalysisFinishedAction
  | {
      type: typeof AnalysisProcessActionTypes.ANALYSIS_UPDATED;
      runId: string;
      log: AnalysisLog;
    }
  | {
      type: typeof AnalysisProcessActionTypes.SHOW_ANALYSIS_LOG;
    }
  | {
      type: typeof AnalysisProcessActionTypes.HIDE_ANALYSIS_LOG;
    }
  | {
      type: typeof AnalysisProcessActionTypes.OPEN_REQUEST_HANDLED;
      runId: string;
    };

const INITIAL_STATE: AnalysisProcessState = {
  request: null,
  log: null,
  openRequest: null,
  showLog: false,
};

export const analysisProcessReducer: Reducer<AnalysisProcessState> = (
  state = INITIAL_STATE,
  action
) => {
  const event = AnalysisProcessActionTypes;
  if (
    isAction(action, DiagramActionTypes.OPEN_DIAGRAM) ||
    isAction(action, GenerateDiagramWizardActionTypes.CANCEL_CREATE_NEW_DIAGRAM)
  ) {
    return INITIAL_STATE;
  }
  if (isAction(action, event.ANALYZING_COLLECTIONS_START)) {
    return {
      request: action.request,
      log: action.log,
      openRequest: action.log.id,
      showLog: true,
    };
  }
  if (isAction(action, event.ANALYSIS_UPDATED)) {
    return { ...state, log: action.log };
  }
  if (
    isAction(action, DiagramActionTypes.SAVE_FINISHED) &&
    state.log?.outcome === 'finished' &&
    state.log.diagramId === action.id &&
    state.log.save !== (action.saved ? 'saved' : 'failed')
  ) {
    return {
      ...state,
      log: appendSaveResult(state.log, action.saved, action.time),
    };
  }
  if (isAction(action, event.SHOW_ANALYSIS_LOG) && state.log) {
    return { ...state, showLog: true, openRequest: state.log.id };
  }
  if (isAction(action, event.HIDE_ANALYSIS_LOG)) {
    return { ...state, showLog: false, openRequest: null };
  }
  if (
    isAction(action, event.OPEN_REQUEST_HANDLED) &&
    action.runId === state.openRequest
  ) {
    return { ...state, openRequest: null };
  }
  return state;
};

export const showAnalysisLog = () => ({
  type: AnalysisProcessActionTypes.SHOW_ANALYSIS_LOG,
});

export const showDiagramDetails = () => ({
  type: AnalysisProcessActionTypes.HIDE_ANALYSIS_LOG,
});

export const analysisLogOpened = (runId: string) => ({
  type: AnalysisProcessActionTypes.OPEN_REQUEST_HANDLED,
  runId,
});

export const selectIsAnalysisInProgress = (state: {
  analysisProgress: AnalysisProcessState;
}): boolean => state.analysisProgress.log?.outcome === 'running';

export function startAnalysis(
  name: string,
  connectionId: string,
  database: string,
  collections: string[],
  options: AnalysisOptions
) {
  return runAnalysis({
    mode: 'create',
    name,
    connectionId,
    database,
    collections,
    options,
  });
}

export function redoAnalysis(
  name: string,
  connectionId: string,
  database: string,
  collections: string[],
  options: AnalysisOptions
) {
  return runAnalysis({
    mode: 'add',
    name,
    connectionId,
    database,
    collections,
    options,
  });
}

export function retryAnalysis(): DataModelingThunkAction<
  Promise<void>,
  AnalysisProgressActions
> {
  return async (dispatch, getState) => {
    const { request, log } = getState().analysisProgress;
    if (request && (log?.outcome === 'failed' || log?.outcome === 'canceled')) {
      await dispatch(runAnalysis(request));
    }
  };
}

export function cancelAnalysis(): DataModelingThunkAction<void, never> {
  return (_dispatch, getState, { activeAnalysisRef, connections, track }) => {
    const { log, request } = getState().analysisProgress;
    const run = activeAnalysisRef.current;
    if (
      !request ||
      !run ||
      run.log.id !== log?.id ||
      run.log.save !== 'pending'
    )
      return;
    activeAnalysisRef.current = null;
    run.controller.abort();
    run.line('Analysis canceled');
    run.finish('canceled');
    const sampling = request.options.samplingOptions;
    track(
      request.mode === 'add'
        ? 'Data Modeling Add DB Collections Cancelled'
        : 'Data Modeling Diagram Creation Cancelled',
      {
        num_collections: request.collections.length,
        automatically_infer_relations:
          request.options.automaticallyInferRelations,
        analysis_time_ms: Date.now() - run.log.started,
        sample_size: getTelemetrySampleSize(sampling),
      },
      connections.getConnectionById(request.connectionId)?.info
    );
  };
}

export function skipAnalysisCollection(
  name: string
): DataModelingThunkAction<void, never> {
  return (_dispatch, getState, { activeAnalysisRef }) => {
    const run = activeAnalysisRef.current;
    if (run && run.log.id === getState().analysisProgress.log?.id)
      run.skip(name);
  };
}

class AnalysisFailure extends Error {}

function countQueries(dataService: DataService, beforeQuery: () => void) {
  return {
    find: (...args: Parameters<DataService['find']>) => {
      beforeQuery();
      return dataService.find(...args);
    },
    count: (...args: Parameters<DataService['count']>) => {
      beforeQuery();
      return dataService.count(...args);
    },
    indexes: (...args: Parameters<DataService['indexes']>) => {
      beforeQuery();
      return dataService.indexes(...args);
    },
    sample: (...args: Parameters<DataService['sample']>) => {
      beforeQuery();
      return dataService.sample(...args);
    },
    sampleCursor: (...args: Parameters<DataService['sampleCursor']>) => {
      beforeQuery();
      return dataService.sampleCursor(...args);
    },
    estimatedCount: (...args: Parameters<DataService['estimatedCount']>) => {
      beforeQuery();
      return dataService.estimatedCount(...args);
    },
  };
}

function runAnalysis(
  request: AnalysisRequest
): DataModelingThunkAction<Promise<void>, AnalysisProgressActions> {
  return async (
    dispatch,
    getState,
    { activeAnalysisRef, connections, track, layout }
  ) => {
    const { analysisProgress, diagram } = getState();
    if (
      analysisProgress.log?.save === 'saving' ||
      selectIsAnalysisInProgress(getState())
    )
      return;
    if (request.mode === 'add' && !diagram) return;

    const { name, connectionId, database, options } = request;
    const { automaticallyInferRelations, samplingOptions } = options;
    const automatic = getSamplingMode(samplingOptions) === 'automatic';
    const maxTimeMS = samplingOptions.allDocuments ? 300_000 : 60_000;
    const size = getTelemetrySampleSize(samplingOptions);
    const isAdd = request.mode === 'add';
    const currentModel =
      isAdd && diagram ? selectCurrentModelFromState(getState()) : undefined;
    const existing = new Set(currentModel?.collections.map(({ ns }) => ns));
    const selected = [...new Set(request.collections)].filter(
      (collection) =>
        automaticallyInferRelations ||
        !existing.has(`${database}.${collection}`)
    );
    const id = new UUID().toString();
    const run = new AnalysisRun(
      id,
      request.mode,
      selected.length,
      size === 'all_documents' ? undefined : size,
      (log) => {
        dispatch({
          type: AnalysisProcessActionTypes.ANALYSIS_UPDATED,
          runId: id,
          log,
        });
      },
      automatic
    );
    activeAnalysisRef.current?.controller.abort();
    activeAnalysisRef.current = run;
    const signal = run.controller.signal;
    const ownsRun = () =>
      activeAnalysisRef.current === run &&
      getState().analysisProgress.log?.id === id;
    const checkOwner = () => {
      if (!ownsRun()) run.controller.abort();
      signal.throwIfAborted();
    };
    const connectionInfo = connections.getConnectionById(connectionId)?.info;
    const eventProperties = {
      num_collections: request.collections.length,
      automatically_infer_relations: automaticallyInferRelations,
      sample_size: size,
    };

    dispatch({
      type: AnalysisProcessActionTypes.ANALYZING_COLLECTIONS_START,
      request,
      log: {
        ...run.log,
        phases: run.log.phases.map((phase) => ({ ...phase })),
        lines: [...run.log.lines],
        notableLines: [...run.log.notableLines],
      },
    });

    let relationPhaseMs: number | undefined;
    try {
      track(
        isAdd
          ? 'Data Modeling Add DB Collections Started'
          : 'Data Modeling Diagram Creation Started',
        eventProperties,
        connectionInfo
      );
      const service = (() => {
        try {
          return connections.getDataServiceForConnection(connectionId);
        } catch {
          throw new AnalysisFailure('Connection lost.');
        }
      })();
      const checkConnection = () => {
        checkOwner();
        if (!service.isConnected())
          throw new AnalysisFailure('Connection lost.');
      };
      const dataService = countQueries(service, () => {
        checkConnection();
        run.log.queries++;
        run.changed();
      });
      const collectionName = (ns: string) => ns.slice(database.length + 1);
      let samplingRemaining = selected.length;
      const analyzed = await mapWithLimit(
        selected,
        getMaxCollectionsAtOnce(samplingOptions),
        async (collection): Promise<AnalyzedSample | undefined> => {
          checkConnection();
          const ns = `${database}.${collection}`;
          const collectionSignal = run.startWork(
            ns,
            collection,
            'Waiting for the server',
            true
          );
          const timeout = new AbortController();
          const readSignal = AbortSignal.any([
            collectionSignal,
            timeout.signal,
          ]);
          const deadline = setTimeout(() => timeout.abort(), maxTimeMS);
          const started = Date.now();
          let sampled = false;
          let samplingDone = false;
          const finishSampling = () => {
            if (samplingDone) return;
            samplingDone = true;
            if (!signal.aborted && ownsRun() && --samplingRemaining === 0) {
              run.endPhase(0);
              const count = run.log.phases[0].count;
              run.line(
                count === selected.length
                  ? `All ${count} samples loaded`
                  : `Loaded ${count} of ${selected.length} samples`
              );
            }
          };
          const sampleLoaded = () => {
            checkConnection();
            collectionSignal.throwIfAborted();
            clearTimeout(deadline);
            readSignal.throwIfAborted();
            sampled = true;
            run.log.phases[0].count++;
            if (run.log.phase === 0) run.phase(1, selected.length);
            finishSampling();
          };
          const onBatch = (documentsRead: number) => {
            checkConnection();
            collectionSignal.throwIfAborted();
            if (run.log.phase === 0) run.phase(1, selected.length);
            readSignal.throwIfAborted();
            run.updateWork(ns, `${documentsRead} documents, reading fields`);
          };
          const analyzeFixedSample = async () => {
            const documents = await getSampleForNamespace({
              samplingOptions,
              dataService,
              ns,
              abortSignal: readSignal,
              maxTimeMS,
            });
            sampleLoaded();
            onBatch(documents.length);
            const sample = foldIdKeys(documents);
            const accessor = await analyzeDocuments(sample, {
              signal: collectionSignal,
              storeValues: false,
            });
            const schema = restoreFoldedIdKeys(
              await accessor.getMongoDBJsonSchema({ signal: collectionSignal })
            );
            return {
              schema,
              sampling: null,
              sampleValues: automaticallyInferRelations
                ? collectSampleValues(sample, schema)
                : [],
            };
          };
          try {
            try {
              const analysis = automatic
                ? analyzeAutomaticSample({
                    dataService,
                    namespace: ns,
                    maximum: getAutomaticMaximum(samplingOptions),
                    inferRelationships: automaticallyInferRelations,
                    signal: readSignal,
                    maxTimeMS,
                    onWaiting: () => {
                      if (ownsRun() && !readSignal.aborted)
                        run.updateWork(ns, 'Waiting for the server', true);
                    },
                    onBatch,
                    onReadComplete: sampleLoaded,
                  })
                : analyzeFixedSample();
              const result = await abortable<Awaited<typeof analysis>>(
                analysis,
                { signal: readSignal }
              );
              checkConnection();
              collectionSignal.throwIfAborted();
              const { schema, sampleValues, sampling } = result;
              if (sampling) {
                const reasons = {
                  quiet: 'no new fields in the last 200',
                  maximum: 'maximum reached',
                  whole: 'whole collection read',
                };
                run.line(
                  `${collection}: ${sampling.documentsRead} documents, ${
                    reasons[sampling.stopReason]
                  }`
                );
                if (sampling.hint)
                  run.line(
                    `${collection}: ${sampling.hint}`,
                    false,
                    false,
                    true
                  );
              }
              let fields = 0;
              traverseSchema({
                jsonSchema: schema,
                visitor: () => {
                  fields++;
                },
              });
              run.log.phases[1].count++;
              run.log.recent = [collection, ...run.log.recent].slice(0, 3);
              const seconds = (Date.now() - started) / 1000;
              run.line(
                `${collection}: ${fields} fields${
                  seconds > 5 ? `, took ${Math.floor(seconds)} s` : ''
                }`,
                seconds > 5
              );
              return { ns, schema, sampleValues };
            } finally {
              clearTimeout(deadline);
              finishSampling();
              if (ownsRun() && !signal.aborted) run.endWork(ns);
            }
          } catch (error) {
            checkConnection();
            if (!collectionSignal.aborted) {
              run.problem(
                collection,
                timeout.signal.aborted ||
                  (!sampled && getErrorCode(error) === 50)
                  ? samplingOptions.allDocuments
                    ? 'allDocumentsTimeout'
                    : 'readTimeout'
                  : sampled
                    ? 'schema'
                    : getErrorCode(error) === 13
                      ? 'permission'
                      : 'sample'
              );
            }
          }
        }
      );

      checkConnection();
      const collections = analyzed.filter((entry) => entry !== undefined);
      if (!collections.length)
        throw new AnalysisFailure('No collections could be analyzed.');
      run.log.phases[1].total = run.log.phases[0].count;
      run.endPhase(1);
      run.log.collections = collections.length;

      const relations: Relationship[] = [];
      const isIncluded = (ns: string) => !run.skipped.has(ns);
      if (automaticallyInferRelations) {
        run.phase(2, collections.length);
        const started = Date.now();
        track(
          'Data Modeling Diagram Creation Relationship Inferral Started',
          eventProperties,
          connectionInfo
        );
        run.line('Looking for links');
        const candidates = await collectRelationshipCandidates(
          collections,
          signal,
          {
            start: (ns) => {
              checkConnection();
              return run.startWork(
                ns,
                collectionName(ns),
                'Finding candidate fields'
              );
            },
            end: (ns) => {
              if (ownsRun() && !signal.aborted) run.endWork(ns);
            },
          }
        );
        const candidateCount = candidates.reduce(
          (total, entry) => total + entry.candidates.length,
          0
        );
        run.line(`Looking for links: ${candidateCount} fields to check`);
        checkConnection();
        const inferred = await mapWithLimit(
          collections.filter(({ ns }) => isIncluded(ns)),
          6,
          async ({ ns, schema }) => {
            checkConnection();
            const name = collectionName(ns);
            const collectionSignal = run.startWork(ns, name, 'Checking links');
            const started = Date.now();
            const timeout = new AbortController();
            const lookupSignal = AbortSignal.any([
              collectionSignal,
              timeout.signal,
            ]);
            const deadline = setTimeout(() => timeout.abort(), maxTimeMS);
            try {
              const inference = inferForeignToLocalRelationshipsForCollection(
                ns,
                schema,
                candidates,
                dataService,
                lookupSignal,
                (error, operation) => {
                  if (ownsRun() && !lookupSignal.aborted) {
                    run.problem(
                      name,
                      getErrorCode(error) === 50
                        ? operation === 'indexes'
                          ? 'linkDeadline'
                          : 'timeout'
                        : operation === 'indexes'
                          ? 'indexes'
                          : 'lookup'
                    );
                  }
                },
                maxTimeMS
              );
              const links = await abortable(inference, {
                signal: lookupSignal,
              });
              checkConnection();
              if (collectionSignal.aborted) return [];
              run.log.phases[2].count++;
              run.log.recent = [name, ...run.log.recent].slice(0, 3);
              const seconds = (Date.now() - started) / 1000;
              if (seconds > 5)
                run.line(
                  `${name}: checking links took ${Math.floor(seconds)} s`,
                  true
                );
              return links;
            } catch {
              checkConnection();
              if (!collectionSignal.aborted)
                run.problem(
                  name,
                  timeout.signal.aborted ? 'linkDeadline' : 'lookup'
                );
              return [];
            } finally {
              clearTimeout(deadline);
              if (ownsRun() && !signal.aborted) run.endWork(ns);
            }
          }
        );
        const linksByCollection = new Map<string, number>();
        for (const links of inferred) {
          for (const relationship of links) {
            const [local, foreign] = relationship;
            if (
              !local.ns ||
              !foreign.ns ||
              !local.fields ||
              !isIncluded(local.ns) ||
              !isIncluded(foreign.ns)
            )
              continue;
            relations.push({
              id: new UUID().toHexString(),
              relationship,
              isInferred: true,
            });
            linksByCollection.set(
              local.ns,
              (linksByCollection.get(local.ns) ?? 0) + 1
            );
          }
        }
        for (const [ns, count] of linksByCollection) {
          run.line(
            `${collectionName(ns)}: ${count} ${count === 1 ? 'link' : 'links'}`
          );
        }
        run.log.links = relations.length;
        run.endPhase(2, `${relations.length} links`);
        run.line(`${relations.length} links found`);
        relationPhaseMs = Date.now() - started;
      } else {
        run.phase(2);
        run.endPhase(2, 'Skipped');
      }

      const included = collections.filter(({ ns }) => isIncluded(ns));
      if (!included.length)
        throw new AnalysisFailure('No collections could be analyzed.');
      run.log.collections = included.length;
      run.phase(3);
      let commit;
      if (currentModel && diagram) {
        const model = await getModelFromReanalysis(
          currentModel,
          included,
          relations,
          layout
        );
        checkConnection();
        commit = () => {
          const current = getState().diagram;
          if (current?.id !== diagram.id || current.edits !== diagram.edits) {
            throw new AnalysisFailure('The diagram changed during analysis.');
          }
          if (!dispatch(applySetModelEdit(model)))
            throw new AnalysisFailure('Could not update the diagram.');
        };
      } else {
        const positioned = await getInitialLayout({
          collections: included,
          relations,
          layout,
        });
        checkConnection();
        const byNamespace = new Map(
          positioned.nodes.map(({ id, position }) => [id, position])
        );
        commit = () =>
          dispatch({
            type: AnalysisProcessActionTypes.ANALYSIS_FINISHED,
            runId: id,
            name,
            connectionId,
            database,
            relations,
            collections: included.map((collection) => ({
              ns: collection.ns,
              schema: collection.schema,
              position: byNamespace.get(collection.ns) ?? { x: 0, y: 0 },
            })),
          });
      }

      const boxes = new Set([
        ...(currentModel?.collections.map(({ ns }) => ns) ?? []),
        ...included.map(({ ns }) => ns),
      ]).size;
      run.endPhase(3, `${boxes} boxes`);
      run.line(
        `${boxes} boxes arranged, took ${formatAnalysisTime(
          Date.now() - run.log.phases[3].started
        )}`
      );
      checkOwner();
      run.phase(4);
      run.log.save = 'saving';
      commit();
      checkOwner();
      run.log.diagramId = getCurrentDiagramFromState(getState()).id;
      run.log.save = (await dispatch(
        saveOpenDiagram(() => getState().analysisProgress.log?.id === id)
      ))
        ? 'saved'
        : 'failed';
      checkOwner();
      run.line(
        run.log.save === 'saved'
          ? 'Diagram saved'
          : 'Diagram open. Save failed.',
        false,
        run.log.save === 'failed'
      );
      run.finish('finished');
      track(
        isAdd
          ? 'Data Modeling Add DB Collections Succeeded'
          : 'Data Modeling Diagram Created',
        {
          ...eventProperties,
          num_relations_inferred: automaticallyInferRelations
            ? relations.length
            : undefined,
          analysis_time_ms: Date.now() - run.log.started,
          relationship_inference_phase_ms: relationPhaseMs,
        },
        connectionInfo
      );
    } catch (error) {
      if (!ownsRun() || signal.aborted) return;
      run.controller.abort();
      if (run.log.save === 'saving') run.log.save = 'pending';
      run.finish(
        'failed',
        error instanceof AnalysisFailure ? error.message : 'Analysis failed.'
      );
      track(
        isAdd
          ? 'Data Modeling Add DB Collections Failed'
          : 'Data Modeling Diagram Creation Failed',
        {
          ...eventProperties,
          analysis_time_ms: Date.now() - run.log.started,
          relationship_inference_phase_ms: relationPhaseMs,
        },
        connectionInfo
      );
    } finally {
      run.stopUpdates();
      if (activeAnalysisRef.current === run) activeAnalysisRef.current = null;
    }
  };
}

export function retrySave(): DataModelingThunkAction<
  Promise<void>,
  AnalysisProgressActions
> {
  return async (dispatch, getState) => {
    const {
      analysisProgress: { log },
      diagram,
    } = getState();
    if (!selectIsSaveFailed(getState())) return;
    if (log && log.diagramId === diagram?.id) {
      const phases = [...log.phases];
      phases[4] = { started: Date.now(), count: 0 };
      dispatch({
        type: AnalysisProcessActionTypes.ANALYSIS_UPDATED,
        runId: log.id,
        log: { ...log, save: 'saving', phases },
      });
    }
    await dispatch(saveOpenDiagram());
  };
}

// Exported for tests only
export async function getModelFromReanalysis(
  currentModel: StaticModel,
  analyzedCollections: Omit<AnalyzedCollection, 'position'>[],
  inferredRelations: Relationship[],
  layout?: typeof applyLayout
) {
  const initialCollectionsSet = new Set(
    currentModel.collections.map((c) => c.ns)
  );

  const newCollections = analyzedCollections
    .filter((collection) => !initialCollectionsSet.has(collection.ns))
    .map((collection) => ({
      ns: collection.ns,
      fieldData: collection.schema,
      indexes: [],
      shardKey: undefined,
    }));
  // We will reposition in the next step, so lets ignore displayPosition
  const existingCollections = currentModel.collections.map(
    ({ displayPosition, ...coll }) => coll
  );

  const allCollections = [...existingCollections, ...newCollections];

  const positioned = await getInitialLayout({
    collections: allCollections.map((x) => ({
      ns: x.ns,
      schema: x.fieldData,
    })),
    relations: inferredRelations,
    layout,
  });

  // Only consider the relations that involve at least one newly added collection
  // and if it relates to an existing collection, we want to make sure the fields
  // in the relationship still exist in the existing collection's schema
  const existingCollectionsFieldMap = new Map(
    Array.from(
      existingCollections.map((coll) => [
        coll.ns,
        extractFieldsFromFieldData(coll.fieldData),
      ])
    )
  );
  const newRelations = inferredRelations.filter((relation) => {
    const [local, foreign] = relation.relationship;

    const isLocalCollectionNew = !existingCollectionsFieldMap.has(
      local.ns ?? ''
    );
    const isForeignCollectionNew = !existingCollectionsFieldMap.has(
      foreign.ns ?? ''
    );

    // Must involve at least one newly added collection
    const hasNewCollection = isLocalCollectionNew || isForeignCollectionNew;

    // If its an existing collection, verify its fields exist in the schema
    const isLocalFieldsValid =
      isLocalCollectionNew ||
      (existingCollectionsFieldMap
        .get(local.ns ?? '')
        ?.some((fieldPath) => isEqual(fieldPath, local.fields)) ??
        false);

    const isForeignFieldsValid =
      isForeignCollectionNew ||
      (existingCollectionsFieldMap
        .get(foreign.ns ?? '')
        ?.some((fieldPath) => isEqual(fieldPath, foreign.fields)) ??
        false);

    return hasNewCollection && isLocalFieldsValid && isForeignFieldsValid;
  });
  const existingRelations = currentModel.relationships;
  return {
    collections: allCollections.map(
      (coll): StaticModel['collections'][number] => {
        const node = positioned.nodes.find((node) => {
          return node.id === coll.ns;
        });
        const position = node ? node.position : { x: 0, y: 0 };
        return {
          ...coll,
          displayPosition: [position.x, position.y],
        };
      }
    ),
    relationships: [...existingRelations, ...newRelations],
  };
}
