import type { Reducer } from 'redux';
import { UUID } from 'bson';
import {
  getCoordinatesForNewNode,
  type openToast as _openToast,
  showConfirmation,
  showPrompt,
} from '@mongodb-js/compass-components';
import type { DataModelStorageService } from '../provider';
import {
  type DataModelCollection,
  type EditAction,
  type FieldPath,
  type Relationship,
  validateEdit,
  type Edit,
  type MongoDBDataModelDescription,
  type StaticModel,
} from '../services/data-model-storage';
import {
  getDiagramContentsFromFile,
  getDiagramName,
} from '../services/open-and-download-diagram';
import { collectionToBaseNodeForLayout } from '../utils/nodes-and-edges';
import {
  getFieldFromSchema,
  getSchemaWithNewTypes,
} from '../utils/schema-traversal';
import {
  extractFieldsFromFieldData,
  getNewUnusedFieldName,
} from '../utils/schema';
import {
  type DiagramView,
  followCollection,
  LARGE_DIAGRAM_LIMIT,
  reconcileTrail,
} from '../utils/diagram-navigation';
import type { DataModelingState, DataModelingThunkAction } from './reducer';
import { AnalysisProcessActionTypes } from './analysis-process';
import { applyEdit as _applyEdit } from './apply-edit';
import { isAction } from './util';

function isNonEmptyArray<T>(arr: T[]): arr is [T, ...T[]] {
  return Array.isArray(arr) && arr.length > 0;
}

export type SelectedItems =
  | {
      type: 'collection' | 'relationship';
      id: string;
    }
  | {
      type: 'field';
      namespace: string;
      fieldPath: FieldPath;
    };

export type DiagramState =
  | (Omit<MongoDBDataModelDescription, 'edits'> & {
      edits: {
        prev: Edit[][];
        current: [Edit, ...Edit[]];
        next: Edit[][];
      };
      selectedItems: SelectedItems | null;
      draftCollection?: string;
      navigation?: DiagramNavigation;
    })
  | null; // null when no diagram is currently open

type DiagramNavigation = { view: DiagramView; trail: string[] };

export const DiagramActionTypes = {
  NAVIGATION_CHANGED: 'data-modeling/diagram/NAVIGATION_CHANGED',
  OPEN_DIAGRAM: 'data-modeling/diagram/OPEN_DIAGRAM',
  RENAME_DIAGRAM: 'data-modeling/diagram/RENAME_DIAGRAM',
  DELETE_DIAGRAM: 'data-modeling/diagram/DELETE_DIAGRAM',
  APPLY_INITIAL_LAYOUT: 'data-modeling/diagram/APPLY_INITIAL_LAYOUT',
  APPLY_EDIT: 'data-modeling/diagram/APPLY_EDIT',
  UNDO_EDIT: 'data-modeling/diagram/UNDO_EDIT',
  REDO_EDIT: 'data-modeling/diagram/REDO_EDIT',
  REVERT_FAILED_EDIT: 'data-modeling/diagram/REVERT_FAILED_EDIT',
  SAVE_FINISHED: 'data-modeling/diagram/SAVE_FINISHED',
  COLLECTION_SELECTED: 'data-modeling/diagram/COLLECTION_SELECTED',
  RELATIONSHIP_SELECTED: 'data-modeling/diagram/RELATIONSHIP_SELECTED',
  FIELD_SELECTED: 'data-modeling/diagram/FIELD_SELECTED',
  DIAGRAM_BACKGROUND_SELECTED:
    'data-modeling/diagram/DIAGRAM_BACKGROUND_SELECTED',
} as const;

export type OpenDiagramAction = {
  type: typeof DiagramActionTypes.OPEN_DIAGRAM;
  diagram: MongoDBDataModelDescription;
};

export type RenameDiagramAction = {
  type: typeof DiagramActionTypes.RENAME_DIAGRAM;
  id: string;
  name: string;
};

export type DeleteDiagramAction = {
  type: typeof DiagramActionTypes.DELETE_DIAGRAM;
  id: string;
};

export type ApplyEditAction = {
  type: typeof DiagramActionTypes.APPLY_EDIT;
  edit: Edit;
};

export type UndoEditAction = {
  type: typeof DiagramActionTypes.UNDO_EDIT;
};

export type RevertFailedEditAction = {
  type: typeof DiagramActionTypes.REVERT_FAILED_EDIT;
};

export type RedoEditAction = {
  type: typeof DiagramActionTypes.REDO_EDIT;
};

export type SaveFinishedAction = {
  type: typeof DiagramActionTypes.SAVE_FINISHED;
  id: string;
  saved: boolean;
  time: number;
};

export type CollectionSelectedAction = {
  type: typeof DiagramActionTypes.COLLECTION_SELECTED;
  namespace: string;
};

