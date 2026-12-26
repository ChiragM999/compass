import React, { useEffect, useMemo } from 'react';
import { connect } from 'react-redux';
import toNS from '@mongodb-js/mongodb-ns';
import {
  Button,
  css,
  DrawerSection,
  ItemActionControls,
  spacing,
  useDrawerActions,
  rafraf,
  useDrawerState,
} from '@mongodb-js/compass-components';
import {
  useActiveWorkspace,
  useIsActiveWorkspaceTab,
} from '@mongodb-js/compass-workspaces/provider';
import {
  deleteCollection,
  deleteRelationship,
  removeField,
  selectCurrentModelFromState,
  type SelectedItems,
} from '../../store/diagram';
import {
  analysisLogOpened,
  showAnalysisLog,
  showDiagramDetails,
} from '../../store/analysis-process';
import type { DataModelingState } from '../../store/reducer';
import { getDefaultRelationshipName } from '../../utils';
import type { FieldPath } from '../../services/data-model-storage';
import { getFieldFromSchema } from '../../utils/schema-traversal';
import { isIdField } from '../../utils/utils';
import AnalysisLogContent from './analysis-log-content';
import FieldDrawerContent from './field-drawer-content';
import CollectionDrawerContent from './collection-drawer-content';
import RelationshipDrawerContent from './relationship-drawer-content';
import DiagramOverviewDrawerContent from './diagram-overview-drawer-content';

export const DATA_MODELING_DRAWER_ID = 'data-modeling-drawer';

const drawerTitleStyles = css({
  display: 'flex',
  alignItems: 'center',
  gap: spacing[200],
  width: '100%',
});

