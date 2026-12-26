import React, { useMemo } from 'react';
import { connect } from 'react-redux';
import { Button, css, DiagramProvider } from '@mongodb-js/compass-components';
import { useOpenWorkspace } from '@mongodb-js/compass-workspaces/provider';
import type { DataModelingState } from '../store/reducer';
import { selectIsSaveFailed } from '../store/diagram';
import { useDataModelSavedItems } from '../provider';
import DiagramEditor from './diagram-editor';
import SavedDiagramsList from './saved-diagrams-list';
import NewDiagramFormModal from './new-diagram/new-diagram-modal';
import DiagramEditorSidePanel from './drawer/diagram-editor-side-panel';
import ReselectCollectionsModal from './reselect-collections-modal';

type DataModelingProps = {
  showList: boolean;
  currentDiagramId?: string;
  keepDraftOpen: boolean;
};

const deletedDiagramContainerStyles = css({
  height: '100%',
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexDirection: 'column',
  gap: '16px',
});

const DeletedDiagramInfo: React.FunctionComponent = () => {
  const { openDataModelingWorkspace } = useOpenWorkspace();
  return (
    <div className={deletedDiagramContainerStyles}>
      <div>This data model has been deleted.</div>
      <Button
        onClick={() => openDataModelingWorkspace({ newTab: false })}
        variant="primary"
      >
        Back to Data Modeling
      </Button>
    </div>
  );
};

const DataModeling: React.FunctionComponent<DataModelingProps> = ({
  showList,
  currentDiagramId,
  keepDraftOpen,
}) => {
  const dataModels = useDataModelSavedItems();
  const showDeletedInfo = useMemo(() => {
    return (
      !keepDraftOpen &&
      currentDiagramId &&
      !dataModels.items.some((item) => item.id === currentDiagramId)
    );
  }, [dataModels.items, currentDiagramId, keepDraftOpen]);
  return (
    <>
      {showList ? (
        <SavedDiagramsList></SavedDiagramsList>
      ) : showDeletedInfo ? (
        <DeletedDiagramInfo />
      ) : (
        <DiagramProvider>
          <DiagramEditor />
          <DiagramEditorSidePanel />
        </DiagramProvider>
      )}
      <NewDiagramFormModal></NewDiagramFormModal>
      <ReselectCollectionsModal></ReselectCollectionsModal>
    </>
  );
};

export default connect((state: DataModelingState) => {
  return {
    showList: state.step === 'NO_DIAGRAM_SELECTED',
    currentDiagramId: state.diagram?.id,
    keepDraftOpen:
      selectIsSaveFailed(state) ||
      (!!state.analysisProgress.log &&
        (state.analysisProgress.log.diagramId === state.diagram?.id ||
          (state.analysisProgress.log.mode === 'create' &&
            state.analysisProgress.log.outcome === 'running')) &&
        state.analysisProgress.log.save !== 'saved'),
  };
})(DataModeling);