export type RelationSelectedAction = {
  type: typeof DiagramActionTypes.RELATIONSHIP_SELECTED;
  relationshipId: string;
};

export type FieldSelectedAction = {
  type: typeof DiagramActionTypes.FIELD_SELECTED;
  namespace: string;
  fieldPath: FieldPath;
};

export type DiagramBackgroundSelectedAction = {
  type: typeof DiagramActionTypes.DIAGRAM_BACKGROUND_SELECTED;
};

type NavigationChangedAction = {
  type: typeof DiagramActionTypes.NAVIGATION_CHANGED;
  navigation: DiagramNavigation | undefined;
};

export function setDiagramNavigation(
  view: DiagramView | undefined,
  trail: string[] = []
): NavigationChangedAction {
  return {
    type: DiagramActionTypes.NAVIGATION_CHANGED,
    navigation: view ? { view, trail } : undefined,
  };
}

export type DiagramActions =
  | NavigationChangedAction
  | OpenDiagramAction
  | RenameDiagramAction
  | DeleteDiagramAction
  | ApplyEditAction
  | RevertFailedEditAction
  | UndoEditAction
  | RedoEditAction
  | SaveFinishedAction
  | CollectionSelectedAction
  | RelationSelectedAction
  | FieldSelectedAction
  | DiagramBackgroundSelectedAction;

// The id of the open diagram when its last save failed
export const failedSaveReducer: Reducer<string | null> = (
  state = null,
  action
) => {
  if (isAction(action, DiagramActionTypes.SAVE_FINISHED))
    return action.saved ? null : action.id;
  if (isAction(action, DiagramActionTypes.OPEN_DIAGRAM)) return null;
  return state;
};

export const selectIsSaveFailed = ({
  diagram,
  failedSave,
}: Pick<DataModelingState, 'diagram' | 'failedSave'>): boolean =>
  !!diagram && failedSave === diagram.id;

const INITIAL_STATE: DiagramState = null;

export const diagramReducer: Reducer<DiagramState> = (
  state = INITIAL_STATE,
  action
) => {
  if (isAction(action, DiagramActionTypes.OPEN_DIAGRAM)) {
    const current = action.diagram.edits;
    const prev = current.map((_item, index, arr) => arr.slice(0, index));
    prev.shift(); // Remove the first item, which is initial SetModel and there's no previous edit for it.
    return {
      ...action.diagram,
      edits: {
        prev,
        current,
        next: [],
      },
      selectedItems: null,
    };
  }

  if (isAction(action, AnalysisProcessActionTypes.ANALYSIS_FINISHED)) {
    return {
      id: new UUID().toString(),
      name: action.name,
      connectionId: action.connectionId,
      database: action.database,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      edits: {
        prev: [],
        current: [
          {
            type: 'SetModel',
            id: new UUID().toString(),
            timestamp: new Date().toISOString(),
            model: {
              collections: action.collections.map((collection) => ({
                ns: collection.ns,
                fieldData: collection.schema,
                displayPosition: [
                  collection.position.x,
                  collection.position.y,
                ] as const,
                indexes: [],
                shardKey: undefined,
              })),
              relationships: action.relations,
            },
          },
        ],
        next: [],
      },
      selectedItems: null,
    };
  }

  // All actions below are only applicable when diagram is open
  if (!state) {
    return state;
  }

  if (isAction(action, DiagramActionTypes.NAVIGATION_CHANGED)) {
    const { navigation } = action;
    return {
      ...state,
      navigation,
      selectedItems:
        !navigation || navigation.view === 'Full map'
          ? null
          : selectionForNavigation(state.selectedItems, navigation),
    };
  }

  if (
    isAction(action, DiagramActionTypes.RENAME_DIAGRAM) &&
    state.id === action.id
  ) {
    return {
      ...state,
      name: action.name,
      updatedAt: new Date().toISOString(),
    };
  }

  if (
    isAction(action, DiagramActionTypes.APPLY_EDIT) &&
    state.draftCollection &&
    action.edit.type === 'RenameCollection' &&
    state.draftCollection === action.edit.fromNS
  ) {
    return {
      ...state,
      edits: getEditsAfterDraftCollectionNamed(
        state.edits,
        state.draftCollection,
        action.edit.toNS
      ),
      updatedAt: new Date().toISOString(),
      selectedItems: {
        type: 'collection',
        id: action.edit.toNS,
      },
      draftCollection: undefined,
      ...navigationAfterEdit(state, action.edit),
    };
  }
  if (isAction(action, DiagramActionTypes.APPLY_EDIT)) {
    return {
      ...state,
      edits: {
        prev: [...state.edits.prev, state.edits.current],
        current: [...state.edits.current, action.edit] as [Edit, ...Edit[]],
        next: [],
      },
      updatedAt: new Date().toISOString(),
      selectedItems: updateSelectedItemsFromAppliedEdit(
        state.selectedItems,
        action.edit
      ),
      draftCollection:
        action.edit.type === 'AddCollection' ? action.edit.ns : undefined,
      ...navigationAfterEdit(state, action.edit),
    };
  }
  if (
    isAction(action, DiagramActionTypes.UNDO_EDIT) ||
    isAction(action, DiagramActionTypes.REVERT_FAILED_EDIT)
  ) {
    const newCurrent = state.edits.prev.pop() || [];
    if (!isNonEmptyArray(newCurrent)) {
      return state;
    }
    const next = isAction(action, DiagramActionTypes.REVERT_FAILED_EDIT)
      ? state.edits.next
      : [...state.edits.next, state.edits.current];
    return {
      ...state,
      edits: {
        prev: [...state.edits.prev],
        current: newCurrent,
        next,
      },
      updatedAt: new Date().toISOString(),
      draftCollection: undefined,
      ...navigationAfterEdit(state, state.edits.current.at(-1), newCurrent),
    };
  }
  if (isAction(action, DiagramActionTypes.REDO_EDIT)) {
    const newCurrent = state.edits.next.pop() || [];
    if (!isNonEmptyArray(newCurrent)) {
      return state;
    }
    return {
      ...state,
      edits: {
        prev: [...state.edits.prev, state.edits.current],
        current: newCurrent,
        next: [...state.edits.next],
      },
      updatedAt: new Date().toISOString(),
      ...navigationAfterEdit(state, newCurrent.at(-1)),
    };
  }
  if (isAction(action, DiagramActionTypes.COLLECTION_SELECTED)) {
    return {
      ...state,
      selectedItems: { type: 'collection', id: action.namespace },
    };
  }
  if (isAction(action, DiagramActionTypes.RELATIONSHIP_SELECTED)) {
    return {
      ...state,
      selectedItems: {
        type: 'relationship',
        id: action.relationshipId,
      },
    };
  }
  if (isAction(action, DiagramActionTypes.FIELD_SELECTED)) {
    return {
      ...state,
      selectedItems: {
        type: 'field',
        namespace: action.namespace,
        fieldPath: action.fieldPath,
      },
    };
  }
  if (isAction(action, DiagramActionTypes.DIAGRAM_BACKGROUND_SELECTED)) {
    return {
      ...state,
      selectedItems: null,
    };
  }
  return state;
};

