import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { css, cx } from '@leafygreen-ui/emotion';
import { fontFamilies, spacing } from '@leafygreen-ui/tokens';
import { palette } from '@leafygreen-ui/palette';
import type {
  default as HadronDocumentType,
  Element as HadronElementType,
} from '@mongodb-js/hadron-document';
import {
  DEFAULT_VISIBLE_DOCUMENT_ELEMENTS,
  DocumentEvents,
  ElementEvents,
} from '@mongodb-js/hadron-document';
import { useSyncStateOnPropChange } from '../../hooks/use-sync-state-on-prop-change';
import { useDarkMode } from '../../hooks/use-theme';
import { CollectionLinkFieldsContext } from '../../collection-links';
import { AutoFocusContext } from './auto-focus-context';
import { useForceUpdate } from './use-force-update';
import { calculateShowMoreToggleOffset, useCompactFields } from './element';
import VisibleFieldsToggle from './visible-field-toggle';
import { documentTypography } from './typography';
import { DocumentFieldsContext } from './document-fields-context';
import { arrangeElements } from './arrange-elements';
import { showNumberDateTitle } from './number-date';
import { useBSONDisplayOptions } from './bson-display-options-context';

const otherFieldsStyles = css({
  display: 'block',
  background: 'none',
  border: 0,
  padding: 0,
  fontFamily: fontFamilies.default,
  fontSize: 12.5,
  lineHeight: '20px',
  cursor: 'pointer',
  '&:hover': { color: 'inherit' },
  '&:focus-visible': { outline: `2px solid ${palette.blue.light1}` },
});
const otherFieldsLight = css({ color: palette.gray.dark1 });
const otherFieldsDark = css({ color: palette.gray.light1 });

function useHadronDocument(doc: HadronDocumentType) {
  'use no memo';

  // Document events can change its elements without changing its identity.
  const forceUpdate = useForceUpdate();

  const onVisibleElementsChanged = useCallback(
    (document: HadronDocumentType) => {
      if (document === doc) {
        forceUpdate();
      }
    },
    [doc, forceUpdate]
  );

  const onDocumentFieldsAddedOrRemoved = useCallback(
    (
      _el: HadronElementType,
      parentEl: HadronElementType | HadronDocumentType | null
    ) => {
      // We only care about elements added or removed to the root document here
      // so that the root elements list can be correctly re-rendered. Everything
      // else will be handled correctly by HadronElement component
      if (doc === parentEl) {
        forceUpdate();
      }
    },
    [doc, forceUpdate]
  );

  // Force update if the document that was passed to the component changed
  useSyncStateOnPropChange(() => {
    forceUpdate();
  }, [doc]);

  useEffect(() => {
    doc.on(DocumentEvents.VisibleElementsChanged, onVisibleElementsChanged);
    doc.on(ElementEvents.Added, onDocumentFieldsAddedOrRemoved);
    doc.on(ElementEvents.Removed, onDocumentFieldsAddedOrRemoved);

    return () => {
      doc.off(DocumentEvents.VisibleElementsChanged, onVisibleElementsChanged);
      doc.off(ElementEvents.Added, onDocumentFieldsAddedOrRemoved);
      doc.off(ElementEvents.Removed, onDocumentFieldsAddedOrRemoved);
    };
  }, [doc, onDocumentFieldsAddedOrRemoved, onVisibleElementsChanged]);

  return {
    id: doc.uuid,
    limit: doc.maxVisibleElementsCount,
    elements: [...doc.elements],
    visibleElements: doc.getVisibleElements(),
  };
}

const hadronDocument = css({
  position: 'relative',
  fontFamily: documentTypography.fontFamily,
  fontSize: `${documentTypography.fontSize}px`,
  lineHeight: `${documentTypography.lineHeight}px`,
  counterReset: 'line-number',
});

