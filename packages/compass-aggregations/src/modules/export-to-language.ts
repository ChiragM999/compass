import { rewriteObjectIdDates } from '@mongodb-js/compass-field-store';
import { isCollationReady } from './collation-string';
import {
  getPipelineFromBuilderState,
  getPipelineStringFromBuilderState,
} from './pipeline-builder/builder-helpers';
import type { PipelineBuilderThunkAction } from '.';

/**
 * Action creator for export to language events.
 *
 * @returns {Function} The export to language function.
 */
export const exportToLanguage = (): PipelineBuilderThunkAction<
  Promise<void>
> => {
  return async (_dispatch, getState, { pipelineBuilder, localAppRegistry }) => {
    const state = getState();
    if (!isCollationReady(state.collationString)) {
      return;
    }
    const pipeline = getPipelineStringFromBuilderState(state, pipelineBuilder);
    const rewritten = rewriteObjectIdDates(pipeline);
    let source = pipeline;
    if (rewritten.converted.length) {
      try {
        await getPipelineFromBuilderState(state, pipelineBuilder);
        if (
          getPipelineStringFromBuilderState(getState(), pipelineBuilder) !==
          pipeline
        )
          return;
        source = rewritten.source;
      } catch {
        // Export the original source when the pipeline cannot run.
      }
    }
    localAppRegistry.emit('open-aggregation-export-to-language', source, {
      collation: state.collationString.value
        ? state.collationString.text
        : undefined,
      maxTimeMS:
        state.maxTimeMS === null || state.maxTimeMS === undefined
          ? undefined
          : String(state.maxTimeMS),
    });
  };
};
