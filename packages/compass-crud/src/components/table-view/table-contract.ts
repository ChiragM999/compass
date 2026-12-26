import type React from 'react';
import type { Document, Element } from '@mongodb-js/hadron-document';
import type { TableHeaderType } from '../../stores/grid-store';

export type Address = Readonly<{ uuid: string; columnId: string }>;

type FieldKind = 'field' | 'number' | 'actions' | 'parentId' | 'placeholder';

// IDs encode the kind and typed path. Only literal keys belong in saved widths and pins.
export type Field = Readonly<{
  id: string;
  key: string | number;
  path: readonly (string | number)[];
  type: TableHeaderType | '';
  parent: 'Object' | 'Array';
  kind: FieldKind;
}>;

export type Entry =
  | Readonly<{
      kind: 'document';
      doc: Document;
      line: number;
      revision: number;
    }>
  | Readonly<{
      kind: 'footer';
      doc: Document;
      mode: 'editing' | 'deleting' | 'blocked';
    }>;

export type Request = Readonly<{
  target: Address;
  edit: boolean;
  sequence: number;
}>;

export type Viewport = {
  reveal(target: Address, axis?: 'horizontal'): void;
  cell(target: Address): HTMLElement | undefined;
};

// Commands resolve the current document by UUID, even after a row moves.
export type DocumentTableCommands = {
  value(address: Address): Element | undefined;
  canEdit(address: Address): boolean;
  begin(address: Address): void;
  // Footer actions read the staged document synchronously after finish returns.
  finish(): void;
  ack(sequence: number): void;
  openFooter(uuid: string, mode: 'editing' | 'deleting'): void;
  closeFooter(uuid: string): void;
  undo(address: Address): void;
  expand(address: Address): void;
  copy(uuid: string): void;
  clone(uuid: string): void;
  rowActions(uuid: string): 'all' | 'edit' | null;
  update(uuid: string, force: boolean): void;
  delete(uuid: string): void;
  add(address: Address, child: boolean): void;
  remove(address: Address): void;
  rename(address: Address, name: string): void;
  change(address: Address, value: string, paste: boolean): void;
  editor(
    address: Address
  ): { value: string; fieldName: string; wasEmpty: boolean } | undefined;
};

export type DocumentTableSnapshot = Readonly<{
  entries: readonly Entry[];
  fields: readonly Field[];
  active: Address | null;
  request: Request | null;
  // Drafts can change without replacing row data or rebuilding measurements.
  editorRevision?: number;
}>;

export type DocumentTableModel = Readonly<{
  snapshot: DocumentTableSnapshot;
  commands: DocumentTableCommands;
}>;

export type TableKeyboard = Readonly<{
  focused: Address | null;
  gridProps: React.HTMLAttributes<HTMLDivElement>;
  cellEvents(address: Address): React.HTMLAttributes<HTMLDivElement>;
  cellProps(address: Address): React.HTMLAttributes<HTMLDivElement>;
  // Keep the focus or edit target mounted in both virtual ranges.
  pending: Address | null;
}>;

// Only field pins are saved. Row numbers stay on the left and actions on the right.
export type ColumnPinning = Readonly<{
  left: readonly (string | number)[];
  isPinned(key: string | number): boolean;
  pin(key: string | number): void;
  unpin(key: string | number): void;
}>;

export type CellProps = Readonly<{
  entry: Extract<Entry, { kind: 'document' }>;
  field: Field;
  element: Element | undefined;
  active: boolean;
  editorRevision?: number;
  editing: boolean;
  commands: DocumentTableCommands;
}>;

export type FooterProps = Readonly<{
  entry: Extract<Entry, { kind: 'footer' }>;
  commands: DocumentTableCommands;
}>;

export type HeaderProps = Readonly<{
  field: Field;
  pinning: ColumnPinning;
  pinTabIndex?: number;
  pinLimit?: boolean;
  onResizeStart?: (event: React.MouseEvent | React.TouchEvent) => void;
}>;

export const TEST_IDS = {
  grid: 'document-table-grid',
  row: 'document-table-row',
} as const;