function navigationAfterEdit(
  state: NonNullable<DiagramState>,
  edit?: Edit,
  undoTo?: NonNullable<DiagramState>['edits']['current']
): Partial<Pick<NonNullable<DiagramState>, 'navigation' | 'selectedItems'>> {
  const navigation = state.navigation;
  if (!navigation) {
    if (
      !undoTo &&
      edit?.type === 'AddCollection' &&
      selectCurrentModel(state.edits.current).collections.length >=
        LARGE_DIAGRAM_LIMIT
    ) {
      return {
        navigation: { view: 'Follow links', trail: [edit.ns] },
        selectedItems: { type: 'collection', id: edit.ns },
      };
    }
    return {};
  }

  let { trail } = navigation;
  let { selectedItems } = state;
  switch (edit?.type) {
    case 'RenameCollection': {
      const [from, to] = undoTo
        ? [edit.toNS, edit.fromNS]
        : [edit.fromNS, edit.toNS];
      trail = trail.map((ns) => (ns === from ? to : ns));
      if (selectedItems?.type === 'collection' && selectedItems.id === from) {
        selectedItems = { type: 'collection', id: to };
      }
      break;
    }
    case 'AddCollection':
      if (
        undoTo &&
        selectCurrentModel(undoTo).collections.length <= LARGE_DIAGRAM_LIMIT
      ) {
        return { navigation: undefined, selectedItems: null };
      }
      trail = undoTo
        ? trail.filter((ns) => ns !== edit.ns)
        : followCollection(trail, edit.ns);
      break;
    case 'RemoveCollection':
      if (!undoTo) {
        const model = selectCurrentModel(state.edits.current);
        if (
          model.collections.length === LARGE_DIAGRAM_LIMIT + 1 &&
          model.collections.some(({ ns }) => ns === edit.ns)
        ) {
          return { navigation: undefined, selectedItems: null };
        }
        trail = trail.filter((ns) => ns !== edit.ns);
      }
      break;
    case 'SetModel': {
      const model = undoTo ? selectCurrentModel(undoTo) : edit.model;
      if (model.collections.length <= LARGE_DIAGRAM_LIMIT) {
        return { navigation: undefined, selectedItems: null };
      }
      trail = reconcileTrail(
        trail,
        new Set(model.collections.map(({ ns }) => ns))
      );
      break;
    }
    default:
      return {};
  }
  const next = { ...navigation, trail };
  selectedItems = selectionForNavigation(selectedItems, next);
  return {
    navigation: next,
    ...((next.view === 'Follow links' ||
      selectedItems !== state.selectedItems) && { selectedItems }),
  };
}

