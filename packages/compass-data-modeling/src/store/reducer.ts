import type { AnyAction } from 'redux';
import { combineReducers } from 'redux';
import type { ThunkAction } from 'redux-thunk';
import { type openToast as _openToast } from '@mongodb-js/compass-components';
import type {
  GenerateDiagramWizardActions,
  GenerateDiagramWizardActionTypes,
} from './generate-diagram-wizard';
import { generateDiagramWizardReducer } from './generate-diagram-wizard';
import {
  type AnalysisProgressActions,
  AnalysisProcessActionTypes,
  analysisProcessReducer,
} from './analysis-process';
import type { DiagramActions, DiagramActionTypes } from './diagram';
import { diagramReducer, failedSaveReducer } from './diagram';
import { stepReducer } from './step';
import type {
  ExportDiagramActionTypes,
  ExportDiagramActions,
} from './export-diagram';
import { exportDiagramReducer } from './export-diagram';
import type {
  ReselectCollectionsWizardActions,
  ReselectCollectionsWizardActionTypes,
} from './reselect-collections-wizard';
import { reselectCollectionsWizardReducer } from './reselect-collections-wizard';
import type { AnalysisRun } from './analysis-log';
import { isAction } from './util';
import type { DataModelingStoreServices } from '.';

const reducer = combineReducers({
  step: stepReducer,
  generateDiagramWizard: generateDiagramWizardReducer,
  analysisProgress: analysisProcessReducer,
  diagram: diagramReducer,
  failedSave: failedSaveReducer,
  exportDiagram: exportDiagramReducer,
  reselectCollections: reselectCollectionsWizardReducer,
});

export type DataModelingActions =
  | GenerateDiagramWizardActions
  | AnalysisProgressActions
  | DiagramActions
  | ExportDiagramActions
  | ReselectCollectionsWizardActions;

type _ActionTypes = typeof GenerateDiagramWizardActionTypes &
  typeof AnalysisProcessActionTypes &
  typeof DiagramActionTypes &
  typeof ExportDiagramActionTypes &
  typeof ReselectCollectionsWizardActionTypes;

export type DataModelingActionTypes = _ActionTypes[keyof _ActionTypes];

export type DataModelingState = ReturnType<typeof reducer>;

export type DataModelingExtraArgs = DataModelingStoreServices & {
  activeAnalysisRef: { current: AnalysisRun | null };
  cancelExportControllerRef: { current: AbortController | null };
  openToast: typeof _openToast;
};

export type DataModelingThunkAction<R, A extends AnyAction> = ThunkAction<
  R,
  DataModelingState,
  DataModelingExtraArgs,
  A
>;

export default function dataModelingReducer(
  state: DataModelingState | undefined,
  action: AnyAction
) {
  if (
    state &&
    (isAction(action, AnalysisProcessActionTypes.ANALYSIS_UPDATED) ||
      isAction(action, AnalysisProcessActionTypes.ANALYSIS_FINISHED)) &&
    action.runId !== state.analysisProgress.log?.id
  ) {
    return state;
  }
  return reducer(state, action);
}