const drawerTitleTextStyles = css({
  flex: 1,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const drawerTitleActionGroupStyles = css({
  marginRight: spacing[200],
});

type DiagramEditorSidePanelProps = {
  hasDiagram: boolean;
  hasLog: boolean;
  showLog: boolean;
  openRequest: string | null;
  onLogOpened: (runId: string) => void;
  onShowLog: () => void;
  onShowDetails: () => void;
  selectedItems: (SelectedItems & { title: string }) | null;
  onDeleteCollection: (ns: string) => void;
  onDeleteRelationship: (rId: string) => void;
  onDeleteField: (ns: string, fieldPath: FieldPath) => void;
};

function VisibleAnalysisLog() {
  const { isDrawerOpen } = useDrawerState();
  return isDrawerOpen ? <AnalysisLogContent /> : null;
}

const getCollection = (namespace: string) => toNS(namespace).collection;

function DiagramEditorSidePanel({
  selectedItems,
  hasDiagram,
  hasLog,
  showLog,
  openRequest,
  onLogOpened,
  onShowLog,
  onShowDetails,
  onDeleteCollection,
  onDeleteRelationship,
  onDeleteField,
}: DiagramEditorSidePanelProps) {
  const { content, label, actions, title, handleAction } = useMemo(() => {
    if (!hasDiagram) {
      return {
        content: null,
      };
    }

    if (selectedItems?.type === 'collection') {
      return {
        title: selectedItems.title,
        label: 'Collection Configuration',
        content: (
          <CollectionDrawerContent
            key={selectedItems.id}
            namespace={selectedItems.id}
          ></CollectionDrawerContent>
        ),
        actions: [
          {
            action: 'delete',
            label: 'Delete Collection',
            icon: 'Trash' as const,
          },
        ],
        handleAction: (actionName: string) => {
          if (actionName === 'delete') {
            onDeleteCollection(selectedItems.id);
          }
        },
      };
    }

    if (selectedItems?.type === 'relationship') {
      return {
        title: selectedItems.title,
        label: 'Relationship Configuration',
        content: (
          <RelationshipDrawerContent
            key={selectedItems.id}
            relationshipId={selectedItems.id}
          ></RelationshipDrawerContent>
        ),
        actions: [
          { action: 'delete', label: 'Delete', icon: 'Trash' as const },
        ],
        handleAction: (actionName: string) => {
          if (actionName === 'delete') {
            onDeleteRelationship(selectedItems.id);
          }
        },
      };
    }

    if (selectedItems?.type === 'field') {
      return {
        title: selectedItems.title,
        label: 'Field Configuration',
        content: (
          <FieldDrawerContent
            key={`${selectedItems.namespace}.${JSON.stringify(
              selectedItems.fieldPath
            )}`}
            namespace={selectedItems.namespace}
            fieldPath={selectedItems.fieldPath}
          ></FieldDrawerContent>
        ),
        actions: [
          ...(!isIdField(selectedItems.fieldPath)
            ? [
                {
                  action: 'delete',
                  label: 'Delete Field',
                  icon: 'Trash' as const,
                },
              ]
            : []),
        ],
        handleAction: (actionName: string) => {
          if (actionName === 'delete') {
            onDeleteField(selectedItems.namespace, selectedItems.fieldPath);
          }
        },
      };
    }

    return {
      title: 'Data Model Overview',
      label: 'Data Model Overview',
      content: <DiagramOverviewDrawerContent />,
    };
  }, [
    hasDiagram,
    selectedItems,
    onDeleteCollection,
    onDeleteRelationship,
    onDeleteField,
  ]);

  // Two diagrams side by side would fill the same drawer section. Otherwise the
  // drawer stays open when the other side becomes active
  const isActiveTab = useIsActiveWorkspaceTab();
  const isOtherDiagramActive =
    useActiveWorkspace()?.type === 'Data Modeling' && !isActiveTab;

  const { openDrawer } = useDrawerActions();
  useEffect(() => {
    if (!openRequest || !showLog || isOtherDiagramActive || !isActiveTab)
      return;
    // Wait for the section to register with the anchor before opening it.
    return rafraf(() => {
      openDrawer(DATA_MODELING_DRAWER_ID);
      onLogOpened(openRequest);
    });
  }, [
    openRequest,
    showLog,
    isActiveTab,
    isOtherDiagramActive,
    onLogOpened,
    openDrawer,
  ]);

  if (isOtherDiagramActive) return null;

  if (showLog && hasLog) {
    return (
      <DrawerSection
        id={DATA_MODELING_DRAWER_ID}
        title={
          <div className={drawerTitleStyles}>
            <span className={drawerTitleTextStyles}>Analysis log</span>
            {hasDiagram && (
              <Button size="small" onClick={onShowDetails}>
                Diagram details
              </Button>
            )}
          </div>
        }
        label="Analysis log"
        glyph="Wrench"
      >
        <VisibleAnalysisLog />
      </DrawerSection>
    );
  }

  if (!content) {
    return null;
  }

  return (
    <DrawerSection
      id={DATA_MODELING_DRAWER_ID}
      title={
        <div className={drawerTitleStyles}>
          <span className={drawerTitleTextStyles} title={title}>
            {title}
          </span>

          {hasLog && (
            <Button size="small" onClick={onShowLog}>
              Analysis log
            </Button>
          )}
          {actions && actions.length > 0 && (
            <ItemActionControls
              actions={actions}
              data-testid="data-modeling-drawer-actions"
              onAction={handleAction}
              className={drawerTitleActionGroupStyles}
              // Because the close button here is out of our control, we have do
              // adjust the actions rendering in a bit of an unconventional way:
              // if there's more than one action available, collapse it to "...",
              // if it's just one, make sure button is not collapsed by setting
              // collapseAfter to >0
              collapseAfter={actions.length > 1 ? 0 : 1}
            ></ItemActionControls>
          )}
        </div>
      }
      label={label}
      glyph="Wrench"
      autoOpen
    >
      {content}
    </DrawerSection>
  );
}

export default connect(
  (state: DataModelingState) => {
    const hasDiagram = !!state.diagram;
    const analysis = {
      hasLog: !!state.analysisProgress.log,
      showLog: state.analysisProgress.showLog,
      openRequest: state.analysisProgress.openRequest,
    };
    const selected = state.diagram?.selectedItems;

    if (!hasDiagram || !selected) {
      return {
        ...analysis,
        hasDiagram,
        selectedItems: null,
      };
    }

    const model = selectCurrentModelFromState(state);

    if (selected.type === 'collection') {
      const doesCollectionExist = model.collections.find((collection) => {
        return collection.ns === selected.id;
      });

      if (!doesCollectionExist) {
        // TODO(COMPASS-9680): When the selected collection doesn't exist then we
        // don't show any selection. We can get into this state with undo/redo.
        return {
          ...analysis,
          hasDiagram,
          selectedItems: null,
        };
      }

      return {
        ...analysis,
        hasDiagram,
        selectedItems: {
          ...selected,
          title: getCollection(selected.id),
        },
      };
    }

    if (selected.type === 'relationship') {
      const relationship = model.relationships.find((relationship) => {
        return relationship.id === selected.id;
      });

      if (!relationship) {
        // TODO(COMPASS-9680): When the selected relationship doesn't exist we don't
        // show any selection. We can get into this state with undo/redo.
        return {
          ...analysis,
          hasDiagram,
          selectedItems: null,
        };
      }

      return {
        ...analysis,
        hasDiagram,
        selectedItems: {
          ...selected,
          title: getDefaultRelationshipName(relationship.relationship),
        },
      };
    }

    if (selected.type === 'field') {
      // TODO(COMPASS-9680): Can be cleaned up after COMPASS-9680 is done (the selection updates with undo/redo)
      const collection = model.collections.find(
        (collection) => collection.ns === selected.namespace
      );
      const field = getFieldFromSchema({
        jsonSchema: collection?.fieldData ?? {},
        fieldPath: selected.fieldPath,
      });
      if (!field) {
        return {
          ...analysis,
          hasDiagram,
          selectedItems: null,
        };
      }

      return {
        ...analysis,
        hasDiagram,
        selectedItems: {
          ...selected,
          title: `${getCollection(
            selected.namespace
          )}.${selected.fieldPath.join('.')}`,
        },
      };
    }
  },
  {
    onLogOpened: analysisLogOpened,
    onShowLog: showAnalysisLog,
    onShowDetails: showDiagramDetails,
    onDeleteCollection: deleteCollection,
    onDeleteRelationship: deleteRelationship,
    onDeleteField: removeField,
  }
)(DiagramEditorSidePanel);