function selectionForNavigation(
  selection: SelectedItems | null,
  navigation: DiagramNavigation
): SelectedItems | null {
  if (navigation.view !== 'Follow links') return selection;
  const current = navigation.trail.at(-1);
  if (!current) return null;
  if (
    (selection?.type === 'collection' && selection.id === current) ||
    (selection?.type === 'field' && selection.namespace === current)
  )
    return selection;
  return { type: 'collection', id: current };
}

/**
 * When the collection is created, it gets a draft name
 * If the user renames it, we update the addCollection edit
 * instead of appending a renameCollection edit, for cleaner history.
 * @param edits
 * @param draftNamespace
 * @param newNamespace
 * @returns
 */
const getEditsAfterDraftCollectionNamed = (
  edits: NonNullable<DiagramState>['edits'],
  draftNamespace: string,
  newNamespace: string
) => {
  if (draftNamespace === newNamespace) {
    return edits;
  }

  const { current } = edits;
  const originalEditIndex = current.findLastIndex(
    (edit) => edit.type === 'AddCollection' && edit.ns === draftNamespace
  );
  const original = current[originalEditIndex];
  if (original?.type !== 'AddCollection') return edits;
  const updated: [Edit, ...Edit[]] = [...current];
  updated[originalEditIndex] = { ...original, ns: newNamespace };
  return { prev: edits.prev, current: updated, next: [] };
};

/**
 * When an edit impacts the selected item we sometimes need to update
 * the selection to reflect that, for instance when renaming a
 * collection we update the selection `id` to the new name.
 */
const updateSelectedItemsFromAppliedEdit = (
  currentSelection: SelectedItems | null,
  edit: Edit
): SelectedItems | null => {
  switch (edit.type) {
    case 'RenameCollection': {
      if (!currentSelection) {
        return currentSelection;
      }
      if (
        currentSelection?.type === 'collection' &&
        currentSelection.id === edit.fromNS
      ) {
        return {
          type: 'collection',
          id: edit.toNS,
        };
      }
      break;
    }
    case 'AddCollection': {
      return {
        type: 'collection',
        id: edit.ns,
      };
    }
    case 'RenameField': {
      return {
        type: 'field',
        namespace: edit.ns,
        fieldPath: [
          ...edit.field.slice(0, edit.field.length - 1),
          edit.newName,
        ],
      };
    }
    case 'AddField': {
      return {
        type: 'field',
        namespace: edit.ns,
        fieldPath: edit.field,
      };
    }
  }

  return currentSelection;
};

export function selectCollection(namespace: string): CollectionSelectedAction {
  return { type: DiagramActionTypes.COLLECTION_SELECTED, namespace };
}

export function selectRelationship(
  relationshipId: string
): DataModelingThunkAction<void, RelationSelectedAction> {
  return (dispatch, getState, { track }) => {
    dispatch({
      type: DiagramActionTypes.RELATIONSHIP_SELECTED,
      relationshipId,
    });
    track('Data Modeling Relationship Form Opened', {});
  };
}

export function selectField(
  namespace: string,
  fieldPath: FieldPath
): FieldSelectedAction {
  return {
    type: DiagramActionTypes.FIELD_SELECTED,
    namespace,
    fieldPath,
  };
}

export function selectBackground(): DiagramBackgroundSelectedAction {
  return {
    type: DiagramActionTypes.DIAGRAM_BACKGROUND_SELECTED,
  };
}

export function toggleCollectionExpanded(namespace: string, expanded: boolean) {
  return applyEdit({ type: 'ToggleExpandCollection', ns: namespace, expanded });
}

export function toggleFieldExpanded(namespace: string, fieldPath: FieldPath) {
  return applyEdit({
    type: 'ToggleExpandField',
    ns: namespace,
    field: fieldPath,
  });
}

export function createNewRelationship({
  localNamespace,
  foreignNamespace = null,
  localFields = null,
  foreignFields = null,
}: {
  localNamespace: string;
  foreignNamespace?: string | null;
  localFields?: FieldPath | null;
  foreignFields?: FieldPath | null;
}): DataModelingThunkAction<void, RelationSelectedAction> {
  return (dispatch, getState, { track }) => {
    const relationshipId = new UUID().toString();
    const currentNumberOfRelationships =
      getCurrentNumberOfRelationships(getState());
    dispatch(
      applyEdit({
        type: 'AddRelationship',
        relationship: {
          id: relationshipId,
          relationship: [
            { ns: localNamespace, cardinality: 1, fields: localFields },
            { ns: foreignNamespace, cardinality: 1, fields: foreignFields },
          ],
          isInferred: false,
        },
      })
    );
    dispatch({
      type: DiagramActionTypes.RELATIONSHIP_SELECTED,
      relationshipId,
    });
    track('Data Modeling Relationship Added', {
      num_relationships: currentNumberOfRelationships + 1,
    });
  };
}