// TODO: This element should implement treegrid aria role to be accessible
// https://www.w3.org/TR/wai-aria-practices/examples/treegrid/treegrid-1.html
// https://jira.mongodb.org/browse/COMPASS-5614
const HadronDocument: React.FunctionComponent<{
  value: HadronDocumentType;
  editable?: boolean;
  editing?: boolean;
  showAll?: boolean;
  onEditStart?: () => void;
  extraGutterWidth?: number;
  onUpdateQuery?: (field: string, value: unknown) => void;
  query?: Record<string, unknown> | (() => Record<string, unknown> | undefined);
  className?: string;
}> = ({
  value: document,
  editable = false,
  editing = false,
  showAll = editing,
  onEditStart,
  extraGutterWidth,
  onUpdateQuery,
  query,
  className = '',
}) => {
  const { id, limit, elements, visibleElements } = useHadronDocument(document);
  const layout = useContext(DocumentFieldsContext);
  const darkMode = useDarkMode();
  const { timezone } = useBSONDisplayOptions();
  const [fixed, setFixed] = useState<{
    document: HadronDocumentType;
    chosen: HadronElementType[];
  }>();
  const fixedOrder =
    showAll && fixed?.document === document ? fixed.chosen : undefined;
  const defaultOrder =
    !layout?.fields.length ||
    (layout.fields.length === 1 &&
      layout.fields[0] === '_id' &&
      (!elements[0] || elements[0].currentKey === '_id'));
  const arranged =
    layout && (layout.only || !defaultOrder || fixedOrder)
      ? arrangeElements(elements, layout.fields, fixedOrder)
      : undefined;
  if (showAll && editing && layout && !fixedOrder) {
    setFixed({
      document,
      chosen:
        arranged?.chosen ??
        (layout.fields.length && elements[0] ? [elements[0]] : []),
    });
  } else if (fixed && !fixedOrder) {
    setFixed(undefined);
  }
  const only = !!layout?.only && !showAll;
  const revealed = layout?.revealed?.has(document) ?? false;
  const display = arranged
    ? only && !revealed
      ? arranged.chosen
      : showAll || only
        ? [...arranged.chosen, ...arranged.rest]
        : [...arranged.chosen, ...arranged.rest].filter(
            (element, index) =>
              index < limit ||
              element.isAdded() ||
              element.isModified() ||
              element.isRemoved() ||
              !element.isCurrentTypeValid()
          )
    : showAll && layout
      ? elements
      : visibleElements;
  const [autoFocus, setAutoFocus] = useState<{
    id: string;
    type: 'key' | 'value' | 'type';
  } | null>(null);

  const startEdit = useCallback(
    (id: string, type: 'key' | 'value' | 'type') => {
      setAutoFocus({ id, type });
      onEditStart?.();
    },
    [onEditStart]
  );
  const addElement = useCallback((el: HadronElementType) => {
    setAutoFocus({
      id: el.uuid,
      type: el.parent?.currentType === 'Array' ? 'value' : 'key',
    });
  }, []);
  const linkFields = useContext(CollectionLinkFieldsContext);
  const renderField = useCompactFields(document, {
    linkFields,
    editable,
    editingEnabled: editing,
    onEditStart: editable ? startEdit : undefined,
    lineNumberSize: display.length,
    documentFields: layout && !showAll ? layout : undefined,
    useElementKeys: !!layout,
    onAddElement: addElement,
    extraGutterWidth,
    onUpdateQuery,
    query,
  });

  const handleVisibleFieldsChanged = useCallback(
    (totalVisibleFields: number) => {
      document.setMaxVisibleElementsCount(totalVisibleFields);
    },
    [document]
  );

  // To render the "Show more" toggle for the document we need to calculate a
  // proper offset so that it aligns with the expand icon of top level fields
  const showMoreToggleOffset = useMemo(
    () =>
      calculateShowMoreToggleOffset({
        editable,
        level: 0,
        alignWithNestedExpandIcon: false,
        extraGutterWidth,
      }),
    [editable, extraGutterWidth]
  );

  const fieldNameOffset = useMemo(
    () =>
      calculateShowMoreToggleOffset({
        editable,
        level: 0,
        alignWithNestedExpandIcon: true,
        extraGutterWidth,
      }),
    [editable, extraGutterWidth]
  );

  return (
    <div className={className}>
      <div
        className={hadronDocument}
        data-testid="hadron-document"
        data-id={id}
        onPointerOver={(event) => showNumberDateTitle(event.target, timezone)}
      >
        {!only && !editable && elements.length === 0 && (
          <div
            data-testid="readonly-document-empty"
            style={{ paddingLeft: fieldNameOffset }}
          >
            <em>(empty document)</em>
          </div>
        )}
        <AutoFocusContext.Provider value={editing ? autoFocus : null}>
          {only && !arranged?.chosen.length && (
            <div>None of the chosen fields</div>
          )}
          {display.map(renderField)}
        </AutoFocusContext.Provider>
      </div>
      {only && layout && !!arranged?.rest.length && (
        <button
          type="button"
          className={cx(
            darkMode ? otherFieldsDark : otherFieldsLight,
            otherFieldsStyles
          )}
          style={{
            marginInlineStart: fieldNameOffset + spacing[50],
          }}
          aria-expanded={revealed}
          data-testid="other-document-fields-toggle"
          onClick={() => layout.setRevealed(document, !revealed)}
        >
          {revealed
            ? 'Fewer fields'
            : `${arranged.rest.length} more ${
                arranged.rest.length === 1 ? 'field' : 'fields'
              }`}
        </button>
      )}
      {!only && !(showAll && layout) && (
        <VisibleFieldsToggle
          // TODO: "Hide items" button will only be shown when document is not
          // edited because it's not decided how to handle changes to the fields
          // that are changed but then hidden
          // https://jira.mongodb.org/browse/COMPASS-5587
          showHideButton={!editing}
          currentSize={limit}
          totalSize={elements.length}
          minSize={DEFAULT_VISIBLE_DOCUMENT_ELEMENTS}
          // In the editing mode we allow to show / hide less fields because
          // historically Compass was doing this for "performance" reasons
          step={editing ? 100 : 1000}
          onSizeChange={handleVisibleFieldsChanged}
          style={{
            paddingLeft: showMoreToggleOffset,
          }}
        />
      )}
    </div>
  );
};

export default HadronDocument;
