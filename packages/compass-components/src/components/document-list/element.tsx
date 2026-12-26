import React, { useCallback, useEffect, useMemo, useState } from 'react';

import type {
  default as HadronDocumentType,
  Element as HadronElementType,
} from '@mongodb-js/hadron-document';
import {
  ElementEvents,
  DEFAULT_VISIBLE_ELEMENTS,
  getEditorByType,
  getDisplayType,
} from '@mongodb-js/hadron-document';
import TypeChecker from '@mongodb-js/hadron-type-checker';
import { spacing } from '@leafygreen-ui/tokens';
import { css, cx } from '@leafygreen-ui/emotion';
import { palette } from '@leafygreen-ui/palette';
import { hasDistinctValue } from '@mongodb-js/mongodb-query-util';
import {
  createContextMenuRef,
  type ContextMenuItemGroup,
  type ContextMenuItem,
} from '@mongodb-js/compass-context-menu';
import {
  collectionLinkValueStyles,
  type CollectionLinkFields,
} from '../../collection-links';
import BSONValue, { renderBSONCellValue } from '../bson-value';
import { Icon } from '../leafygreen';
import { useDarkMode } from '../../hooks/use-theme';
import { useContextMenuGroups } from '../context-menu';
import { useSyncStateOnPropChange } from '../../hooks/use-sync-state-on-prop-change';
import { bsonValueDisplayVar } from './bson-utils';
import { KeyEditor, ValueEditor, TypeEditor } from './element-editors';
import { EditActions, AddFieldActions } from './element-actions';
import { useAutoFocusContext } from './auto-focus-context';
import { useForceUpdate } from './use-force-update';
import VisibleFieldsToggle from './visible-field-toggle';
import type { DocumentFields } from './document-fields-context';
import { useBSONDisplayOptions } from './bson-display-options-context';
import { setDraggedDocumentField } from './field-drag';

function useElementEditor(
  el: HadronElementType,
  displayType: HadronElementType['type']
) {
  return useMemo(() => {
    const Editor = getEditorByType(displayType);
    return new Editor(el, displayType);
  }, [el, displayType]);
}

