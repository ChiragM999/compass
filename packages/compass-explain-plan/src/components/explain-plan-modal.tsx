import { connect } from 'react-redux';
import React from 'react';
import {
  Button,
  SpinLoaderWithLabel,
  Modal,
  ModalFooter,
  ModalHeader,
  spacing,
  css,
  Link,
  Icon,
  Tooltip,
} from '@mongodb-js/compass-components';
import type { CollectionTabPluginMetadata } from '@mongodb-js/compass-collection';
import { useAssistantActions } from '@mongodb-js/compass-assistant';
import type { ExplainPlanModalState } from '../stores/explain-plan-modal-store';
import {
  closeExplainPlanModal,
  keepBaseline,
  removeBaseline,
} from '../stores/explain-plan-modal-store';
import { ExplainPlanView } from './explain-plan-view';

export type ExplainPlanModalProps = Partial<
  Pick<
    ExplainPlanModalState,
    | 'isModalOpen'
    | 'status'
    | 'explainPlan'
    | 'rawExplainPlan'
    | 'error'
    | 'operationType'
    | 'initialViewType'
    | 'baseline'
    | 'currentSummary'
  >
> &
  Pick<CollectionTabPluginMetadata, 'namespace' | 'isDataLake'> & {
    onModalClose: () => void;
    onKeepBaseline?: () => void;
    onRemoveBaseline?: () => void;
  };

const explainPlanModalContentStyles = css({
  '& > div': {
    display: 'grid',
    gridTemplateColumns: '1fr',
    gridTemplateRows: 'auto 1fr auto',
  },
});

const explainPlanModalLoadingStyles = css({
  flex: 1,
  minHeight: spacing[1600] * 2,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});

const explainPlanModalBodyStyles = css({
  paddingTop: spacing[400],
  paddingLeft: spacing[800],
  paddingRight: spacing[800],
  overflow: 'hidden',
});

const headerWithButtonStyles = css({
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'space-between',
  paddingRight: spacing[800],
});

const headerContentStyles = css({
  flex: 1,
});

const headerButtonSectionStyles = css({
  marginTop: spacing[800],
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
});

const tooltipTriggerStyles = css({
  height: '100%',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});

const footerActionsStyles = css({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexWrap: 'wrap',
  gap: spacing[200],
});

const loaderContainerStyles = css({
  height: '100%',
  display: 'flex',
});

const Loader: React.FunctionComponent = () => {
  return (
    <div
      className={explainPlanModalLoadingStyles}
      data-testid="explain-plan-loading"
    >
      <SpinLoaderWithLabel progressText="Running explain"></SpinLoaderWithLabel>
    </div>
  );
};

export const ExplainPlanModal: React.FunctionComponent<
  ExplainPlanModalProps
> = ({
  isModalOpen = false,
  status = 'initial',
  explainPlan,
  rawExplainPlan,
  error,
  operationType,
  initialViewType = 'tree',
  onModalClose,
  baseline,
  currentSummary,
  onKeepBaseline,
  onRemoveBaseline,
}) => {
  const { interpretExplainPlan } = useAssistantActions();

  return (
    <Modal
      data-testid="explain-plan-modal"
      className={explainPlanModalContentStyles}
      open={isModalOpen}
      setOpen={onModalClose}
      fullScreen={true}
    >
      <div className={headerWithButtonStyles}>
        <div className={headerContentStyles}>
          <ModalHeader
            title="Explain Plan"
            subtitle={
              <div>
                Explain provides key execution metrics that help diagnose slow
                queries and optimize index usage.&nbsp;
                <Link
                  href="https://www.mongodb.com/docs/upcoming/reference/explain-results/#mongodb-data-explain.executionStats"
                  target="_blank"
                >
                  Learn more
                </Link>
              </div>
            }
          />
        </div>
        {explainPlan && interpretExplainPlan && (
          <div className={headerButtonSectionStyles}>
            <Button
              size="small"
              variant="default"
              leftGlyph={<Icon glyph="Sparkle" />}
              data-testid="interpret-for-me-button"
              onClick={() => {
                onModalClose();
                interpretExplainPlan({
                  namespace: explainPlan.namespace,
                  explainPlan: JSON.stringify(explainPlan),
                  operationType: operationType ?? 'aggregation',
                });
              }}
              disabled={status !== 'ready'}
            >
              Interpret
            </Button>
            <Tooltip
              triggerEvent="hover"
              trigger={
                <span className={tooltipTriggerStyles}>
                  <Icon glyph="InfoWithCircle" />
                </span>
              }
            >
              Understand Explain output in natural language and get suggestions
              to improve performance
            </Tooltip>
          </div>
        )}
      </div>

      <div className={explainPlanModalBodyStyles}>
        {status === 'loading' && (
          <div className={loaderContainerStyles}>
            <Loader></Loader>
          </div>
        )}

        {(status === 'ready' || status === 'error') && (
          <ExplainPlanView
            explainPlan={explainPlan}
            rawExplainPlan={rawExplainPlan}
            error={error}
            initialViewType={initialViewType}
            baseline={baseline === currentSummary ? null : baseline}
            currentSummary={currentSummary}
          ></ExplainPlanView>
        )}
      </div>

      <ModalFooter>
        <div className={footerActionsStyles}>
          {baseline && (
            <>
              <span role="status">
                {baseline === currentSummary || !currentSummary
                  ? 'Baseline kept. Run another Explain to compare.'
                  : 'Baseline kept'}
              </span>
              <Button onClick={onRemoveBaseline}>Remove</Button>
            </>
          )}
          {!baseline && status === 'ready' && currentSummary && (
            <Button onClick={onKeepBaseline}>Keep for comparison</Button>
          )}
          <Button onClick={onModalClose} data-testid="explain-close-button">
            {status === 'loading' ? 'Cancel' : 'Close'}
          </Button>
        </div>
      </ModalFooter>
    </Modal>
  );
};

const ConnectedExplainPlanModal = connect(
  (state: ExplainPlanModalState) => {
    return {
      isModalOpen: state.isModalOpen,
      status: state.status,
      explainPlan: state.explainPlan,
      rawExplainPlan: state.rawExplainPlan,
      error: state.error,
      operationType: state.operationType,
      initialViewType: state.initialViewType,
      baseline: state.baseline,
      currentSummary: state.currentSummary,
    };
  },
  {
    onModalClose: closeExplainPlanModal,
    onKeepBaseline: keepBaseline,
    onRemoveBaseline: removeBaseline,
  }
)(ExplainPlanModal);

export default ConnectedExplainPlanModal;