export function undoEdit(): DataModelingThunkAction<void, UndoEditAction> {
  return (dispatch) => {
    dispatch({ type: DiagramActionTypes.UNDO_EDIT });
    void dispatch(saveOpenDiagram());
  };
}

export function redoEdit(): DataModelingThunkAction<void, RedoEditAction> {
  return (dispatch) => {
    dispatch({ type: DiagramActionTypes.REDO_EDIT });
    void dispatch(saveOpenDiagram());
  };
}

export function onAddNestedField(
  ns: string,
  parentFieldPath: string[],
  source: 'side_panel' | 'diagram'
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    const modelState = selectCurrentModelFromState(getState());

    const collection = modelState.collections.find((c) => c.ns === ns);
    if (!collection) {
      throw new Error('Collection to add field to not found');
    }

    const edit: Omit<
      Extract<Edit, { type: 'AddField' }>,
      'id' | 'timestamp'
    > = {
      type: 'AddField',
      ns,
      // Use the first unique field name we can use.
      field: [
        ...parentFieldPath,
        getNewUnusedFieldName(collection.fieldData, parentFieldPath),
      ],
      jsonSchema: {
        bsonType: 'string',
      },
    };

    track('Data Modeling Field Added', {
      source,
    });

    return dispatch(applyEdit(edit));
  };
}

export function addNewFieldToCollection(
  ns: string,
  source: 'side_panel' | 'diagram'
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    const modelState = selectCurrentModelFromState(getState());

    const collection = modelState.collections.find((c) => c.ns === ns);
    if (!collection) {
      throw new Error('Collection to add field to not found');
    }

    const edit: Omit<
      Extract<Edit, { type: 'AddField' }>,
      'id' | 'timestamp'
    > = {
      type: 'AddField',
      ns,
      // Use the first unique field name we can use.
      field: [getNewUnusedFieldName(collection.fieldData)],
      jsonSchema: {
        bsonType: 'string',
      },
    };

    track('Data Modeling Field Added', {
      source,
    });

    return dispatch(applyEdit(edit));
  };
}

export function moveCollection(
  ns: string,
  newPosition: [number, number]
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  const edit: Omit<
    Extract<Edit, { type: 'MoveCollection' }>,
    'id' | 'timestamp'
  > = {
    type: 'MoveCollection',
    ns,
    newPosition,
  };
  return applyEdit(edit);
}

export function moveMultipleCollections(
  newPositions: Record<string, [number, number]>
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  const edit: Omit<
    Extract<Edit, { type: 'MoveMultipleCollections' }>,
    'id' | 'timestamp'
  > = {
    type: 'MoveMultipleCollections',
    newPositions,
  };
  return applyEdit(edit);
}

export function renameCollection(
  fromNS: string,
  toNS: string
): DataModelingThunkAction<
  void,
  ApplyEditAction | RevertFailedEditAction | CollectionSelectedAction
> {
  const edit: Omit<
    Extract<Edit, { type: 'RenameCollection' }>,
    'id' | 'timestamp'
  > = {
    type: 'RenameCollection',
    fromNS,
    toNS,
  };

  return applyEdit(edit);
}

function handleError(
  openToast: typeof _openToast,
  title: string,
  messages: string[]
) {
  openToast('data-modeling-error', {
    variant: 'warning',
    title,
    description: messages.join(' '),
  });
}

const pendingWrites = new Map<string, Promise<boolean>>();
const deletedDiagrams = new Set<string>();

function queueDiagramWrite(
  id: string,
  write: () => Promise<boolean>
): Promise<boolean> {
  const previous = pendingWrites.get(id);
  const pending = previous ? previous.then(write, write) : write();
  pendingWrites.set(id, pending);
  const cleanup = () => {
    if (pendingWrites.get(id) === pending) pendingWrites.delete(id);
  };
  void pending.then(cleanup, cleanup);
  return pending;
}

export function saveDiagram(
  storage: DataModelStorageService,
  diagram: MongoDBDataModelDescription,
  canWrite: () => boolean = () => true
): Promise<boolean> {
  if (deletedDiagrams.has(diagram.id)) return Promise.resolve(false);
  return queueDiagramWrite(diagram.id, () =>
    canWrite() ? storage.save(diagram) : Promise.resolve(false)
  );
}

