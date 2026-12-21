import React, { useId, useRef } from 'react';
import {
  Button,
  css,
  cx,
  Icon,
  spacing,
  TextInput,
  VisuallyHidden,
} from '@mongodb-js/compass-components';
import AddFieldButton from './add-field-button';
import TypesDropdown from './types-dropdown';
import type { CellProps } from './table-contract';

const textInputStyle = css({
  width: spacing[1600] * 2,
  marginRight: spacing[100],
});

const actionsStyle = css({
  marginLeft: spacing[100],
  display: 'flex',
  gap: spacing[100] / 2,
});

function focusInput(input: HTMLInputElement | null) {
  input?.focus({ preventScroll: true });
}

export default function CellEditor(props: CellProps) {
  'use no memo';
  const { commands, entry, field, element } = props;
  const address = { uuid: entry.doc.uuid, columnId: field.id };
  const editor = commands.editor(address);
  const id = useId();
  const paste = useRef(false);
  if (!element || !editor) return null;
  const newField = field.kind === 'placeholder' && field.parent === 'Object';
  const rootId = field.path.length === 1 && field.key === '_id';
  const expand =
    element.currentType === 'Object' || element.currentType === 'Array';
  const showInput = !expand && element.isValueEditable();
  const handleKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key === 'Tab') return;
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault();
      commands.finish();
    }
  };
  return (
    <div className="table-view-cell-editor">
      {newField && (
        <>
          <VisuallyHidden id={id + '-fieldname'}>Field Name</VisuallyHidden>
          <TextInput
            ref={focusInput}
            onKeyDown={handleKey}
            className={textInputStyle}
            sizeVariant="xsmall"
            data-testid="table-view-cell-editor-fieldname-input"
            value={editor.fieldName}
            placeholder="Field Name"
            onChange={(event) => commands.rename(address, event.target.value)}
            aria-labelledby={id + '-fieldname'}
          />
        </>
      )}
      {showInput && (
        <div>
          <span
            className={`editable-element-value-wrapper editable-element-value-wrapper-is-${element.currentType.toLowerCase()}`}
          >
            <VisuallyHidden id={id + '-value'}>Value</VisuallyHidden>
            <TextInput
              ref={newField ? undefined : focusInput}
              onKeyDown={handleKey}
              className={textInputStyle}
              data-testid="table-view-cell-editor-value-input"
              sizeVariant="xsmall"
              onChange={(event) => {
                commands.change(address, event.target.value, paste.current);
                paste.current = false;
              }}
              onPaste={() => {
                paste.current = true;
              }}
              value={editor.value}
              placeholder="Value"
              aria-labelledby={id + '-value'}
            />
          </span>
        </div>
      )}
      {!rootId && (
        <div>
          <TypesDropdown key={element.currentType} element={element} />
        </div>
      )}
      {!newField && (
        <span className={cx('table-view-cell-editor-actions', actionsStyle)}>
          {expand && (
            <Button
              data-testid="table-view-cell-editor-expand-button"
              aria-label="Expand field"
              size="xsmall"
              onClick={() => commands.expand(address)}
            >
              <Icon glyph="OpenNewTab" size="xsmall" />
            </Button>
          )}
          <span>
            <AddFieldButton {...props} />
          </span>
          {!editor.wasEmpty && !rootId && (
            <Button
              data-testid="table-view-cell-editor-remove-field-button"
              aria-label="Remove field"
              size="xsmall"
              onClick={() => commands.remove(address)}
            >
              <Icon glyph="Trash" size="xsmall" />
            </Button>
          )}
        </span>
      )}
    </div>
  );
}
