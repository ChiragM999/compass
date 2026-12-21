import React from 'react';
import { connect } from 'react-redux';
import { Resizable } from 're-resizable';
import {
  css,
  cx,
  palette,
  spacing,
  useDarkMode,
} from '@mongodb-js/compass-components';

import ResizeHandle from '../../resize-handle';
import type { RootState } from '../../../modules';
import {
  addStage,
  moveStage,
  addWizard,
} from '../../../modules/pipeline-builder/stage-editor';
import AggregationSidePanel from '../../aggregation-side-panel';
import PipelineBuilderInputDocuments from '../../pipeline-builder-input-documents';
import AddStage from '../../add-stage';
import UseCaseDroppableArea from '../../use-case-droppable-area';
import type { StageIdAndType } from '../../../modules/pipeline-builder/stage-editor';
import PipelineBuilderDndWrapper from './dnd-wrapper';
import { SortableList } from './sortable-list';

const pipelineWorkspaceContainerStyles = css({
  position: 'relative',
  height: '100%',
  paddingBottom: spacing[400],
  width: '100%',
  overflow: 'auto',
});

// The same colour as the workspace behind it. Only a scroll area with an opaque
// background is scrolled by the compositor on screens that use subpixel text.
// Without one, every scroll step repaints the area and sorts all painted
// content into layers again
const pipelineWorkspaceContainerLightStyles = css({
  backgroundColor: palette.white,
});

const pipelineWorkspaceContainerDarkStyles = css({
  backgroundColor: palette.black,
});

const pipelineWorkspaceStyles = css({
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%',
  flexGrow: 1,
});

export type PipelineBuilderUIWorkspaceProps = {
  stagesIdAndType: StageIdAndType[];
  isSidePanelOpen: boolean;
  onStageMoveEnd: (from: number, to: number) => void;
  onStageAddAfterEnd: (after?: number) => void;
  onUseCaseDropped: (
    useCaseId: string,
    stageOperator: string,
    after?: number
  ) => void;
};

export const PipelineBuilderUIWorkspace: React.FunctionComponent<
  PipelineBuilderUIWorkspaceProps
> = ({
  stagesIdAndType,
  isSidePanelOpen,
  onStageMoveEnd,
  onStageAddAfterEnd,
  onUseCaseDropped,
}) => {
  const darkMode = useDarkMode();
  return (
    <PipelineBuilderDndWrapper
      stagesIdAndType={stagesIdAndType}
      onStageMoveEnd={onStageMoveEnd}
      onUseCaseDropped={onUseCaseDropped}
    >
      <div
        data-testid="pipeline-builder-ui-workspace"
        className={cx(
          pipelineWorkspaceContainerStyles,
          darkMode
            ? pipelineWorkspaceContainerDarkStyles
            : pipelineWorkspaceContainerLightStyles
        )}
      >
        <div className={pipelineWorkspaceStyles}>
          <PipelineBuilderInputDocuments />
          <SortableList
            stagesIdAndType={stagesIdAndType}
            onStageAddAfterEnd={onStageAddAfterEnd}
          />
          <UseCaseDroppableArea index={stagesIdAndType.length - 1} />
          <AddStage variant="button" onAddStage={onStageAddAfterEnd} />
        </div>
      </div>
      {isSidePanelOpen && (
        <Resizable
          defaultSize={{ width: '25%', height: 'auto' }}
          minWidth={'15%'}
          maxWidth={'50%'}
          enable={{ left: true }}
          handleComponent={{ left: <ResizeHandle /> }}
          handleStyles={{
            left: {
              left: '0px', // default is -5px
              // The sidepanel container is a card with radius.
              // Having padding top, cleans the UI.
              paddingTop: spacing[200],
              height: `calc(100% - ${spacing[200]}px)`,
            },
          }}
        >
          <AggregationSidePanel />
        </Resizable>
      )}
    </PipelineBuilderDndWrapper>
  );
};

const mapState = (state: RootState) => {
  return {
    stagesIdAndType: state.pipelineBuilder.stageEditor.stagesIdAndType,
    isSidePanelOpen: state.sidePanel.isPanelOpen,
  };
};

const mapDispatch = {
  onStageMoveEnd: moveStage,
  onStageAddAfterEnd: addStage,
  onUseCaseDropped: addWizard,
};

export default connect(mapState, mapDispatch)(PipelineBuilderUIWorkspace);