/**
 * The only way the open diagram is saved, so that "Save failed" always follows
 * the newest result
 */
export function saveOpenDiagram(
  canWrite?: () => boolean
): DataModelingThunkAction<Promise<boolean>, SaveFinishedAction> {
  return async (dispatch, getState, { dataModelStorage }) => {
    const diagram = getCurrentDiagramFromState(getState());
    let saved = false;
    try {
      saved = await saveDiagram(dataModelStorage, diagram, canWrite);
    } catch {
      // The storage logs the reason
    }
    if (getState().diagram?.id === diagram.id) {
      dispatch({
        type: DiagramActionTypes.SAVE_FINISHED,
        id: diagram.id,
        saved,
        time: Date.now(),
      });
    }
    return saved;
  };
}

export async function deleteSavedDiagram(
  storage: DataModelStorageService,
  id: string
) {
  if (deletedDiagrams.has(id)) return false;
  deletedDiagrams.add(id);
  let deleted = false;
  try {
    deleted = await queueDiagramWrite(id, () => storage.delete(id));
    return deleted;
  } finally {
    if (!deleted) deletedDiagrams.delete(id);
  }
}

export function renameSavedDiagram(
  storage: DataModelStorageService,
  id: string,
  name: string
) {
  if (deletedDiagrams.has(id)) return Promise.resolve(false);
  return queueDiagramWrite(id, async () => {
    const diagram = await storage.load(id);
    return diagram
      ? await storage.save({
          ...diagram,
          name,
          updatedAt: new Date().toISOString(),
        })
      : false;
  });
}

/**
 * Not intended to be called directly, only exported for testing.
 */
export function applyEdit(
  rawEdit: EditAction,
  save = true
): DataModelingThunkAction<boolean, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { openToast }) => {
    const edit = {
      ...rawEdit,
      id: new UUID().toString(),
      timestamp: new Date().toISOString(),
    };
    const { result, errors } = validateEdit(edit);
    let isValid = result;
    if (!result) {
      if (save) handleError(openToast, 'Could not apply changes', errors);
      return isValid;
    }
    dispatch({
      type: DiagramActionTypes.APPLY_EDIT,
      edit,
    });

    // try to build the model with the latest edit
    try {
      selectCurrentModelFromState(getState());
    } catch (e) {
      if (save) {
        handleError(openToast, 'Could not apply changes', [
          'Something went wrong when applying the changes.',
          (e as Error).message,
        ]);
      }
      dispatch({ type: DiagramActionTypes.REVERT_FAILED_EDIT });
      isValid = false;
    }

    if (save) void dispatch(saveOpenDiagram());
    return isValid;
  };
}

export function openDiagram(
  diagram: MongoDBDataModelDescription
): OpenDiagramAction {
  return { type: DiagramActionTypes.OPEN_DIAGRAM, diagram };
}

export function deleteDiagram(
  id: string
): DataModelingThunkAction<Promise<void>, DeleteDiagramAction> {
  return async (dispatch, getState, { dataModelStorage }) => {
    const confirmed = await showConfirmation({
      title: 'Are you sure you want to delete this diagram?',
      description: 'This action can not be undone.',
      variant: 'danger',
    });
    if (!confirmed) {
      return;
    }
    await deleteSavedDiagram(dataModelStorage, id);
    dispatch({ type: DiagramActionTypes.DELETE_DIAGRAM, id });
  };
}

export function renameDiagram(
  id: string,
  newName: string
): RenameDiagramAction {
  return { type: DiagramActionTypes.RENAME_DIAGRAM, id, name: newName };
}

export function showDiagramRenameModal(
  id: string // TODO maybe pass the whole thing here, we always have it when calling this, then we don't need to re-load storage
): DataModelingThunkAction<Promise<void>, RenameDiagramAction> {
  return async (dispatch, getState, { dataModelStorage }) => {
    try {
      const diagram = await dataModelStorage.load(id);
      if (!diagram) {
        return;
      }
      const newName = await showPrompt({
        title: 'Rename diagram',
        label: 'Name',
        defaultValue: diagram.name,
      });
      if (!newName) {
        return;
      }
      dispatch({ type: DiagramActionTypes.RENAME_DIAGRAM, id, name: newName });
      await renameSavedDiagram(dataModelStorage, id, newName);
    } catch {
      // TODO log
    }
  };
}