function useHadronElement(el: HadronElementType, editing: boolean) {
  'use no memo';
  // Element events trigger a render without replacing the model object.
  const forceUpdate = useForceUpdate();
  const { legacyUUIDDisplayEncoding } = useBSONDisplayOptions();
  const displayType = getDisplayType(el, legacyUUIDDisplayEncoding);
  const editor = useElementEditor(el, displayType);
  // NB: Duplicate key state is kept local to the component and not derived on
  // every change so that only the changed key is highlighed as duplicate
  const [isDuplicateKey, setIsDuplicateKey] = useState(() => {
    return editing && el.isDuplicateKey(el.currentKey);
  });
  const onElementChanged = useCallback(
    (changedElement: HadronElementType) => {
      if (el.uuid === changedElement.uuid) {
        forceUpdate();
      }
    },
    [el, forceUpdate]
  );

  const onElementAddedOrRemoved = useCallback(
    (
      child: HadronElementType,
      parentEl: HadronElementType | HadronDocumentType | null
    ) => {
      if (el === (parentEl ?? child.parent)) {
        forceUpdate();
      }
    },
    [el, forceUpdate]
  );

  const onElementReverted = useCallback(
    (changedElement: HadronElementType) => {
      if (el.uuid === changedElement.uuid) {
        // When an element is reverted we check again if the key is a duplicate.
        setIsDuplicateKey(editing && el.isDuplicateKey(el.key));
        forceUpdate();
      }
    },
    [el, editing, forceUpdate]
  );

  useSyncStateOnPropChange(() => {
    setIsDuplicateKey(editing && el.isDuplicateKey(el.currentKey));
    forceUpdate();
  }, [el, editing]);

  useEffect(() => {
    el.on(ElementEvents.Converted, onElementChanged);
    el.on(ElementEvents.Edited, onElementChanged);
    el.on(ElementEvents.Reverted, onElementReverted);
    el.on(ElementEvents.Invalid, onElementChanged);
    el.on(ElementEvents.Valid, onElementChanged);
    el.on(ElementEvents.Added, onElementAddedOrRemoved);
    el.on(ElementEvents.Removed, onElementAddedOrRemoved);
    el.on(ElementEvents.Expanded, onElementChanged);
    el.on(ElementEvents.Collapsed, onElementChanged);
    el.on(ElementEvents.VisibleElementsChanged, onElementChanged);

    return () => {
      el.off(ElementEvents.Converted, onElementChanged);
      el.off(ElementEvents.Edited, onElementChanged);
      el.off(ElementEvents.Reverted, onElementReverted);
      el.off(ElementEvents.Invalid, onElementChanged);
      el.off(ElementEvents.Valid, onElementChanged);
      el.off(ElementEvents.Added, onElementAddedOrRemoved);
      el.off(ElementEvents.Removed, onElementAddedOrRemoved);
      el.off(ElementEvents.Expanded, onElementChanged);
      el.off(ElementEvents.Collapsed, onElementChanged);
      el.off(ElementEvents.VisibleElementsChanged, onElementChanged);
    };
  }, [el, onElementChanged, onElementAddedOrRemoved, onElementReverted]);

  const isValid = el.isCurrentTypeValid();

  return {
    id: el.uuid,
    key: {
      value: String(el.currentKey),
      change(newVal: string) {
        setIsDuplicateKey(el.isDuplicateKey(newVal));
        el.rename(newVal);
      },
      // TODO: isKeyEditable should probably account for Array parents on it's
      // own, but right now `isValueEditable` has a weird dependency on it and
      // so marking aray keys uneditable breaks value editing
      editable: el.isKeyEditable() && el.parent?.currentType !== 'Array',
      valid: !isDuplicateKey,
      validationMessage: isDuplicateKey
        ? `Duplicate key "${el.currentKey}" - this will overwrite previous values`
        : null,
    },
    value: {
      value: editor.value(),
      originalValue: el.currentValue,
      change(newVal: string) {
        editor.edit(newVal);
      },
      editable:
        el.isValueEditable() &&
        el.currentType !== 'Object' &&
        el.currentType !== 'Array',
      decrypted: el.isValueDecrypted(),
      valid: isValid,
      validationMessage: !isValid ? (el.invalidTypeMessage ?? null) : null,
      startEdit: editor.start.bind(editor),
      completeEdit: editor.complete.bind(editor),
    },
    type: {
      value: displayType,
      change(newVal: HadronElementType['type']) {
        el.changeType(newVal);
      },
    },
    revert: el.isRevertable() ? el.revert.bind(el) : null,
    remove: el.isNotActionable() ? null : el.remove.bind(el),
    expandable: Boolean(el.elements),
    // Only counts them, a collapsed field does not have to create its children
    childCount:
      (el.currentType === 'Object'
        ? el.elements?.keyCount
        : el.elements?.size) ?? 0,
    limit: el.maxVisibleElementsCount,
    totalChildren: el.elements?.size ?? 0,
    visibleChildren: el.getVisibleElements(),
    level: el.level,
    parentType: el.parent?.currentType,
    modified: el.isModified(),
    removed: el.isRemoved(),
    internal: el.isInternalField(),
    expanded: el.expanded,
    expand: el.expand.bind(el),
    collapse: el.collapse.bind(el),
  };
}
const expandButton = css({
  margin: 0,
  padding: 0,
  border: 'none',
  background: 'none',
  '&:hover': {
    cursor: 'pointer',
  },
  display: 'flex',
});

const hadronElement = css({
  display: 'flex',
  paddingLeft: spacing[50],
  paddingRight: spacing[50],
  marginTop: 1,
});

const hadronElementLightMode = css({
  '&:hover': {
    backgroundColor: palette.gray.light2,
  },
});

const hadronElementDarkMode = css({
  '&:hover': {
    backgroundColor: palette.gray.dark4,
  },
});

const elementInvalidLightMode = css({
  backgroundColor: palette.yellow.light3,
  '&:hover': {
    backgroundColor: palette.yellow.light2,
  },
});

const elementRemovedLightMode = css({
  backgroundColor: palette.red.light3,
  '&:hover': {
    backgroundColor: palette.red.light2,
  },
});

const elementModifiedLightMode = elementInvalidLightMode;

const elementInvalidDarkMode = css({
  backgroundColor: palette.yellow.dark3,
  '&:hover': {
    backgroundColor: palette.yellow.dark2,
  },
});

const elementRemovedDarkMode = css({
  backgroundColor: palette.red.dark3,
  '&:hover': {
    backgroundColor: palette.red.dark2,
  },
});

const elementModifiedDarkMode = elementInvalidDarkMode;

const elementActions = css({
  display: 'block',
  flex: 'none',
  width: spacing[300],
  position: 'relative',
  userSelect: 'none',
});

const elementLineNumber = css({
  flex: 'none',
  position: 'relative',
  marginLeft: spacing[100],
  boxSizing: 'content-box',
  userSelect: 'none',
});

const addFieldActionsContainer = css({
  position: 'absolute',
  top: 0,
  right: 0,
});

const lineNumberCount = css({
  '&::before': {
    display: 'block',
    width: '100%',
    counterIncrement: 'line-number',
    content: 'counter(line-number)',
    textAlign: 'end',
    color: palette.gray.base,
  },
});

