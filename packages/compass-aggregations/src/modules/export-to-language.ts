import { isCollationReady } from './collation-string';
import { getPipelineStringFromBuilderState } from './pipeline-builder/builder-helpers';
import type { PipelineBuilderThunkAction } from '.';

/**
 * Action creator for export to language events.
 *
 * @returns {Function} The export to language function.
 */
export const exportToLanguage = (): PipelineBuilderThunkAction<void> => {
  return (_dispatch, getState, { pipelineBuilder, localAppRegistry }) => {
    const state = getState();
    if (!isCollationReady(state.collationString)) {
      return;
    }
    const pipeline = getPipelineStringFromBuilderState(state, pipelineBuilder);
    localAppRegistry.emit('open-aggregation-export-to-language', pipeline, {
      collation: state.collationString.value
        ? state.collationString.text
        : undefined,
      maxTimeMS: state.maxTimeMS == null ? undefined : String(state.maxTimeMS),
    });
  };
};