export function openDiagramFromFile(
  file: File
): DataModelingThunkAction<Promise<void>, OpenDiagramAction> {
  return async (dispatch, getState, { dataModelStorage, track, openToast }) => {
    try {
      const { name, edits, database } = await getDiagramContentsFromFile(file);

      const existingDiagramNames = (await dataModelStorage.loadAll()).map(
        (diagram) => diagram.name
      );

      const diagram: MongoDBDataModelDescription = {
        id: new UUID().toString(),
        name: getDiagramName(existingDiagramNames, name),
        connectionId: null,
        database,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        edits,
      };
      dispatch(openDiagram(diagram));
      track('Data Modeling Diagram Imported', {});
      void dispatch(saveOpenDiagram());
    } catch (error) {
      handleError(openToast, 'Error opening diagram', [
        (error as Error).message,
      ]);
    }
  };
}

export function updateRelationship(
  relationship: Relationship
): DataModelingThunkAction<boolean, ApplyEditAction | RevertFailedEditAction> {
  return applyEdit({
    type: 'UpdateRelationship',
    relationship,
  });
}

export function deleteRelationship(
  relationshipId: string
): DataModelingThunkAction<void, RelationSelectedAction> {
  return (dispatch, getState, { track }) => {
    const currentNumberOfRelationships =
      getCurrentNumberOfRelationships(getState());
    dispatch(
      applyEdit({
        type: 'RemoveRelationship',
        relationshipId,
      })
    );
    track('Data Modeling Relationship Deleted', {
      num_relationships: currentNumberOfRelationships - 1,
    });
  };
}

export function deleteCollection(
  ns: string
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    track('Data Modeling Collection Removed', {
      source: 'side_panel',
    });

    dispatch(applyEdit({ type: 'RemoveCollection', ns }));
  };
}

export function updateCollectionNote(
  ns: string,
  note: string
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return applyEdit({ type: 'UpdateCollectionNote', ns, note });
}

export function removeField(
  ns: string,
  field: FieldPath
): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    track('Data Modeling Field Removed', {
      source: 'side_panel',
    });

    dispatch(applyEdit({ type: 'RemoveField', ns, field }));
  };
}

export function renameField({
  ns,
  field,
  newName,
  source,
}: {
  ns: string;
  field: FieldPath;
  newName: string;
  source: 'side_panel' | 'diagram';
}): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    track('Data Modeling Field Renamed', {
      source,
    });

    dispatch(applyEdit({ type: 'RenameField', ns, field, newName }));
  };
}

/**
 * @internal Exported for testing purposes only.
 * If the field had a single type, we return that, otherwise 'mixed'.
 */
export function getTypeNameForTelemetry(
  bsonType: string | string[] | undefined
): string | undefined {
  if (!bsonType) {
    return;
  }
  if (Array.isArray(bsonType)) {
    if (bsonType.length === 0) {
      return undefined;
    }
    if (bsonType.length === 1) {
      return bsonType[0];
    }
    return 'mixed';
  }
  return bsonType;
}

export function changeFieldType({
  ns,
  fieldPath,
  newTypes,
  source,
}: {
  ns: string;
  fieldPath: FieldPath;
  newTypes: string[];
  source: 'side_panel' | 'diagram';
}): DataModelingThunkAction<void, ApplyEditAction | RevertFailedEditAction> {
  return (dispatch, getState, { track }) => {
    const fieldData = selectCurrentModelFromState(getState()).collections.find(
      (collection) => collection.ns === ns
    )?.fieldData;
    if (!fieldData) throw new Error('Collection not found in model');
    const field = getFieldFromSchema({
      jsonSchema: fieldData,
      fieldPath: fieldPath,
    });
    if (!field) throw new Error('Field not found in schema');
    const oldTypes = field.fieldTypes;
    const to = getSchemaWithNewTypes(field.jsonSchema, newTypes);

    track('Data Modeling Field Type Changed', {
      source,
      from: getTypeNameForTelemetry(oldTypes),
      to: getTypeNameForTelemetry(newTypes),
    });

    dispatch(
      applyEdit({
        type: 'ChangeFieldType',
        ns,
        field: fieldPath,
        from: field.jsonSchema,
        to,
      })
    );
  };
}

function getPositionForNewCollection(
  existingCollections: DataModelCollection[],
  newCollection: Omit<DataModelCollection, 'displayPosition'>
): [number, number] {
  const existingNodes = existingCollections.map((collection) =>
    collectionToBaseNodeForLayout(collection)
  );
  const newNode = collectionToBaseNodeForLayout({
    ns: newCollection.ns,
    fieldData: newCollection.fieldData,
    displayPosition: [0, 0],
  });
  const xyposition = getCoordinatesForNewNode(existingNodes, newNode);
  return [xyposition.x, xyposition.y];
}

function getNameForNewCollection(
  database: string,
  existingCollections: DataModelCollection[]
): string {
  const baseName = `${database}.new-collection`;
  let counter = 1;
  let newName = baseName;

  while (existingCollections.some((collection) => collection.ns === newName)) {
    newName = `${baseName}-${counter}`;
    counter++;
  }

  return newName;
}

