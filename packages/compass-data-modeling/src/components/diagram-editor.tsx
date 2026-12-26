import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { connect } from 'react-redux';
import type {
  EdgeProps,
  NodeProps,
  DiagramProps,
  FieldId,
} from '@mongodb-js/compass-components';
import {
  Banner,
  WorkspaceContainer,
  css,
  spacing,
  Button,
  useDarkMode,
  useDrawerActions,
  useDrawerState,
  useThrottledProps,
  rafraf,
  Diagram,
  useDiagram,
  useHotkeys,
  useFocusStateIncludingUnfocused,
  FocusStates,
} from '@mongodb-js/compass-components';
import { useIsActiveWorkspaceTab } from '@mongodb-js/compass-workspaces/provider';
import toNS from '@mongodb-js/mongodb-ns';
import type { DataModelingState } from '../store/reducer';
import {
  addNewFieldToCollection,
  moveCollection,
  moveMultipleCollections,
  onAddNestedField,
  selectCollection,
  selectRelationship,
  selectBackground,
  type DiagramState,
  selectCurrentModelFromState,
  selectIsSaveFailed,
  setDiagramNavigation,
  createNewRelationship,
  addCollection,
  selectField,
  deleteCollection,
  deleteRelationship,
  removeField,
  renameField,
  changeFieldType,
  toggleCollectionExpanded,
  toggleFieldExpanded,
} from '../store/diagram';
import {
  retryAnalysis,
  retrySave,
  showAnalysisLog,
  showDiagramDetails,
} from '../store/analysis-process';
import type { FieldPath, StaticModel } from '../services/data-model-storage';
import {
  readFullMapPngView,
  type CurrentDiagramPngView,
} from '../services/export-current-diagram-view';
import {
  collectionToDiagramNode,
  getHighlightedFields,
  relationshipToDiagramEdge,
} from '../utils/nodes-and-edges';
import { FIELD_TYPES } from '../utils/field-types';
import { getNamespaceRelationships } from '../utils/utils';
import {
  type DiagramView,
  followCollection,
  groupDiagramCollections,
  indexDiagramLinks,
  LARGE_DIAGRAM_LIMIT,
  returnToStep,
} from '../utils/diagram-navigation';
import DiagramEditorToolbar from './diagram-editor-toolbar';
import ExportDiagramModal from './export-diagram-modal';
import { DATA_MODELING_DRAWER_ID } from './drawer/diagram-editor-side-panel';
import AnalysisProgressStatus from './analysis-progress-status';
import { DiagramFollowLinks } from './diagram-follow-links';
import { DiagramGroupOverview } from './diagram-group-overview';

const errorBannerStyles = css({
  margin: spacing[200],
  '& > div': {
    display: 'flex',
    alignItems: 'center',
  },
});

const bannerButtonStyles = css({
  marginLeft: 'auto',
});

/**
 * This is a hotfix for COMPASS-9738 where collection names spanning over
 * multiple lines are not accounted for properly in the diagramming package.
 * TODO(COMPASS-9738): Remove this hotfix once we have a proper solution in place.
 */