const lineNumberInvalidLightMode = css({
  backgroundColor: palette.yellow.base,
  '&::before': {
    color: palette.yellow.dark2,
  },
});

const lineNumberRemovedLightMode = css({
  backgroundColor: palette.red.base,
  color: palette.red.light3,
  '&::before': {
    color: palette.red.light3,
  },
});

const lineNumberInvalidDarkMode = css({
  backgroundColor: palette.yellow.dark2,
  '&::before': {
    color: palette.yellow.base,
  },
});

const lineNumberRemovedDarkMode = css({
  backgroundColor: palette.red.light3,
  color: palette.red.base,
  '&::before': {
    color: palette.red.base,
  },
});

const elementSpacer = css({
  flex: 'none',
  userSelect: 'none',
});

const elementExpand = css({
  width: spacing[400],
  flex: 'none',
  display: 'flex',
  alignItems: 'center',
  userSelect: 'none',
});

// Keeps bidi control characters in a key from reordering the text around it.
const bidiIsolate = css({
  unicodeBidi: 'isolate',
});

const elementKey = css({
  flex: 'none',
  fontWeight: 'bold',
  minWidth: '1em',
  maxWidth: '60%',
});

const elementKeyInline = css({
  // Inline-block to keep the key's own max width and ellipsis, aligned to the
  // bottom for the box's baseline.
  display: 'inline-block',
  verticalAlign: 'bottom',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

const elementKeyDraggable = css({
  cursor: 'grab',
  '&:active': {
    cursor: 'grabbing',
  },
});

const elementKeyInternal = css({
  color: palette.gray.base,
});

const elementDivider = css({
  flex: 'none',
  display: 'inline',
});

const elementDecryptedIcon = css({
  flex: 'none',
  userSelect: 'none',
});

const elementValue = css({
  flex: 1,
  minWidth: 0,
  maxWidth: '100%',
  display: 'inline',
});

const elementContent = css({
  display: 'flex',
  flex: 1,
  minWidth: 0,
});

// When not editing we want the key and value inline for copy-ability.
const elementContentInline = css({
  display: 'block',
  flex: 1,
  minWidth: 0,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  [bsonValueDisplayVar]: 'inline',
});

const elementContentBeforeType = css({
  marginRight: spacing[100],
});

const elementType = css({
  flex: 'none',
  marginLeft: spacing[100],
  userSelect: 'none',
});

const actions = css({
  display: 'none',
});

const actionsVisible = css({
  // We are deliberately not using useFocus and useHover hooks in the component
  // as these listeners are expensive and so with the amount of code and DOM on
  // the screen causes noticeable frame skips in the browser. This code is a bit
  // brittle as we can't really reference the exact className of an emotion
  // style so we have to rely on data attributes, but the chances that this
  // should ever be an issue are pretty slim
  '[data-document-element="true"]:hover &, [data-document-element="true"]:focus-within &':
    {
      display: 'block',
    },
  // Keep the actions visible while a menu opened from them is expanded. The
  // add-field menu's trigger sets `aria-expanded="true"` while open; otherwise
  // the gutter is hidden as soon as the row loses `:hover` (and the menu's focus
  // is not `:focus-within` the row), which collapses the trigger to 0x0 and
  // makes leafygreen's popover positioning lose its reference — throwing the
  // open menu offscreen so clicks on its items miss.
  '&:has([aria-expanded="true"])': {
    display: 'block',
  },
});

const lineNumberCountHidden = css({
  // See above
  '[data-document-element="true"]:hover &::before, [data-document-element="true"]:focus-within &::before':
    {
      visibility: 'hidden',
    },
});

const elementKeyDarkMode = css({
  color: palette.gray.light2,
});

const calculateElementSpacerWidth = (
  editable: boolean,
  level: number,
  extra: number
) => {
  return (editable ? spacing[100] : 0) + extra + spacing[400] * level;
};

export const calculateShowMoreToggleOffset = ({
  editable,
  level,
  alignWithNestedExpandIcon,
  extraGutterWidth = 0,
}: {
  editable: boolean;
  level: number;
  alignWithNestedExpandIcon: boolean;
  extraGutterWidth: number | undefined;
}) => {
  const spacerWidth = calculateElementSpacerWidth(
    editable,
    level,
    extraGutterWidth
  );
  const editableOffset = editable
    ? // space taken by element actions
      spacing[300] +
      // space and margin taken by line number element
      spacing[400] +
      spacing[100]
    : 0;
  const expandIconSize = alignWithNestedExpandIcon ? spacing[400] : 0;
  return spacerWidth + editableOffset + expandIconSize;
};

// Helper function to check if a string is a URL
const isValidUrl = (str: string): boolean => {
  try {
    const url = new URL(str);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Helper function to get the nested key path of an element, skips array keys
 * Meant for keypaths used in query conditions from a selected element
 */
export const getNestedKeyPathForElement = (
  element: HadronElementType,
  forQuery = false
): string => {
  const keyPath: string[] = [];
  let currentElement: HadronElementType | HadronDocumentType | null = element;
  while (
    currentElement &&
    'parent' in currentElement &&
    currentElement.parent
  ) {
    if (currentElement.parent.currentType !== 'Array') {
      const key = String(currentElement.currentKey);
      if (
        forQuery &&
        (!key || key.includes('.') || key.startsWith('$') || key.includes('\0'))
      )
        return '';
      keyPath.unshift(key);
    }
    currentElement = currentElement.parent;
  }
  return keyPath.join('.');
};

export type FieldQueryOperator = '$ne' | '$gt' | '$lt' | '$exists';

export type UpdateFieldQuery = (
  field: string,
  value: unknown,
  operator?: FieldQueryOperator
) => void;

const rangeTypes = new Set([
  'Int32',
  'Int64',
  'Double',
  'Decimal128',
  'Date',
  'ObjectId',
]);

export function fieldQueryMenuItems(
  element: HadronElementType,
  query: Record<string, unknown> | undefined,
  update: UpdateFieldQuery
): ContextMenuItem[] {
  const field = getNestedKeyPathForElement(element, true);
  if (!field) return [];
  // Materialize nested values only when the query contains this field or the user selects an action.
  const inQuery =
    query?.[field] !== undefined &&
    hasDistinctValue(query[field], element.generateObject());
  const items: ContextMenuItem[] = [
    {
      label: inQuery ? 'Remove from query' : 'Add to query',
      onAction: () => update(field, element.generateObject()),
    },
  ];
  if (
    element.isRemoved() ||
    element.isValueDecrypted() ||
    !element.isCurrentTypeValid()
  ) {
    return items;
  }
  items.push({
    label: 'Exclude this value',
    onAction: () => update(field, element.generateObject(), '$ne'),
  });
  if (rangeTypes.has(element.currentType)) {
    items.push(
      {
        label: 'Greater than',
        onAction: () => update(field, element.generateObject(), '$gt'),
      },
      {
        label: 'Less than',
        onAction: () => update(field, element.generateObject(), '$lt'),
      }
    );
  }
  items.push({
    label: 'Field exists',
    onAction: () => update(field, true, '$exists'),
  });
  return items;
}

type FieldProps = {
  value: HadronElementType;
  editable: boolean;
  editingEnabled: boolean;
  documentFields?: DocumentFields;
  useElementKeys?: boolean;
  linkFields?: CollectionLinkFields;
  onEditStart?: (id: string, field: 'key' | 'value' | 'type') => void;
  lineNumberSize: number;
  onAddElement(el: HadronElementType): void;
  extraGutterWidth?: number;
  onUpdateQuery?: UpdateFieldQuery;
  query?: Record<string, unknown> | (() => Record<string, unknown> | undefined);
};
type FieldOptions = Omit<FieldProps, 'value'>;

export const FieldValueCountContext = React.createContext<
  | ((
      element: HadronElementType,
      anchor?: HTMLElement
    ) => ContextMenuItem | undefined)
  | undefined
>(undefined);

function fieldMenu(
  element: HadronElementType,
  querySource: FieldProps['query'],
  onUpdateQuery: FieldProps['onUpdateQuery'],
  documentFields?: DocumentFields,
  getCountItem?: React.ContextType<typeof FieldValueCountContext>
): ContextMenuItemGroup[] {
  const items: ContextMenuItem[] = [];
  if (documentFields && element.parent?.isRoot()) {
    const field = String(element.currentKey);
    const pinned = documentFields.fields.includes(field);
    if (pinned || documentFields.canPin) {
      items.push({
        label: pinned ? 'Unpin' : 'Pin to top',
        onAction: () => documentFields.toggle(field),
      });
    }
  }
  if (onUpdateQuery) {
    const query =
      typeof querySource === 'function' ? querySource() : querySource;
    items.push(...fieldQueryMenuItems(element, query, onUpdateQuery));
  }
  const countItem = getCountItem?.(element);
  if (countItem) items.push(countItem);
  items.push(
    {
      label: 'Copy value',
      onAction: () => {
        void navigator.clipboard.writeText(element.toShellSyntax());
      },
    },
    {
      label: 'Copy field & value',
      onAction: () => {
        void navigator.clipboard.writeText(fieldText(element));
      },
    }
  );
  const url = element.currentValue;
  if (
    element.currentType === 'String' &&
    typeof url === 'string' &&
    isValidUrl(url)
  ) {
    items.push({
      label: 'Open URL in browser',
      onAction: () => {
        window.open(url, '_blank', 'noopener');
      },
    });
  }
  return [{ telemetryLabel: 'Element Field', items }];
}

function fieldText(element: HadronElementType) {
  return `${element.currentKey}: ${element.toShellSyntax()}`;
}

function dragField(
  element: HadronElementType,
  evt: React.DragEvent<HTMLElement>
) {
  evt.stopPropagation();
  evt.dataTransfer.effectAllowed = 'copy';
  evt.dataTransfer.setData('text/plain', fieldText(element));
  setDraggedDocumentField(evt.dataTransfer, {
    field: getNestedKeyPathForElement(element),
    value: element.generateObject(),
  });
}

const childEvents = [
  ElementEvents.Converted,
  ElementEvents.Edited,
  ElementEvents.Reverted,
  ElementEvents.Invalid,
  ElementEvents.Valid,
];

type FieldOwner = {
  [method in 'on' | 'off']: (
    event: (typeof childEvents)[number],
    listener: (child: HadronElementType) => void
  ) => void;
};

const scalarTypes = new Set<HadronElementType['type']>(
  TypeChecker.castableTypes(true).filter(
    (type) => type !== 'Array' && type !== 'Object'
  )
);

const populateButtonStyles = css({
  position: 'absolute',
  width: spacing[400],
  height: '100%',
  insetBlockStart: 0,
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 3,
  '&:focus-visible': {
    outline: `2px solid ${palette.blue.base}`,
    outlineOffset: -2,
  },
  '[data-link-leaf="true"] &': {
    width: 40,
    justifyContent: 'flex-end',
    insetInlineEnd: 2,
    insetInlineStart: 'auto !important',
    font: 'inherit',
    '& svg': { display: 'none' },
    '&::after': { content: '"Open"' },
  },
});
const populatedRowStyles = css({ position: 'relative' });
const populatedFieldsStyles = css({ minWidth: 0 });

export function useCompactFields(
  parent: FieldOwner | null,
  options: FieldOptions
) {
  'use no memo';
  const getCountItem = React.useContext(FieldValueCountContext);
  const forceUpdate = useForceUpdate();
  const darkMode = useDarkMode();
  const { legacyUUIDDisplayEncoding } = useBSONDisplayOptions();
  const {
    editingEnabled,
    linkFields,
    editable,
    extraGutterWidth,
    onEditStart,
    query,
    onUpdateQuery,
    documentFields,
    useElementKeys,
  } = options;
  useEffect(() => {
    if (!parent || editingEnabled) return;
    function refresh(child: HadronElementType) {
      if (child.parent === parent) forceUpdate();
    }
    for (const event of childEvents) parent.on(event, refresh);
    return () => {
      for (const event of childEvents) parent.off(event, refresh);
    };
  }, [parent, editingEnabled, forceUpdate]);

  return function renderField(element: HadronElementType, index: number) {
    const key = useElementKeys ? element.uuid : index;
    if (
      editingEnabled ||
      element.elements ||
      !scalarTypes.has(element.currentType) ||
      element.isRemoved() ||
      element.isValueDecrypted() ||
      !element.isCurrentTypeValid()
    ) {
      return <HadronElement key={key} value={element} {...options} />;
    }
    const type = getDisplayType(element, legacyUUIDDisplayEncoding);
    return renderFieldRow({
      key,
      element,
      id: element.uuid,
      name: String(element.currentKey),
      keyEditable:
        element.isKeyEditable() && element.parent?.currentType !== 'Array',
      valueEditable: element.isValueEditable(),
      internal: element.isInternalField(),
      modified: element.isModified(),
      darkMode,
      editable,
      onEditStart,
      linkFields,
      valueNode: renderBSONCellValue(type, element.currentValue),
      ref: createContextMenuRef(() =>
        fieldMenu(element, query, onUpdateQuery, documentFields, getCountItem)
      ),
      gutterStyle: {
        marginLeft: calculateShowMoreToggleOffset({
          editable,
          level: element.level,
          alignWithNestedExpandIcon: true,
          extraGutterWidth,
        }),
      },
    });
  };
}

function renderFieldRow({
  key: reactKey,
  element,
  id,
  name,
  keyEditable,
  valueEditable,
  internal,
  modified,
  darkMode,
  editable,
  onEditStart,
  valueNode,
  linkFields,
  ref,
  gutterStyle,
  toggleExpanded,
  editingEnabled = false,
  removed = false,
  invalid = false,
  decrypted = false,
  gutter,
  keyEditor,
  typeEditor,
}: Pick<FieldProps, 'editable' | 'onEditStart'> & {
  key?: React.Key;
  element: HadronElementType;
  id: string;
  name: string;
  keyEditable: boolean;
  valueEditable: boolean;
  internal: boolean;
  modified: boolean;
  darkMode: boolean | undefined;
  valueNode: React.ReactNode;
  linkFields?: CollectionLinkFields;
  ref: React.RefCallback<HTMLElement>;
  gutterStyle?: React.CSSProperties;
  toggleExpanded?: () => void;
  editingEnabled?: boolean;
  removed?: boolean;
  invalid?: boolean;
  decrypted?: boolean;
  gutter?: React.ReactNode;
  keyEditor?: React.ReactNode;
  typeEditor?: React.ReactNode;
}) {
  const clickable = !editingEnabled && (valueEditable || editable);
  const listLink = linkFields?.listValue?.(element);
  const collectionLink = linkFields?.listValue
    ? listLink?.address
    : linkFields?.value(element);
  const population = listLink?.population;
  const fieldStart = population
    ? Number(gutterStyle?.marginLeft ?? 0) + spacing[50]
    : 0;
  const row = (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The expand button is the keyboard control.
    <div
      key={reactKey}
      data-document-element="true"
      data-testid="hadron-document-element"
      data-field={name}
      data-id={id}
      ref={ref}
      className={cx(
        hadronElement,
        population && populatedRowStyles,
        darkMode ? hadronElementDarkMode : hadronElementLightMode,
        modified &&
          (darkMode ? elementModifiedDarkMode : elementModifiedLightMode),
        removed
          ? darkMode
            ? elementRemovedDarkMode
            : elementRemovedLightMode
          : invalid &&
              (darkMode ? elementInvalidDarkMode : elementInvalidLightMode)
      )}
      onClick={toggleExpanded}
    >
      {gutter}
      {population && (
        <button
          type="button"
          className={cx(expandButton, populateButtonStyles)}
          style={{ insetInlineStart: fieldStart - spacing[400] }}
          data-populate-link={collectionLink}
          aria-label={population.label}
          aria-expanded={population.expanded}
        >
          <Icon
            size="xsmall"
            glyph={population.expanded ? 'CaretDown' : 'CaretRight'}
          />
        </button>
      )}
      <span
        className={cx(
          editingEnabled ? elementContent : elementContentInline,
          !editingEnabled && !removed && editable && elementContentBeforeType
        )}
        style={gutterStyle}
      >
        <span
          className={cx(
            elementKey,
            !editingEnabled && elementKeyInline,
            internal && elementKeyInternal,
            darkMode && elementKeyDarkMode,
            !editingEnabled && elementKeyDraggable
          )}
          data-testid="hadron-document-element-key"
          draggable={!editingEnabled}
          onDragStart={
            editingEnabled ? undefined : (event) => dragField(element, event)
          }
        >
          {keyEditor ??
            (keyEditable && !editingEnabled ? (
              <span
                data-testid="hadron-document-clickable-key"
                className={bidiIsolate}
                onDoubleClick={() => onEditStart?.(id, 'key')}
              >
                {name}
              </span>
            ) : (
              <span className={bidiIsolate}>{name}</span>
            ))}
        </span>
        <span className={elementDivider} role="presentation">
          :&nbsp;
        </span>
        {decrypted && (
          <span
            className={elementDecryptedIcon}
            data-testid="hadron-document-element-decrypted-icon"
            title="Encrypted Field"
          >
            <Icon glyph="Key" size="small" />
          </span>
        )}
        <span
          className={
            collectionLink
              ? cx(elementValue, collectionLinkValueStyles)
              : elementValue
          }
          data-testid="hadron-document-element-value"
          data-collection-link={collectionLink}
        >
          {editingEnabled && valueEditable ? (
            valueNode
          ) : (
            <span
              data-testid={
                clickable ? 'hadron-document-clickable-value' : undefined
              }
              onDoubleClick={
                clickable
                  ? () => onEditStart?.(id, valueEditable ? 'value' : 'type')
                  : undefined
              }
            >
              {valueNode}
            </span>
          )}
        </span>
      </span>
      {typeEditor}
    </div>
  );
  return population ? (
    <React.Fragment key={reactKey}>
      {row}
      {population.content && (
        <div
          className={populatedFieldsStyles}
          data-population-content
          style={{ marginInlineStart: fieldStart }}
        >
          {population.content}
        </div>
      )}
    </React.Fragment>
  ) : (
    row
  );
}

export const HadronElement: React.FunctionComponent<FieldProps> = ({
  value: element,
  editable,
  editingEnabled,
  linkFields,
  onEditStart,
  lineNumberSize,
  onAddElement,
  extraGutterWidth = 0,
  onUpdateQuery,
  documentFields,
  query: querySource,
}) => {
  const darkMode = useDarkMode();
  const autoFocus = useAutoFocusContext();

  const {
    id,
    key,
    value,
    type,
    revert,
    remove,
    expandable,
    childCount,
    limit,
    totalChildren,
    visibleChildren,
    level,
    parentType,
    modified,
    removed,
    internal,
    expanded,
    expand,
    collapse,
  } = useHadronElement(element, editingEnabled);

  const getCountItem = React.useContext(FieldValueCountContext);
  const fieldContextMenuRef = useContextMenuGroups(() =>
    fieldMenu(
      element,
      querySource,
      onUpdateQuery,
      editingEnabled ? undefined : documentFields,
      editingEnabled ? undefined : getCountItem
    )
  );
  const renderChild = useCompactFields(
    expandable && expanded ? element : null,
    {
      editable,
      editingEnabled,
      linkFields,
      onEditStart,
      lineNumberSize,
      onAddElement,
      extraGutterWidth,
      onUpdateQuery,
      query: querySource,
    }
  );

  const toggleExpanded = () => {
    if (expanded) {
      collapse();
    } else {
      expand();
    }
  };

  const lineNumberMinWidthStyle = useMemo(() => {
    // Only account for ~ line count length if we are in editing mode
    if (editingEnabled) {
      const charCount = String(lineNumberSize).length;
      return {
        minWidth: charCount > 2 ? `${charCount}.5ch` : spacing[400],
      };
    }
    return {
      minWidth: spacing[400],
    };
  }, [lineNumberSize, editingEnabled]);

  const elementSpacerWidthStyle = useMemo(
    () => ({
      width: calculateElementSpacerWidth(editable, level, extraGutterWidth),
    }),
    [editable, level, extraGutterWidth]
  );

  // To render the "Show more" toggle for the nested expandable elements we need
  // to calculate a proper offset so that it aligns with the nesting level
  const nestedElementsVisibilityToggleOffsetStyle = useMemo(
    () => ({
      paddingLeft: calculateShowMoreToggleOffset({
        editable,
        level,
        alignWithNestedExpandIcon: true,
        extraGutterWidth,
      }),
    }),
    [editable, level, extraGutterWidth]
  );

  // Outside of editing the gutter and the type are empty. Their space is added
  // to the elements next to them, because a list has thousands of rows and
  // styling every element is what limits how fast it scrolls.
  const isCompact = !editingEnabled && !removed;
  const compactGutterStyle = useMemo(
    () => ({
      marginLeft: calculateShowMoreToggleOffset({
        editable,
        level,
        alignWithNestedExpandIcon: !expandable,
        extraGutterWidth,
      }),
    }),
    [editable, level, expandable, extraGutterWidth]
  );

  const isValid = key.valid && value.valid;
  const shouldShowActions = editingEnabled;

  const lineNumberRemoved = darkMode
    ? lineNumberRemovedDarkMode
    : lineNumberRemovedLightMode;
  const lineNumberInvalid = darkMode
    ? lineNumberInvalidDarkMode
    : lineNumberInvalidLightMode;

  const handleVisibleElementsChanged = useCallback(
    (totalVisibleFields: number) => {
      element.setMaxVisibleElementsCount(totalVisibleFields);
    },
    [element]
  );

  return (
    <>
      {renderFieldRow({
        element,
        id,
        name: key.value,
        keyEditable: key.editable,
        valueEditable: value.editable,
        internal,
        modified: modified && !expanded,
        removed,
        invalid: editingEnabled && !isValid,
        darkMode,
        editable,
        onEditStart,
        editingEnabled,
        decrypted: value.decrypted,
        ref: fieldContextMenuRef,
        toggleExpanded,
        gutterStyle: isCompact && !expandable ? compactGutterStyle : undefined,
        gutter: (
          <>
            {editable && !isCompact && (
              <div className={elementActions}>
                <div
                  className={cx(actions, shouldShowActions && actionsVisible)}
                >
                  <EditActions
                    onRevert={revert}
                    onRemove={remove}
                    editing={editingEnabled}
                  ></EditActions>
                </div>
              </div>
            )}
            {editable && !isCompact && (
              <div
                className={cx(
                  elementLineNumber,
                  editingEnabled && lineNumberCount,
                  shouldShowActions && lineNumberCountHidden,
                  removed
                    ? lineNumberRemoved
                    : editingEnabled && !isValid && lineNumberInvalid
                )}
                style={lineNumberMinWidthStyle}
              >
                <div
                  className={cx(
                    actions,
                    addFieldActionsContainer,
                    shouldShowActions && actionsVisible
                  )}
                >
                  <AddFieldActions
                    editing={editingEnabled}
                    type={type.value}
                    parentType={
                      parentType && parentType === 'Document'
                        ? 'Object'
                        : parentType
                    }
                    keyName={key.value}
                    onAddFieldAfterElement={() => {
                      const el = element.insertSiblingPlaceholder();
                      onAddElement(el);
                    }}
                    onAddFieldToElement={
                      type.value === 'Object' || type.value === 'Array'
                        ? () => {
                            const el = element.insertPlaceholder();
                            onAddElement(el);
                            expand();
                          }
                        : undefined
                    }
                  ></AddFieldActions>
                </div>
              </div>
            )}
            {!isCompact && (
              <div className={elementSpacer} style={elementSpacerWidthStyle}>
                {/* spacer for nested documents */}
              </div>
            )}
            {(expandable || !isCompact) && (
              <span
                className={elementExpand}
                style={isCompact ? compactGutterStyle : undefined}
              >
                {expandable && (
                  <button
                    type="button"
                    className={expandButton}
                    aria-pressed={expanded}
                    aria-label={
                      expanded ? 'Collapse field items' : 'Expand field items'
                    }
                    onClick={(evt) => {
                      evt.stopPropagation();
                      toggleExpanded();
                    }}
                  >
                    <Icon
                      size="xsmall"
                      glyph={expanded ? 'CaretDown' : 'CaretRight'}
                    ></Icon>
                  </button>
                )}
              </span>
            )}
          </>
        ),
        keyEditor:
          editingEnabled && key.editable ? (
            <KeyEditor
              value={key.value}
              valid={key.valid}
              validationMessage={key.validationMessage}
              onChange={(newVal) => {
                key.change(newVal);
              }}
              // This autofocus will only trigger after user deliberately
              // double-clicked on a field and so auto focusing the input is
              // expected in this case
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={autoFocus?.id === id && autoFocus?.type === 'key'}
              editing={editingEnabled}
              onEditStart={() => {
                onEditStart?.(id, 'key');
              }}
            ></KeyEditor>
          ) : undefined,
        linkFields:
          editingEnabled || removed || !value.valid ? undefined : linkFields,
        valueNode:
          editingEnabled && value.editable ? (
            <ValueEditor
              type={type.value}
              originalValue={value.originalValue}
              value={value.value}
              valid={value.valid}
              validationMessage={value.validationMessage}
              onChange={(newVal) => {
                value.change(newVal);
              }}
              // See above
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={autoFocus?.id === id && autoFocus?.type === 'value'}
              editing={editingEnabled}
              onEditStart={() => {
                onEditStart?.(id, 'value');
              }}
              onFocus={() => {
                value.startEdit();
              }}
              onBlur={() => {
                value.completeEdit();
              }}
            ></ValueEditor>
          ) : (
            <BSONValue
              type={type.value}
              value={value.originalValue}
              childCount={childCount}
            />
          ),
        typeEditor:
          editable && !isCompact ? (
            <div
              className={elementType}
              data-testid="hadron-document-element-type"
            >
              <TypeEditor
                editing={editingEnabled}
                type={type.value}
                // See above
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus={autoFocus?.id === id && autoFocus?.type === 'type'}
                onChange={(newType) => {
                  type.change(newType);

                  // When we change the type to an object or array we auto
                  // expand them to make seeding data a bit quicker.
                  if (newType === 'Array' || newType === 'Object') {
                    expand();
                  }
                }}
              ></TypeEditor>
            </div>
          ) : undefined,
      })}
      {expandable && expanded && (
        <>
          {visibleChildren.map(renderChild)}
          {(totalChildren > limit ||
            (!editingEnabled && limit > DEFAULT_VISIBLE_ELEMENTS)) && (
            <VisibleFieldsToggle
              parentFieldName={key.value}
              // TODO: (Same as that for Document) "Hide items" button will only
              // be shown when document is not edited because it's not decided how
              // to handle changes to the fields that are changed but then hidden
              // https://jira.mongodb.org/browse/COMPASS-5587
              showHideButton={!editingEnabled}
              currentSize={limit}
              totalSize={totalChildren}
              minSize={DEFAULT_VISIBLE_ELEMENTS}
              // Same as that for Document renderer, in the editing mode we allow
              // to show / hide less fields because historically Compass was doing
              // this for "performance" reasons
              step={editingEnabled ? DEFAULT_VISIBLE_ELEMENTS : 1000}
              onSizeChange={handleVisibleElementsChanged}
              style={nestedElementsVisibilityToggleOffsetStyle}
            ></VisibleFieldsToggle>
          )}
        </>
      )}
    </>
  );
};