export function addCollection(
  ns?: string,
  position?: [number, number]
): DataModelingThunkAction<
  void,
  ApplyEditAction | RevertFailedEditAction | CollectionSelectedAction
> {
  return (dispatch, getState, { track }) => {
    const state = getState();
    const database = getCurrentDiagramFromState(state).database;
    const existingCollections = selectCurrentModelFromState(state).collections;
    if (!ns) ns = getNameForNewCollection(database, existingCollections);
    if (!position) {
      position = getPositionForNewCollection(existingCollections, {
        ns,
        fieldData: {},
        indexes: [],
      });
    }

    track('Data Modeling Collection Added', {
      source: 'toolbar',
    });

    const edit: Omit<
      Extract<Edit, { type: 'AddCollection' }>,
      'id' | 'timestamp'
    > = {
      type: 'AddCollection',
      ns,
      initialSchema: {
        bsonType: 'object',
        properties: {
          _id: {
            bsonType: 'objectId',
          },
        },
        required: ['_id'],
      },
      position,
    };
    dispatch(applyEdit(edit));
  };
}

export function applySetModelEdit(
  model: Extract<Edit, { type: 'SetModel' }>['model']
): DataModelingThunkAction<boolean, ApplyEditAction | RevertFailedEditAction> {
  const edit: Omit<Extract<Edit, { type: 'SetModel' }>, 'id' | 'timestamp'> = {
    type: 'SetModel',
    model,
  };

  return applyEdit(edit, false);
}

/**
 * @internal Exported for testing purposes only, use `selectCurrentModel` or
 * `selectCurrentModelFromState` instead
 */
export function getCurrentModel(
  edits: MongoDBDataModelDescription['edits']
): StaticModel {
  // Get the last 'SetModel' edit.
  const reversedSetModelEditIndex = edits
    .slice()
    .reverse()
    .findIndex((edit) => edit.type === 'SetModel');
  if (reversedSetModelEditIndex === -1) {
    throw new Error('No diagram model found.');
  }

  // Calculate the actual index in the original array.
  const lastSetModelEditIndex = edits.length - 1 - reversedSetModelEditIndex;

  // Start with the StaticModel from the last `SetModel` edit.
  const lastSetModelEdit = edits[lastSetModelEditIndex];
  if (lastSetModelEdit.type !== 'SetModel') {
    throw new Error('Something went wrong, last edit is not a SetModel');
  }
  let currentModel = lastSetModelEdit.model;

  // Apply all subsequent edits after the last `SetModel` edit.
  for (let i = lastSetModelEditIndex + 1; i < edits.length; i++) {
    const edit = edits[i];
    currentModel = _applyEdit(edit, currentModel);
  }

  return currentModel;
}

export function getCurrentDiagramFromState(
  state: DataModelingState
): MongoDBDataModelDescription {
  if (!state.diagram) {
    throw new Error('No current diagram in state');
  }
  const {
    id,
    connectionId,
    database,
    name,
    createdAt,
    updatedAt,
    edits: { current: edits },
  } = state.diagram;

  return { id, connectionId, name, database, edits, createdAt, updatedAt };
}

// The result goes away together with the state or the edits it was made from
function memoizeByObject<K extends object, V>(compute: (key: K) => V) {
  const results = new WeakMap<K, { value: V }>();
  return (key: K): V => {
    let result = results.get(key);
    if (!result) {
      result = { value: compute(key) };
      results.set(key, result);
    }
    return result.value;
  };
}

const selectCurrentDiagramFromState = memoizeByObject(
  getCurrentDiagramFromState
);

/**
 * Memoised method to return computed model
 */
export const selectCurrentModel = memoizeByObject(getCurrentModel);

export const selectCurrentModelFromState = (state: DataModelingState) => {
  return selectCurrentModel(selectCurrentDiagramFromState(state).edits);
};

function getFieldsForCurrentModel(
  edits: MongoDBDataModelDescription['edits']
): Record<string, string[][]> {
  const model = selectCurrentModel(edits);
  const fields = Object.fromEntries(
    model.collections.map((collection) => {
      return [collection.ns, extractFieldsFromFieldData(collection.fieldData)];
    })
  );
  return fields;
}

export const selectFieldsForCurrentModel = memoizeByObject(
  getFieldsForCurrentModel
);

export function getRelationshipForCurrentModel(
  edits: MongoDBDataModelDescription['edits'],
  relationshipId: string
) {
  return selectCurrentModel(edits).relationships.find(
    (r) => r.id === relationshipId
  );
}

function getCurrentNumberOfRelationships(state: DataModelingState): number {
  return selectCurrentModelFromState(state).relationships.length;
}
