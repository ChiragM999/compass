import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { DocumentList } from '@mongodb-js/compass-components';
import {
  Document,
  DocumentEvents,
  ElementEvents,
  getDefaultValueForType,
  getDisplayType,
  getEditorByType,
  type Editor,
  type Element,
} from '@mongodb-js/hadron-document';
import type { BSONObject } from '../../stores/crud-store';
import type {
  GridStoreTriggerParams,
  TableHeaderType,
} from '../../stores/grid-store';
import type { DocumentTableViewProps } from './document-table-view';
import type {
  Address,
  DocumentTableCommands,
  DocumentTableModel,
  DocumentTableSnapshot,
  Entry,
  Field,
} from './table-contract';

type Columns = Record<string, Record<string, TableHeaderType>>;
type Mode = Exclude<Extract<Entry, { kind: 'footer' }>['mode'], 'blocked'>;
type Session = {
  address: Address;
  field: Field;
  element: Element;
  oldType: Element['currentType'];
  editor: Editor;
  fieldName: string;
  wasEmpty: boolean;
  changed: boolean;
};

const changes = [
  ElementEvents.Added,
  ElementEvents.Converted,
  ElementEvents.Edited,
  ElementEvents.Reverted,
  ElementEvents.Removed,
  ElementEvents.Invalid,
  ElementEvents.Valid,
];

function field(
  path: DocumentTableViewProps['table']['path'],
  parent: Field['parent'],
  key: Field['key'],
  type: Field['type'],
  kind: Field['kind'] = 'field'
): Field {
  const fullPath = [...path, key];
  return {
    kind,
    key,
    type,
    path: fullPath,
    parent,
    id: JSON.stringify([kind, fullPath]),
  };
}

function getParent(
  doc: Document,
  path: DocumentTableViewProps['table']['path'],
  parent: Field['parent']
) {
  if (!path.length) return doc;
  const element = doc.getChild(path);
  return element?.currentType === parent ? element : undefined;
}

export function hasCell(doc: Document, column: Field) {
  if (column.kind === 'parentId' || column.path.length === 1) return true;
  const parent = getParent(doc, column.path.slice(0, -1), column.parent);
  return (
    !!parent &&
    (column.parent !== 'Array' ||
      Number(column.key) <= (parent.elements?.size ?? 0))
  );
}

// Reflux queues action calls by default. A column insertion or reset must be
// visible to the next command, even within the same event.
function dispatch<Args extends unknown[]>(
  action: (...args: Args) => void,
  ...args: Args
) {
  if ('trigger' in action && typeof action.trigger === 'function') {
    action.trigger(...args);
  } else {
    action(...args);
  }
}

class DocumentTable implements DocumentTableCommands {
  private docs = new Map<string, Document>();
  private modes = new Map<string, Mode>();
  private revisions = new Map<string, number>();
  private columns: Columns = Object.create(null);
  private dataFields: Field[] = [];
  private byId = new Map<string, Field>();
  private session?: Session;
  private sequence = 0;
  private consumed?: DocumentTableViewProps['table']['editParams'];
  private listeners = new Set<() => void>();
  private disconnect = new Map<Document, () => void>();
  private stopGrid?: () => void;
  private snapshot: DocumentTableSnapshot = {
    entries: [],
    fields: [],
    active: null,
    request: null,
  };

  private props: DocumentTableViewProps;
  private encoding: DocumentList.LegacyUUIDDisplay;
  private staged: { key: string; uuid: string }[] = [];

  constructor(
    props: DocumentTableViewProps,
    encoding: DocumentList.LegacyUUIDDisplay
  ) {
    this.props = props;
    this.encoding = encoding;
    this.setDocs(props.docs);
    this.scan();
    this.readRequest();
  }

