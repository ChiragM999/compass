import React from 'react';
import { EJSON } from 'bson';
import {
  BSONValue,
  renderBSONCellValue,
  css,
  Icon,
  IconButton,
  spacing,
} from '@mongodb-js/compass-components';
import type { Element } from '@mongodb-js/hadron-document';
import type { CellProps } from './table-contract';
import CellEditor from './cell-editor';
import { hasCell } from './use-document-table';

const VALUE_CLASS = 'editable-element-value';
const BUTTON_CLASS = 'table-view-cell-circle-button';

const cellContainerStyle = css({
  display: 'flex',
  alignItems: 'center',
  flexDirection: 'row',
  gap: spacing[100],
});

const decryptedIconStyles = css({
  display: 'flex',
});

function getLength(value: Element): number | undefined {
  if (value.currentType === 'Object') {
    const source = value.elements?.untouchedSource ?? value.generateObject();
    if (!source || typeof source !== 'object') return 0;
    return Object.keys(source).filter((key) => key !== '').length;
  }
  if (value.currentType === 'Array') {
    return value.elements?.size ?? 0;
  }
}

export function collectionLabel(value: Element) {
  const length = getLength(value);
  return value.currentType === 'Array'
    ? `[] ${length} elements`
    : `{} ${length} fields`;
}

class CellRenderer extends React.PureComponent<
  CellProps & { initiallyInteractive?: boolean }
> {
  interactive = this.props.initiallyInteractive ?? false;
  private cell?: HTMLElement;

  private attach = (node: HTMLDivElement | null) => {
    this.cell?.removeEventListener('focus', this.activate);
    this.cell = node?.closest<HTMLElement>('[role="gridcell"]') ?? undefined;
    if (this.cell && !this.interactive) {
      if (this.cell === document.activeElement) this.activate();
      else this.cell.addEventListener('focus', this.activate, { once: true });
    }
  };

  private get address() {
    return { uuid: this.props.entry.doc.uuid, columnId: this.props.field.id };
  }

  handleUndo = (event: React.MouseEvent) => {
    event.stopPropagation();
    this.props.commands.undo(this.address);
  };

  handleDrillDown = (event: React.MouseEvent) => {
    event.stopPropagation();
    this.props.commands.expand(this.address);
  };

  activate = () => {
    if (!this.interactive) {
      this.interactive = true;
      this.forceUpdate();
    }
  };

  handleClicked = () => {
    this.activate();
    if (this.props.editing) this.props.commands.begin(this.address);
  };

  renderInvalidCell(value: Element) {
    const valueClass = `${VALUE_CLASS}-is-${value.currentType.toLowerCase()} ${VALUE_CLASS}-is-invalid-type`;

    const raw = value.currentValue;
    const text =
      raw !== null && typeof raw === 'object'
        ? EJSON.stringify(raw)
        : String(raw ?? '');
    return <div className={valueClass}>{text}</div>;
  }

  renderValidCell(value: Element) {
    let className = 'editable-element';
    let element: string | JSX.Element = '';
    if (value.isAdded()) {
      className = 'editable-element editable-element-is-added';
    } else if (value.isEdited()) {
      className = 'editable-element editable-element-is-edited';
    }

    if (value.currentType === 'Object' || value.currentType === 'Array') {
      element = collectionLabel(value);
    } else {
      element = (
        <BSONValue<Element['currentType']>
          type={value.currentType}
          value={value.currentValue}
        />
      );
    }

    return (
      <div className={className}>
        <div className={cellContainerStyle}>
          {value.decrypted && (
            <span
              data-testid="hadron-document-element-decrypted-icon"
              title="Encrypted Field"
              className={decryptedIconStyles}
            >
              <Icon glyph="Key" size="small" />
            </span>
          )}
          {element}
        </div>
      </div>
    );
  }

  renderUndo(canUndo: boolean, canExpand: boolean) {
    let undoButtonClass = `${BUTTON_CLASS} ${BUTTON_CLASS}-undo`;
    if (canUndo && canExpand) {
      undoButtonClass = `${undoButtonClass} ${BUTTON_CLASS}-left`;
    }

    if (!canUndo) {
      return null;
    }
    return (
      <IconButton
        className={undoButtonClass}
        aria-label="Undo change"
        onClick={this.handleUndo}
      >
        <Icon glyph="Undo" size="small" />
      </IconButton>
    );
  }

  renderExpand(canExpand: boolean) {
    if (!canExpand) {
      return null;
    }
    return (
      <span>
        <IconButton
          className={BUTTON_CLASS}
          aria-label="Expand field"
          onClick={this.handleDrillDown}
        >
          <Icon glyph="OpenNewTab" size="xsmall" />
        </IconButton>
      </span>
    );
  }

  render() {
    const { element: value, active, field, entry } = this.props;
    if (active && value) return <CellEditor {...this.props} />;
    let element;
    let className = 'table-view-cell';
    let canUndo = false;
    let canExpand = false;
    let light = false;

    if (!value && !hasCell(entry.doc, field)) {
      element = '';
      className = 'table-view-cell-is-uneditable';
    } else if (!value) {
      // Cancelling a new field can clear the value before the store removes its column.
      element = 'No field';
      className = 'table-view-cell-is-empty';
    } else if (!value.isCurrentTypeValid()) {
      element = this.renderInvalidCell(value);
      className = 'table-view-cell-is-invalid';
      canUndo = true;
    } else if (value.isRemoved()) {
      element = 'Deleted field';
      className = 'table-view-cell-is-deleted';
      canUndo = true;
    } else {
      if (value.isAdded()) {
        className = 'table-view-cell-is-added';
        canUndo = true;
      } else if (value.isModified()) {
        className = 'table-view-cell-is-edited';
        canUndo = true;
      } else if (!this.interactive && !value.decrypted) {
        light = true;
      }
      const collection =
        value.currentType === 'Object' || value.currentType === 'Array';
      canExpand = collection && !light && field.kind !== 'parentId';
      element = light ? (
        <div className={`editable-element ${cellContainerStyle}`}>
          {collection
            ? collectionLabel(value)
            : renderBSONCellValue(value.currentType, value.currentValue)}
        </div>
      ) : (
        this.renderValidCell(value)
      );
    }

    return (
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
      <div
        ref={this.attach}
        className={className}
        onClick={this.handleClicked}
        onMouseEnter={light ? this.activate : undefined}
        onFocus={light ? this.activate : undefined}
      >
        {this.renderUndo(canUndo && field.kind !== 'parentId', canExpand)}
        {this.renderExpand(canExpand)}
        {element}
      </div>
    );
  }
}

export default CellRenderer;
