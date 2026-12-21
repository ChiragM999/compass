import React from 'react';
import {
  BSONValue,
  Button,
  Icon,
  Menu,
  MenuItem,
} from '@mongodb-js/compass-components';
import type { CellProps } from './table-contract';

export default function AddFieldButton({
  entry,
  field,
  element,
  commands,
}: CellProps) {
  'use no memo';
  const address = { uuid: entry.doc.uuid, columnId: field.id };
  const empty = !element || commands.editor(address)?.wasEmpty;
  const parentArray = field.parent === 'Array';
  if (empty && parentArray) return null;
  const array = element?.currentType === 'Array';
  const expandable = array || element?.currentType === 'Object';
  const identifier =
    empty || !element
      ? field.key
      : parentArray && expandable
        ? element.currentType
        : element.currentKey || (
            <BSONValue
              type={element.currentType}
              value={element.currentValue}
            />
          );
  return (
    <Menu
      align="bottom"
      justify="start"
      trigger={({
        children,
        onClick,
        ...props
      }: {
        children: JSX.Element;
        onClick: React.MouseEventHandler;
      }) => (
        <Button
          size="xsmall"
          data-testid="table-view-cell-editor-add-field-button"
          aria-label="Add field"
          onClick={onClick}
          {...props}
        >
          <Icon glyph="Plus" size="xsmall" />
          {children}
        </Button>
      )}
    >
      {!empty && expandable && element?.isValueEditable() && (
        <MenuItem
          data-testid={array ? 'add-element-to-array' : 'add-child-to-object'}
          onClick={() => commands.add(address, true)}
          glyph={<Icon glyph="Relationship" />}
        >
          {array ? 'Add array element to ' : 'Add field to '}
          <b>{identifier}</b>
        </MenuItem>
      )}
      <MenuItem
        data-testid="add-field-after"
        onClick={() => commands.add(address, false)}
        glyph={<Icon glyph="PlusWithCircle" />}
      >
        {parentArray ? 'Add array element after ' : 'Add field after '}
        <b>{identifier}</b>
      </MenuItem>
    </Menu>
  );
}