  private get path() {
    return this.props.table.path;
  }
  private get parent(): Field['parent'] {
    return this.props.table.types[this.path.length - 1] === 'Array'
      ? 'Array'
      : 'Object';
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;

  private publish(update: Partial<DocumentTableSnapshot>) {
    this.snapshot = { ...this.snapshot, ...update };
    for (const listener of this.listeners) listener();
  }

  private setDocs(docs: Document[]) {
    this.docs = new Map(docs.map((doc) => [doc.uuid, doc]));
    for (const uuid of this.modes.keys()) {
      if (!this.docs.has(uuid)) this.modes.delete(uuid);
    }
    for (const uuid of this.revisions.keys()) {
      if (!this.docs.has(uuid)) this.revisions.delete(uuid);
    }
    for (const doc of docs) {
      if (
        this.props.isEditable &&
        !this.modes.has(doc.uuid) &&
        !doc.isJSONEditing &&
        !doc.markedForDeletion &&
        (doc.editing || doc.isModified())
      )
        this.modes.set(doc.uuid, 'editing');
    }
    this.rows();
  }

  private rows() {
    const entries: Entry[] = [];
    let line = this.props.start;
    for (const [uuid, doc] of this.docs) {
      entries.push({
        kind: 'document',
        doc,
        line: line++,
        revision: this.revisions.get(uuid) ?? 0,
      });
      const mode = this.modes.get(uuid);
      if (doc.isJSONEditing || (doc.markedForDeletion && mode !== 'deleting')) {
        entries.push({ kind: 'footer', doc, mode: 'blocked' });
      } else if (mode) {
        entries.push({ kind: 'footer', doc, mode });
      }
    }
    this.publish({ entries });
  }

  private refresh(uuid: string) {
    if (!this.docs.has(uuid)) return;
    const revision = (this.revisions.get(uuid) ?? 0) + 1;
    this.revisions.set(uuid, revision);
    this.publish({
      entries: this.snapshot.entries.map((entry) =>
        entry.kind === 'document' && entry.doc.uuid === uuid
          ? { ...entry, revision }
          : entry
      ),
    });
  }

  private scan() {
    const columns: Columns = Object.create(null);
    const headers: Record<string, Field> = Object.create(null);
    this.staged = [];
    for (const [uuid, doc] of this.docs) {
      const parent = getParent(doc, this.path, this.parent);
      for (const element of parent?.elements ?? []) {
        const { currentKey: key, currentType: type } = element;
        const pending =
          this.parent === 'Object' && element.isUnfilledPlaceholder();
        const column = field(
          this.path,
          this.parent,
          pending ? '$new' : key,
          type,
          pending ? 'placeholder' : 'field'
        );
        if (!pending) {
          (columns[key] ??= {})[uuid] = type;
          if (element.isRemoved()) this.staged.push({ key: String(key), uuid });
        }
        const previous = headers[column.id];
        if (!previous) {
          headers[column.id] = column;
        } else if (previous.type !== type && previous.type !== 'Mixed') {
          headers[column.id] = { ...previous, type: 'Mixed' };
        }
      }
    }
    this.columns = columns;
    this.dataFields = Object.values(headers);
    this.order();
  }

  private order() {
    if (!this.dataFields.length && this.path.length) {
      this.dataFields = [
        field(
          this.path,
          this.parent,
          this.parent === 'Array' ? 0 : '$new',
          'String',
          'placeholder'
        ),
      ];
    }
    const fields = [field(this.path, this.parent, '$rowNumber', '', 'number')];
    if (this.path.length)
      fields.push(field(this.path, this.parent, '_id', 'ObjectId', 'parentId'));
    fields.push(
      ...this.dataFields,
      field(this.path, this.parent, '$rowActions', '', 'actions')
    );
    this.byId = new Map(fields.map((f) => [f.id, f]));
    this.publish({ fields });
  }

  private reset() {
    dispatch(this.props.resetColumns, this.columns);
    for (const { key, uuid } of this.staged) {
      dispatch(this.props.elementMarkRemoved, key, uuid);
    }
  }

  private request(uuid: string, column: Field, edit: boolean) {
    this.publish({
      request: {
        target: { uuid, columnId: column.id },
        edit,
        sequence: ++this.sequence,
      },
    });
  }

  private readRequest() {
    const { editParams, doc } = this.props.table;
    if (editParams && editParams !== this.consumed) {
      this.consumed = editParams;
      const target = doc ?? Array.from(this.docs.values())[editParams.rowIndex];
      const column = this.dataFields.find((f) =>
        editParams.colId === '' && this.parent === 'Object'
          ? f.kind === 'placeholder'
          : (this.parent === 'Array' || f.kind === 'field') &&
            String(f.key) === String(editParams.colId)
      );
      if (column && target && this.docs.has(target.uuid))
        this.request(target.uuid, column, true);
    } else if (this.parent === 'Array') {
      const target = Array.from(this.docs.values())[0];
      const first = this.dataFields[0];
      if (target && first) this.request(target.uuid, first, false);
    }
  }

  ack = (sequence: number) => {
    if (sequence === this.snapshot.request?.sequence)
      this.publish({ request: null });
  };

  private onStore = ({
    add,
    remove,
    updateHeaders,
    refresh,
    edit,
  }: GridStoreTriggerParams) => {
    if (add) {
      if (JSON.stringify(add.path) !== JSON.stringify(this.path)) return;
      const index = this.dataFields.findIndex(
        (f) => String(f.key) === add.colIdBefore
      );
      if (add.isArray) {
        this.dataFields.push(
          field(this.path, 'Array', this.dataFields.length, add.colType)
        );
      } else {
        const kind = add.colType ? 'field' : 'placeholder';
        if (
          !this.dataFields.some(
            (f) => f.kind === kind && f.key === add.newColId
          )
        ) {
          this.dataFields.splice(
            index < 0 ? this.dataFields.length : index + 1,
            0,
            field(this.path, 'Object', add.newColId, add.colType, kind)
          );
        }
      }
    }
    if (remove) {
      const removed = new Set(remove.colIds.map(String));
      this.dataFields = this.dataFields.filter(
        (f) => f.kind !== 'field' || !removed.has(String(f.key))
      );
    }
    if (updateHeaders) {
      const { showing } = updateHeaders;
      this.dataFields = this.dataFields.map((f) =>
        f.kind === 'field' &&
        Object.prototype.hasOwnProperty.call(showing, f.key) &&
        showing[f.key] !== f.type
          ? { ...f, type: showing[f.key] }
          : f
      );
    }
    if (add || remove || updateHeaders) this.order();
    if (refresh) this.refresh(refresh.oid);
    if (edit) {
      const doc = Array.from(this.docs.values())[edit.rowIndex];
      const kind =
        add && !add.isArray && !add.colType ? 'placeholder' : 'field';
      const column = this.dataFields.find(
        (f) => f.kind === kind && String(f.key) === String(edit.colId)
      );
      if (doc && column) {
        this.refresh(doc.uuid);
        this.request(doc.uuid, column, true);
      }
    }
  };

  private listenDocs() {
    for (const [doc, off] of this.disconnect) {
      if (this.docs.get(doc.uuid) !== doc) {
        off();
        this.disconnect.delete(doc);
      }
    }
    for (const [uuid, doc] of this.docs) {
      if (this.disconnect.has(doc)) continue;
      const changed = (element: Element) => {
        const session = this.session;
        if (session && session.element === element) {
          const type = getDisplayType(element, this.encoding);
          if (type !== session.editor.displayType) {
            session.changed = true;
            session.editor = new (getEditorByType(type))(element, type);
          }
          this.refreshEditor();
          return;
        }
        this.refresh(uuid);
      };
      const updated = (data: BSONObject) =>
        this.success(doc, new Document(data));
      const removed = () => this.success(doc);
      const writeStateChanged = () => this.refresh(uuid);
      const draftChanged = () => {
        if (doc.editing && !doc.isJSONEditing && this.props.isEditable) {
          this.modes.set(uuid, 'editing');
        } else if (
          this.modes.get(uuid) === 'editing' ||
          (!doc.markedForDeletion && this.modes.get(uuid) === 'deleting')
        ) {
          const cancelledFields = this.modes.get(uuid) === 'editing';
          this.modes.delete(uuid);
          if (cancelledFields) {
            this.scan();
            this.reset();
          }
        }
        this.rows();
        this.refresh(uuid);
      };
      const draftEvents = [
        DocumentEvents.EditingStarted,
        DocumentEvents.EditingFinished,
        DocumentEvents.MarkedForDeletion,
        DocumentEvents.DeletionFinished,
      ];
      const writeEvents = [
        DocumentEvents.UpdateStarted,
        DocumentEvents.UpdateBlocked,
        DocumentEvents.UpdateError,
        DocumentEvents.RemoveStarted,
        DocumentEvents.RemoveError,
      ];
      for (const event of changes) doc.on(event, changed);
      for (const event of draftEvents) doc.on(event, draftChanged);
      for (const event of writeEvents) doc.on(event, writeStateChanged);
      doc.on(DocumentEvents.UpdateSuccess, updated);
      doc.on(DocumentEvents.RemoveSuccess, removed);
      this.disconnect.set(doc, () => {
        for (const event of changes) doc.off(event, changed);
        for (const event of draftEvents) doc.off(event, draftChanged);
        for (const event of writeEvents) doc.off(event, writeStateChanged);
        doc.off(DocumentEvents.UpdateSuccess, updated);
        doc.off(DocumentEvents.RemoveSuccess, removed);
      });
    }
  }

  connect = () => {
    this.stopGrid = this.props.store.gridStore.listen(this.onStore);
    this.listenDocs();
    this.reset();
    return () => {
      this.finish();
      this.stopGrid?.();
      for (const off of this.disconnect.values()) off();
      this.disconnect.clear();
    };
  };

  sync(
    props: DocumentTableViewProps,
    encoding: DocumentList.LegacyUUIDDisplay
  ) {
    const previous = this.props;
    const pathChanged =
      JSON.stringify([props.table.path, props.table.types]) !==
      JSON.stringify([this.path, previous.table.types]);
    const gridChanged = props.store.gridStore !== previous.store.gridStore;
    const docsChanged =
      props.docs !== previous.docs &&
      (props.docs.length !== this.docs.size ||
        props.docs.some((doc, i) => previous.docs[i] !== doc));
    const permissionsChanged = props.isEditable !== previous.isEditable;
    if (
      pathChanged ||
      gridChanged ||
      permissionsChanged ||
      props.darkMode !== previous.darkMode ||
      (docsChanged &&
        this.session &&
        !props.docs.includes(this.session.element.getRoot()))
    )
      this.finish();
    this.props = props;
    this.encoding = encoding;
    if (gridChanged) {
      this.stopGrid?.();
      this.stopGrid = props.store.gridStore.listen(this.onStore);
    }
    if (permissionsChanged && !props.isEditable) this.modes.clear();
    if (docsChanged || permissionsChanged) {
      this.setDocs(props.docs);
      this.listenDocs();
    } else if (props.start !== previous.start || pathChanged) this.rows();
    if (pathChanged || docsChanged || gridChanged) {
      const appendOnly =
        props.docs.length > previous.docs.length &&
        previous.docs.every((doc, i) => props.docs[i] === doc);
      if (!appendOnly || pathChanged || gridChanged)
        this.publish({ request: null });
      this.scan();
      this.reset();
    }
    if (pathChanged || props.table.editParams !== previous.table.editParams)
      this.readRequest();
  }

  private replace(old: string, doc: Document) {
    const parent = getParent(doc, this.path, this.parent);
    const data = Object.fromEntries(
      Array.from(parent?.elements ?? [])
        .filter(
          (element) => !element.isRemoved() && !element.isUnfilledPlaceholder()
        )
        .map((element) => [element.currentKey, element.generateObject()])
    );
    dispatch(this.props.replaceDoc, old, doc.uuid, data);
    dispatch(this.props.cleanCols);
  }

  private success(original: Document, replacement?: Document) {
    const uuid = original.uuid;
    if (this.docs.get(uuid) !== original) return;
    if (this.session?.address.uuid === uuid) this.finish();
    if (this.snapshot.request?.target.uuid === uuid)
      this.publish({ request: null });
    this.modes.delete(uuid);
    const docs = Array.from(this.docs.values());
    docs.splice(
      docs.indexOf(original),
      1,
      ...(replacement ? [replacement] : [])
    );
    this.setDocs(docs);
    this.listenDocs();
    if (replacement) this.replace(uuid, replacement);
    else {
      const parent = getParent(original, this.path, this.parent);
      for (const element of parent?.elements ?? [])
        dispatch(
          this.props.elementRemoved,
          String(element.currentKey),
          uuid,
          false
        );
    }
    this.scan();
    this.reset();
  }

  value = ({ uuid, columnId }: Address) => {
    const doc = this.docs.get(uuid);
    const column = this.byId.get(columnId);
    if (!doc || !column) return;
    if (column.kind === 'parentId') return doc.get('_id');
    if (column.kind === 'number' || column.kind === 'actions') return;
    const parent = getParent(doc, this.path, column.parent);
    if (typeof column.key === 'number') return parent?.elements?.at(column.key);
    if (column.kind === 'placeholder') {
      for (const element of parent?.elements ?? []) {
        if (element.isUnfilledPlaceholder()) return element;
      }
      return;
    }
    if (column.key === '') {
      for (const element of parent?.elements ?? []) {
        if (element.currentKey === '' && !element.isUnfilledPlaceholder())
          return element;
      }
      return;
    }
    return parent?.get(column.key);
  };

  private canModify(doc: Document) {
    return (
      this.props.isEditable &&
      !doc.writePending &&
      !doc.isJSONEditing &&
      !doc.markedForDeletion
    );
  }

  canEdit = (address: Address) => {
    const doc = this.docs.get(address.uuid);
    const column = this.byId.get(address.columnId);
    return (
      !!doc &&
      !!column &&
      this.canModify(doc) &&
      this.modes.get(address.uuid) !== 'deleting' &&
      (column.kind === 'field' || column.kind === 'placeholder') &&
      hasCell(doc, column) &&
      !this.value(address)?.isRemoved()
    );
  };

  private editing(address: Address) {
    const current = this.session;
    return current &&
      current.address.uuid === address.uuid &&
      current.address.columnId === address.columnId
      ? current
      : undefined;
  }

  begin = (address: Address) => {
    if (this.editing(address) || !this.canEdit(address)) return;
    this.finish();
    const { uuid, columnId } = address;
    const doc = this.docs.get(uuid);
    const column = this.byId.get(columnId);
    if (!doc || !column || !this.canEdit(address)) return;
    const parent = getParent(doc, this.path, this.parent);
    if (!parent) return;
    this.openFooter(uuid, 'editing');
    let element = this.value(address);
    const wasEmpty = !element;
    if (!element) {
      const type =
        column.type && column.type !== 'Mixed' ? column.type : 'String';
      const pending = column.kind === 'placeholder' && this.parent === 'Object';
      element = parent.insertEnd(
        pending ? '' : String(column.key),
        getDefaultValueForType(type),
        pending
      );
    }
    const display = getDisplayType(element, this.encoding);
    const editor = new (getEditorByType(display))(element, display);
    this.session = {
      address,
      field: column,
      element,
      editor,
      oldType: element.currentType,
      wasEmpty,
      fieldName: '',
      changed: false,
    };
    editor.start();
    this.publish({ active: address, request: null });
  };

  editor = (address: Address) => {
    const session = this.editing(address);
    if (session)
      return {
        value: session.editor.value(),
        fieldName: session.fieldName,
        wasEmpty: session.wasEmpty,
      };
  };

  private refreshEditor() {
    this.publish({ editorRevision: (this.snapshot.editorRevision ?? 0) + 1 });
  }

  change = (address: Address, value: string, paste: boolean) => {
    const session = this.editing(address);
    if (
      !session ||
      !this.canEdit(address) ||
      !session.element.isValueEditable()
    )
      return;
    const before = this.snapshot.editorRevision;
    session.changed = true;
    if (paste) {
      try {
        session.editor.paste(value);
      } catch {
        session.editor.edit(value);
      }
    } else session.editor.edit(value);
    // Some typed editors buffer input without emitting a document event.
    if (this.snapshot.editorRevision === before) this.refreshEditor();
  };

  rename = (address: Address, name: string) => {
    const session = this.editing(address);
    if (
      !session ||
      !this.canEdit(address) ||
      session.field.kind !== 'placeholder' ||
      this.parent !== 'Object'
    )
      return;
    session.fieldName = name;
    this.refreshEditor();
  };

  private promote(session: Session) {
    const { field: column, fieldName, element, address } = session;
    const key = this.parent === 'Object' ? fieldName : column.key;
    if (
      key === '' ||
      (this.parent === 'Object' && element.isDuplicateKey(key))
    ) {
      element.revert();
      this.scan();
      this.reset();
      return;
    }
    if (this.parent === 'Object') {
      delete element.placeholder;
      element.rename(key);
      this.scan();
      this.reset();
      const promoted = field(this.path, this.parent, key, element.currentType);
      this.request(address.uuid, promoted, false);
      return promoted;
    }
    const next = field(this.path, this.parent, key, element.currentType);
    this.dataFields = this.dataFields.map((f) =>
      f.id === column.id ? next : f
    );
    this.order();
    this.request(address.uuid, next, false);
    return next;
  }

  finish = () => {
    const session = this.session;
    if (!session) return;
    // Completing typed values emits synchronous document events.
    this.session = undefined;
    const {
      element,
      address,
      oldType,
      wasEmpty,
      changed,
      field: column,
    } = session;
    const { uuid } = address;
    this.publish({ active: null });
    if (
      !element.parent ||
      !this.canEdit(address) ||
      this.value(address) !== element
    )
      return;
    session.editor.complete();
    if (element.currentType !== oldType) {
      for (const child of element.elements ?? []) {
        if (child.placeholder) child.revert();
      }
    }
    if (column.kind === 'placeholder' && this.parent === 'Object') {
      if (!this.promote(session)) return;
    } else if (wasEmpty && !changed && oldType === element.currentType) {
      element.revert();
      return;
    } else if (column.kind === 'placeholder') {
      this.promote(session);
    }
    const key = String(element.currentKey);
    if (element.isAdded())
      dispatch(this.props.elementAdded, key, element.currentType, uuid);
    else if (element.currentType !== oldType)
      dispatch(this.props.elementTypeChanged, key, element.currentType, uuid);
    this.refresh(uuid);
  };

  remove = (address: Address) => {
    const session = this.editing(address);
    if (
      !session ||
      !this.canEdit(address) ||
      session.wasEmpty ||
      !session.element.isRemovable() ||
      (!this.path.length && session.field.key === '_id')
    )
      return;
    if (session.field.kind === 'placeholder') {
      session.fieldName = '';
      this.finish();
      return;
    }
    this.finish();
    const element = this.value(address);
    if (!element) return;
    const key = String(element.currentKey);
    if (element.isAdded())
      dispatch(
        this.props.elementRemoved,
        key,
        address.uuid,
        this.parent === 'Array'
      );
    else dispatch(this.props.elementMarkRemoved, key, address.uuid);
    element.remove();
    if (this.parent === 'Array' && !element.isAdded())
      element.currentKey = session.field.key;
  };

  undo = (address: Address) => {
    const doc = this.docs.get(address.uuid);
    if (
      !doc ||
      !this.canModify(doc) ||
      this.modes.get(address.uuid) === 'deleting' ||
      this.byId.get(address.columnId)?.kind !== 'field'
    )
      return;
    this.finish();
    const element = this.value(address);
    if (!element) return;
    const key = String(element.currentKey);
    if (element.isAdded())
      dispatch(
        this.props.elementRemoved,
        key,
        address.uuid,
        this.parent === 'Array'
      );
    else if (element.isRemoved())
      dispatch(this.props.elementAdded, key, element.type, address.uuid);
    else
      dispatch(this.props.elementTypeChanged, key, element.type, address.uuid);
    element.revert();
    // Hadron reverts to the original array index, which may have shifted.
    if (this.parent === 'Array' && !element.isAdded())
      element.currentKey = Number(key);
  };

  expand = (address: Address) => {
    const session = this.editing(address);
    if (session) session.changed = true;
    this.finish();
    const doc = this.docs.get(address.uuid);
    const element = this.value(address);
    if (
      doc &&
      element &&
      !element.isRemoved() &&
      (element.currentType === 'Object' || element.currentType === 'Array')
    )
      this.props.drillDown(doc, element);
  };

  add = (address: Address, child: boolean) => {
    if (!this.canEdit(address)) return;
    const session = this.editing(address);
    if (child && session) session.changed = true;
    this.finish();
    const doc = this.docs.get(address.uuid);
    const column = this.byId.get(address.columnId);
    if (!doc || !column) return;
    const element = this.value(address);
    const parent = child ? element : getParent(doc, this.path, this.parent);
    if (
      !parent ||
      (child &&
        (!element?.isValueEditable() ||
          (element.currentType !== 'Object' &&
            element.currentType !== 'Array')))
    )
      return;
    this.openFooter(doc.uuid, 'editing');
    const rowIndex = Array.from(this.docs.keys()).indexOf(doc.uuid);
    const isArray = parent.currentType === 'Array';
    const added =
      !child && element
        ? parent.insertAfter(element, '', '', !isArray)
        : parent.insertEnd('', '', !isArray);
    if (!added) return;
    if (child && element) {
      this.props.drillDown(doc, element, { colId: added.currentKey, rowIndex });
      return;
    }
    const colId = isArray ? String(added.currentKey) : '$new';
    const last = parent.elements?.lastElement?.currentKey;
    const editOnly = isArray && this.dataFields.some((f) => f.key === last);
    dispatch(
      this.props.addColumn,
      colId,
      String(column.key),
      rowIndex,
      [...this.path],
      isArray,
      editOnly,
      doc.uuid
    );
  };

  rowActions = (
    uuid: string
  ): ReturnType<DocumentTableCommands['rowActions']> => {
    const doc = this.docs.get(uuid);
    if (!doc || !this.canModify(doc) || this.modes.has(uuid)) return null;
    return this.path.length ? 'edit' : 'all';
  };

  openFooter = (uuid: string, mode: Mode) => {
    const doc = this.docs.get(uuid);
    const allowed = this.rowActions(uuid);
    if (
      !doc ||
      !allowed ||
      (mode === 'deleting' && (allowed !== 'all' || doc.editing))
    )
      return;
    this.finish();
    this.props.onDraftStart?.();
    this.modes.set(uuid, mode);
    if (mode === 'editing') doc.startEditing();
    else doc.markForDeletion();
    this.rows();
  };

  closeFooter = (uuid: string) => {
    const doc = this.docs.get(uuid);
    const mode = this.modes.get(uuid);
    if (!doc || !mode || doc.writePending || doc.isJSONEditing) return;
    this.finish();
    this.modes.delete(uuid);
    if (mode === 'editing') {
      doc.cancel();
      if (getParent(doc, this.path, this.parent)) {
        this.replace(uuid, doc);
        this.scan();
        this.reset();
      }
    } else {
      doc.finishDeletion();
    }
    if (this.snapshot.request?.target.uuid === uuid)
      this.publish({ request: null });
    this.rows();
  };

  update = (uuid: string, force: boolean) => {
    const doc = this.docs.get(uuid);
    if (!doc || this.modes.get(uuid) !== 'editing' || !this.canModify(doc))
      return;
    this.finish();
    if (force) void this.props.updateDocument(doc, true);
    else void this.props.updateDocument(doc);
  };

  delete = (uuid: string) => {
    const doc = this.docs.get(uuid);
    if (
      !doc ||
      doc.writePending ||
      !doc.markedForDeletion ||
      this.modes.get(uuid) !== 'deleting' ||
      !this.props.isEditable
    )
      return;
    this.finish();
    void this.props.removeDocument(doc);
  };

  copy = (uuid: string) => {
    const doc = this.docs.get(uuid);
    if (doc && this.rowActions(uuid) === 'all') this.props.copyToClipboard(doc);
  };

  clone = (uuid: string) => {
    const doc = this.docs.get(uuid);
    if (doc && this.rowActions(uuid) === 'all')
      void this.props.openInsertDocumentDialog?.(
        doc.generateObject({ excludeInternalFields: true }),
        true
      );
  };
}

export function useDocumentTable(
  props: DocumentTableViewProps
): DocumentTableModel {
  const { legacyUUIDDisplayEncoding } = DocumentList.useBSONDisplayOptions();
  const [commands] = useState(
    () => new DocumentTable(props, legacyUUIDDisplayEncoding)
  );
  const snapshot = useSyncExternalStore(
    commands.subscribe,
    commands.getSnapshot
  );
  useLayoutEffect(commands.connect, [commands]);
  useLayoutEffect(() => {
    commands.sync(props, legacyUUIDDisplayEncoding);
  }, [commands, props, legacyUUIDDisplayEncoding]);
  return { snapshot, commands };
}