const diagramStyles = css({
  '[data-nodeid] + div > div > div:first-child > div:nth-child(2)': {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const ErrorBannerWithRetry: React.FunctionComponent<{
  onRetryClick: () => void;
  onShowLog?: () => void;
  retryLabel?: string;
  children?: React.ReactNode;
}> = ({ children, onRetryClick, onShowLog, retryLabel = 'Retry' }) => {
  return (
    <Banner variant="danger" className={errorBannerStyles}>
      <div>{children}</div>
      <Button
        className={bannerButtonStyles}
        size="xsmall"
        onClick={onRetryClick}
      >
        {retryLabel}
      </Button>
      {onShowLog && (
        <Button size="xsmall" onClick={onShowLog}>
          Show log
        </Button>
      )}
    </Banner>
  );
};

const modelPreviewContainerStyles = css({
  display: 'grid',
  gridTemplateColumns: '100%',
  gridTemplateRows: '1fr auto',
  gap: 2,
  height: '100%',
});

const modelPreviewStyles = css({
  minHeight: 0,

  /** reactflow handles this normally, but there is a `* { userSelect: 'text' }` in this project,
   *  which overrides inherited userSelect */
  ['.connectablestart']: {
    userSelect: 'none',
  },
});

const displayContentsStyles = css({
  display: 'contents',
});

const ZOOM_OPTIONS = {
  maxZoom: 1,
  minZoom: 0.25,
};

const FULL_MAP_START_ZOOM = 0.6;
const COLLECTION_NODE_WIDTH = 244;
const COLLECTION_NODE_HEADER_HEIGHT = 64;

const MINIMAP_PROPS = {
  zoomable: true,
  pannable: true,
};

type SelectedItems = NonNullable<DiagramState>['selectedItems'];

const DiagramContent: React.FunctionComponent<{
  diagramLabel: string;
  viewLabel?: string;
  initialCollection?: string;
  database: string | null;
  model: StaticModel | null;
  isInRelationshipDrawingMode: boolean;
  newCollection?: string;
  onAddFieldToObjectField: (
    ns: string,
    parentPath: string[],
    source: 'side_panel' | 'diagram'
  ) => void;
  onAddNewFieldToCollection: (
    ns: string,
    source: 'side_panel' | 'diagram'
  ) => void;
  onMoveCollection: (ns: string, newPosition: [number, number]) => void;
  onMoveMultipleCollections: (
    newPositions: Record<string, [number, number]>
  ) => void;
  onCollectionSelect: (namespace: string) => void;
  onRelationshipSelect: (rId: string) => void;
  onFieldSelect: (namespace: string, fieldPath: FieldPath) => void;
  onRenameField: ({
    ns,
    field,
    newName,
    source,
  }: {
    ns: string;
    field: FieldPath;
    newName: string;
    source: 'diagram';
  }) => void;
  onChangeFieldType: (data: {
    ns: string;
    fieldPath: FieldPath;
    newTypes: string[];
    source: 'diagram';
  }) => void;
  onDiagramBackgroundClicked: () => void;
  onDeleteCollection: (ns: string) => void;
  onDeleteRelationship: (rId: string) => void;
  onDeleteField: (ns: string, fieldPath: FieldPath) => void;
  selectedItems: SelectedItems;
  onCreateNewRelationship: ({
    localNamespace,
    foreignNamespace,
  }: {
    localNamespace: string;
    foreignNamespace: string;
  }) => void;
  onRelationshipDrawn: () => void;
  DiagramComponent?: typeof Diagram;
  onToggleCollectionExpanded: (namespace: string, expanded: boolean) => void;
  onToggleFieldExpanded: (namespace: string, fieldPath: FieldPath) => void;
}> = ({
  diagramLabel,
  viewLabel,
  initialCollection,
  model,
  isInRelationshipDrawingMode,
  newCollection,
  onAddFieldToObjectField,
  onAddNewFieldToCollection,
  onMoveCollection,
  onMoveMultipleCollections,
  onCollectionSelect,
  onRelationshipSelect,
  onFieldSelect,
  onRenameField,
  onChangeFieldType,
  onDiagramBackgroundClicked,
  onCreateNewRelationship,
  onRelationshipDrawn,
  onDeleteCollection,
  onDeleteRelationship,
  onDeleteField,
  selectedItems,
  DiagramComponent = Diagram,
  onToggleCollectionExpanded,
  onToggleFieldExpanded,
}) => {
  const isDarkMode = useDarkMode();
  const diagram = useRef(useDiagram());
  const { openDrawer } = useDrawerActions();
  const { isDrawerOpen } = useDrawerState();
  const [initialTarget] = useState(() =>
    model?.collections.find((collection) => collection.ns === initialCollection)
  );
  const settingInitialViewport = useRef(!!initialTarget);

  const setDiagramContainerRef = useCallback((ref: HTMLDivElement | null) => {
    if (ref) {
      // For debugging purposes, we attach the diagram to the ref.
      Object.assign(ref, { _diagram: diagram.current });
    }
  }, []);

  const nodes = useMemo<NodeProps[]>(() => {
    const highlightedFields = getHighlightedFields(
      selectedItems,
      model?.relationships
    );
    return (model?.collections ?? []).map((coll) => {
      const selected =
        !!selectedItems &&
        selectedItems.type === 'collection' &&
        selectedItems.id === coll.ns;
      const relationships = getNamespaceRelationships(
        coll.ns,
        model?.relationships
      );
      const node = collectionToDiagramNode({
        ...coll,
        highlightedFields,
        selectedField:
          selectedItems?.type === 'field' && selectedItems.namespace === coll.ns
            ? selectedItems.fieldPath
            : undefined,
        selected,
        isInRelationshipDrawingMode,
        relationships,
      });
      if (!selected && coll.ns === initialCollection) {
        node.borderVariant = 'preview';
      }
      return node;
    });
  }, [
    initialCollection,
    model?.collections,
    model?.relationships,
    selectedItems,
    isInRelationshipDrawingMode,
  ]);

  const edges = useMemo<EdgeProps[]>(() => {
    return (model?.relationships ?? []).map((relationship) => {
      const selected =
        !!selectedItems &&
        selectedItems.type === 'relationship' &&
        selectedItems.id === relationship.id;
      return relationshipToDiagramEdge(relationship, selected);
    });
  }, [model?.relationships, selectedItems]);

  useEffect(() => {
    return rafraf(() => {
      if (!initialTarget) {
        void diagram.current.fitView();
        return;
      }
      settingInitialViewport.current = false;
      const node = diagram.current.getNode(initialTarget.ns);
      const [x, y] = initialTarget.displayPosition;
      void diagram.current.setCenter(
        x + (node?.measured?.width ?? COLLECTION_NODE_WIDTH) / 2,
        y + COLLECTION_NODE_HEADER_HEIGHT / 2,
        { zoom: FULL_MAP_START_ZOOM }
      );
    });
  }, [initialTarget]);

  // Center on a new collection when it is added
  const previouslyOpenedDrawer = useRef<boolean>(false);
  useEffect(() => {
    const wasDrawerPreviouslyOpened = previouslyOpenedDrawer.current;
    previouslyOpenedDrawer.current = !!isDrawerOpen;

    if (!newCollection || settingInitialViewport.current) return;
    const node = nodes.find((n) => n.id === newCollection);
    if (!node) return;

    // For calculating the center, we're taking into account the drawer,
    // so that the new node is centered in the visible part.
    const drawerOffset = wasDrawerPreviouslyOpened ? 0 : 240;
    const zoom = diagram.current.getViewport().zoom;
    const drawerOffsetInDiagramCoords = drawerOffset / zoom;
    return rafraf(() => {
      void diagram.current.setCenter(
        node.position.x +
          COLLECTION_NODE_WIDTH / 2 +
          drawerOffsetInDiagramCoords,
        node.position.y + COLLECTION_NODE_HEADER_HEIGHT / 2,
        {
          duration: 500,
          zoom,
        }
      );
    });
  }, [newCollection, nodes, isDrawerOpen]);

  const handleNodesConnect = useCallback(
    (source: string, target: string) => {
      onCreateNewRelationship({
        localNamespace: source,
        foreignNamespace: target,
      });
      onRelationshipDrawn();
      openDrawer(DATA_MODELING_DRAWER_ID);
    },
    [onRelationshipDrawn, onCreateNewRelationship, openDrawer]
  );

  const onNodeClick = useCallback(
    (_evt: React.MouseEvent | null, node: NodeProps) => {
      if (node.type !== 'collection') {
        return;
      }
      onCollectionSelect(node.id);
      openDrawer(DATA_MODELING_DRAWER_ID);
    },
    [onCollectionSelect, openDrawer]
  );

  const onEdgeClick = useCallback(
    (_evt: React.MouseEvent | null, edge: EdgeProps) => {
      onRelationshipSelect(edge.id);
      openDrawer(DATA_MODELING_DRAWER_ID);
    },
    [onRelationshipSelect, openDrawer]
  );

  const onFieldClick = useCallback(
    (
      _evt: React.MouseEvent,
      { id, nodeId: namespace }: { id: FieldId; nodeId: string }
    ) => {
      // Diagramming package accepts both string ids and array of string ids for
      // fields (to represent the field path better). While all current code in
      // compass always uses array of strings as field id, some older saved
      // diagrams might not. Also handling this explicitly is sort of needed
      // anyway to convince typescript that we're doing the right thing
      const fieldPath = Array.isArray(id)
        ? id
        : typeof id === 'string'
          ? [id]
          : undefined;
      if (!fieldPath) {
        return;
      }
      _evt.stopPropagation(); // TODO(COMPASS-9659): should this be handled by the diagramming package?
      onFieldSelect(namespace, fieldPath);
      openDrawer(DATA_MODELING_DRAWER_ID);
    },
    [onFieldSelect, openDrawer]
  );

  const onNodeDragStop = useCallback(
    (evt: React.MouseEvent, node: NodeProps, nodes: NodeProps[]) => {
      if (nodes.length === 1) {
        onMoveCollection(node.id, [node.position.x, node.position.y]);
      } else {
        const newPositions = Object.fromEntries(
          nodes.map((node): [string, [number, number]] => [
            node.id,
            [node.position.x, node.position.y],
          ])
        );
        onMoveMultipleCollections(newPositions);
      }
    },
    [onMoveCollection, onMoveMultipleCollections]
  );

  const onPaneClick = useCallback(() => {
    onDiagramBackgroundClicked();
  }, [onDiagramBackgroundClicked]);

  const onConnect = useCallback(
    ({ source, target }: { source: string; target: string }) => {
      handleNodesConnect(source, target);
    },
    [handleNodesConnect]
  );

  const onClickAddFieldToCollection = useCallback(
    (event: React.MouseEvent<Element>, ns: string) => {
      event.stopPropagation();
      onAddNewFieldToCollection(ns, 'diagram');
    },
    [onAddNewFieldToCollection]
  );

  const onClickAddFieldToObjectField = useCallback(
    (event: React.MouseEvent, nodeId: string, parentPath: string[]) => {
      onAddFieldToObjectField(nodeId, parentPath, 'diagram');
    },
    [onAddFieldToObjectField]
  );

  const onFieldTypeChange = useCallback(
    (ns: string, fieldPath: FieldPath, newTypes: string[]) => {
      onChangeFieldType({
        ns,
        fieldPath,
        newTypes,
        source: 'diagram',
      });
    },
    [onChangeFieldType]
  );

  const deleteItem = useCallback(() => {
    switch (selectedItems?.type) {
      case 'collection':
        onDeleteCollection(selectedItems.id);
        break;
      case 'relationship':
        onDeleteRelationship(selectedItems.id);
        break;
      case 'field':
        onDeleteField(selectedItems.namespace, selectedItems.fieldPath);
        break;
      default:
        break;
    }
  }, [selectedItems, onDeleteCollection, onDeleteRelationship, onDeleteField]);
  // The hotkeys work in the whole window: don't delete anything here when the
  // key was pressed on the other side of a split
  const isActiveTab = useIsActiveWorkspaceTab();
  useHotkeys('Backspace', deleteItem, { enabled: isActiveTab }, [deleteItem]);
  useHotkeys('Delete', deleteItem, { enabled: isActiveTab }, [deleteItem]);
  useHotkeys(
    'Escape',
    () => {
      onDiagramBackgroundClicked();
    },
    { enabled: isActiveTab },
    [onDiagramBackgroundClicked]
  );

  const handleNodeExpandedToggle = useCallback(
    (evt: React.MouseEvent, nodeId: string, expanded: boolean) => {
      evt.preventDefault();
      evt.stopPropagation();
      onToggleCollectionExpanded(nodeId, expanded);
    },
    [onToggleCollectionExpanded]
  );

  const handleFieldExpandedToggle = useCallback(
    (evt: React.MouseEvent, nodeId: string, fieldPath: FieldPath) => {
      evt.preventDefault();
      evt.stopPropagation();
      onToggleFieldExpanded(nodeId, fieldPath);
    },
    [onToggleFieldExpanded]
  );

  const diagramProps: DiagramProps = useMemo(
    () =>
      ({
        isDarkMode,
        title: diagramLabel,
        edges,
        nodes,
        zoomOnScroll: false,
        zoomOnPinch: true,
        panOnScroll: true,
        onAddFieldToNodeClick: onClickAddFieldToCollection,
        onAddFieldToObjectFieldClick: onClickAddFieldToObjectField,
        onNodeClick,
        onPaneClick,
        onEdgeClick,
        onFieldClick,
        onFieldNameChange: (ns, field, newName) =>
          onRenameField({ ns, field, newName, source: 'diagram' }),
        onFieldTypeChange,
        onNodeDragStop,
        onConnect,
        onNodeExpandToggle: handleNodeExpandedToggle,
        onFieldExpandToggle: handleFieldExpandedToggle,
        fieldTypes: FIELD_TYPES,
      }) satisfies DiagramProps,
    [
      isDarkMode,
      diagramLabel,
      edges,
      nodes,
      onClickAddFieldToCollection,
      onClickAddFieldToObjectField,
      onNodeClick,
      onPaneClick,
      onEdgeClick,
      onFieldClick,
      onRenameField,
      onFieldTypeChange,
      onNodeDragStop,
      onConnect,
      handleNodeExpandedToggle,
      handleFieldExpandedToggle,
    ]
  );

  const throttledDiagramProps = useThrottledProps(diagramProps);

  return (
    <div
      ref={setDiagramContainerRef}
      className={modelPreviewContainerStyles}
      data-testid="diagram-editor-container"
      aria-label={viewLabel}
      role={viewLabel ? 'region' : undefined}
    >
      <div className={modelPreviewStyles} data-testid="model-preview">
        <DiagramComponent
          {...throttledDiagramProps}
          // With threshold too low clicking sometimes gets confused with
          // dragging.
          nodeDragThreshold={5}
          minimapProps={MINIMAP_PROPS}
          fitViewOptions={ZOOM_OPTIONS}
          className={diagramStyles}
        />
      </div>
    </div>
  );
};

const ConnectedDiagramContent = connect(
  (state: DataModelingState) => {
    const { diagram } = state;
    const model = diagram ? selectCurrentModelFromState(state) : null;
    return {
      model,
      diagramLabel: diagram?.name || 'Schema Preview',
      selectedItems: state.diagram?.selectedItems ?? null,
      newCollection: diagram?.draftCollection,
      database: model?.collections[0]?.ns
        ? toNS(model.collections[0].ns).database
        : null, // TODO(COMPASS-9718): use diagram.database
    };
  },
  {
    onAddNewFieldToCollection: addNewFieldToCollection,
    onAddFieldToObjectField: onAddNestedField,
    onMoveCollection: moveCollection,
    onMoveMultipleCollections: moveMultipleCollections,
    onCollectionSelect: selectCollection,
    onRelationshipSelect: selectRelationship,
    onFieldSelect: selectField,
    onRenameField: renameField,
    onChangeFieldType: changeFieldType,
    onDiagramBackgroundClicked: selectBackground,
    onCreateNewRelationship: createNewRelationship,
    onDeleteCollection: deleteCollection,
    onDeleteRelationship: deleteRelationship,
    onDeleteField: removeField,
    onToggleCollectionExpanded: toggleCollectionExpanded,
    onToggleFieldExpanded: toggleFieldExpanded,
  }
)(DiagramContent);

const DiagramEditor: React.FunctionComponent<{
  step: DataModelingState['step'];
  diagramId?: string;
  model: StaticModel | null;
  navigation: NonNullable<DiagramState>['navigation'];
  onCollectionSelect: (ns: string) => void;
  onNavigationChange: (view: DiagramView | undefined, trail?: string[]) => void;
  hasLog: boolean;
  analysisOutcome?: 'failed' | 'canceled';
  saveFailed: boolean;
  onRetrySave: () => void;
  onShowLog: () => void;
  onShowDetails: () => void;
  onRetryClick: () => void;
  onAddCollectionClick: () => void;
  DiagramComponent?: typeof Diagram;
}> = ({
  step,
  diagramId,
  model,
  navigation,
  onCollectionSelect,
  onNavigationChange,
  hasLog,
  analysisOutcome,
  saveFailed,
  onRetrySave,
  onShowLog,
  onShowDetails,
  onRetryClick,
  onAddCollectionClick,
  DiagramComponent = Diagram,
}) => {
  const { openDrawer } = useDrawerActions();
  const focusFollowOnMount = useRef(false);
  const viewContentId = useId();
  const viewContent = useRef<HTMLDivElement>(null);
  const pngViewRef = useRef<(() => CurrentDiagramPngView | undefined) | null>(
    null
  );
  const largeModel =
    model && model.collections.length > LARGE_DIAGRAM_LIMIT ? model : null;
  const view = navigation?.view ?? 'Follow links';
  const index = useMemo(
    () => largeModel && indexDiagramLinks(largeModel),
    [largeModel]
  );
  const groups = useMemo(
    () => index && groupDiagramCollections(index),
    [index]
  );
  const trail = useMemo(() => {
    if (navigation?.trail.length) return navigation.trail;
    return index?.sorted.length ? [index.sorted[0]] : [];
  }, [navigation, index]);
  const current = trail[trail.length - 1];
  let content;

  const [isInRelationshipDrawingMode, setIsInRelationshipDrawingMode] =
    useState(false);

  useLayoutEffect(() => {
    if (model && !largeModel && navigation) {
      onNavigationChange(undefined);
    } else if (index && current && !navigation?.trail.length) {
      onNavigationChange(view, trail);
    }
  }, [
    current,
    index,
    largeModel,
    model,
    navigation,
    onNavigationChange,
    trail,
    view,
  ]);

  const changeView = (next: DiagramView) => {
    if (next === view) return;
    focusFollowOnMount.current = next === 'Follow links';
    onNavigationChange(next, trail);
    setIsInRelationshipDrawingMode(false);
  };

  const goTo = (nextTrail: string[]) => {
    onNavigationChange('Follow links', nextTrail);
  };

  const handleRelationshipDrawingToggle = useCallback(() => {
    if (largeModel && view !== 'Full map')
      onNavigationChange('Full map', trail);
    setIsInRelationshipDrawingMode((prev) => !prev);
  }, [largeModel, view, onNavigationChange, trail]);

  const onRelationshipDrawn = useCallback(() => {
    setIsInRelationshipDrawingMode(false);
  }, []);

  const handleAddCollectionClick = useCallback(() => {
    onAddCollectionClick();
    onShowDetails();
    openDrawer(DATA_MODELING_DRAWER_ID);
  }, [openDrawer, onAddCollectionClick, onShowDetails]);

  const [focusProps, focusState] = useFocusStateIncludingUnfocused();

  if (step === 'NO_DIAGRAM_SELECTED') {
    return null;
  }

  if (step === 'ANALYZING') {
    content = <AnalysisProgressStatus />;
  }

  if (step === 'ANALYSIS_FAILED') {
    content = (
      <ErrorBannerWithRetry onRetryClick={onRetryClick} onShowLog={onShowLog}>
        Analysis failed
      </ErrorBannerWithRetry>
    );
  }

  if (step === 'ANALYSIS_CANCELED') {
    content = (
      <ErrorBannerWithRetry onRetryClick={onRetryClick} onShowLog={onShowLog}>
        Analysis canceled
      </ErrorBannerWithRetry>
    );
  }

  if (
    step === 'EDITING' &&
    diagramId &&
    index &&
    groups &&
    view === 'Follow links'
  ) {
    content = (
      <DiagramFollowLinks
        key={diagramId}
        index={index}
        trail={trail}
        pngViewRef={pngViewRef}
        focusOnMountRef={focusFollowOnMount}
        onFollow={(ns) => goTo(followCollection(trail, ns))}
        onStep={(step) => goTo(returnToStep(trail, step))}
        onOpenDetails={(ns) => {
          onCollectionSelect(ns);
          onShowDetails();
          openDrawer(DATA_MODELING_DRAWER_ID);
        }}
      />
    );
  } else if (
    step === 'EDITING' &&
    diagramId &&
    index &&
    groups &&
    view === 'Overview'
  ) {
    content = (
      <DiagramGroupOverview
        key={diagramId}
        index={index}
        groups={groups}
        current={current}
        pngViewRef={pngViewRef}
        onChoose={(ns) => {
          focusFollowOnMount.current = true;
          goTo(followCollection(trail, ns));
        }}
      />
    );
  } else if (step === 'EDITING' && diagramId) {
    content = (
      <ConnectedDiagramContent
        key={diagramId}
        viewLabel={largeModel ? 'Full map' : undefined}
        initialCollection={largeModel ? current : undefined}
        isInRelationshipDrawingMode={isInRelationshipDrawingMode}
        onRelationshipDrawn={onRelationshipDrawn}
        DiagramComponent={DiagramComponent}
      ></ConnectedDiagramContent>
    );
  }

  return (
    <div className={displayContentsStyles} {...focusProps}>
      <WorkspaceContainer
        toolbar={
          <DiagramEditorToolbar
            diagramEditorHasFocus={focusState !== FocusStates.NoFocus}
            view={largeModel ? view : undefined}
            viewContentId={viewContentId}
            onViewChange={changeView}
            onRelationshipDrawingToggle={handleRelationshipDrawingToggle}
            isInRelationshipDrawingMode={isInRelationshipDrawingMode}
            onAddCollectionClick={handleAddCollectionClick}
            onShowAnalysisLog={hasLog ? onShowLog : undefined}
          />
        }
      >
        {step === 'EDITING' && analysisOutcome && (
          <ErrorBannerWithRetry
            onRetryClick={onRetryClick}
            onShowLog={onShowLog}
          >
            {analysisOutcome === 'failed'
              ? 'Analysis failed'
              : 'Analysis canceled'}
          </ErrorBannerWithRetry>
        )}
        {step === 'EDITING' && saveFailed && (
          <ErrorBannerWithRetry
            onRetryClick={onRetrySave}
            onShowLog={hasLog ? onShowLog : undefined}
            retryLabel="Retry save"
          >
            Diagram open. Save failed.
          </ErrorBannerWithRetry>
        )}
        {largeModel ? (
          <div
            id={viewContentId}
            ref={viewContent}
            className={displayContentsStyles}
          >
            {content}
          </div>
        ) : (
          content
        )}
        <ExportDiagramModal
          collectionCount={model?.collections.length ?? 0}
          getPngView={(diagram) => {
            if (view !== 'Full map') return pngViewRef.current?.();
            return readFullMapPngView(
              viewContent.current?.querySelector(
                '[data-testid="model-preview"]'
              ) ?? null,
              diagram
            );
          }}
        />
      </WorkspaceContainer>
    </div>
  );
};

export default connect(
  (state: DataModelingState) => {
    const { diagram, step } = state;
    const outcome = state.analysisProgress.log?.outcome;
    return {
      step: step,
      diagramId: diagram?.id,
      model:
        diagram && step === 'EDITING'
          ? selectCurrentModelFromState(state)
          : null,
      navigation: diagram?.navigation,
      hasLog: !!state.analysisProgress.log,
      analysisOutcome:
        outcome === 'failed' || outcome === 'canceled' ? outcome : undefined,
      saveFailed: selectIsSaveFailed(state),
    };
  },
  {
    onRetryClick: retryAnalysis,
    onRetrySave: retrySave,
    onShowLog: showAnalysisLog,
    onShowDetails: showDiagramDetails,
    onAddCollectionClick: addCollection,
    onCollectionSelect: selectCollection,
    onNavigationChange: setDiagramNavigation,
  }
)(DiagramEditor);
