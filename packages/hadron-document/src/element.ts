'use strict';

import EventEmitter from 'eventemitter3';
import { isPlainObject, isArray, isEqual, isString } from 'lodash';
import TypeChecker, {
  convertBinaryUUID,
  getBsonType,
  isUUIDType,
} from '@mongodb-js/hadron-type-checker';
import { Binary, UUID } from 'bson';
import { toJSString } from '@mongodb-js/shell-bson-parser';
import type { TypeCastTypes } from '@mongodb-js/hadron-type-checker';
import type { ObjectId } from 'bson';
import type { ObjectGeneratorOptions } from './object-generator';
import ObjectGenerator from './object-generator';
import DateEditor from './editor/date';
import { ElementEvents, type ElementEventsType } from './element-events';
import type { Document } from './document';
import type {
  BSONArray,
  BSONObject,
  BSONValue,
  HadronShellSyntaxOptions,
} from './utils';
import { getDefaultValueForType } from './utils';
import { DocumentEvents, type DocumentEventsType } from './document-events';

export const DATE_FORMAT = 'YYYY-MM-DD HH:mm:ss.SSS';

export { ElementEvents, type ElementEventsType };

/**
 * Id field constant.
 */
const ID = '_id';

// Only has to be unique within the window. A real UUID is a chain of joined
// strings that takes more memory than the rest of a small field.
let lastElementId = 0;

/**
 * Is this the path to a field that is used internally by the
 * MongoDB driver or server and not for user consumption?
 */
export function isInternalFieldPath(path: string | number): boolean {
  return typeof path === 'string' && /^__safeContent__($|\.)/.test(path);
}

/**
 * Types that are not editable.
 */
const UNEDITABLE_TYPES = [
  'Binary',
  'Code',
  'MinKey',
  'MaxKey',
  'Timestamp',
  'BSONRegExp',
  'Undefined',
  'Null',
  'DBRef',
];

/**
 * Type guard to check if a value is a BSON Binary.
 */
function isBinary(value: unknown): value is Binary {
  return getBsonType(value) === 'Binary';
}

export const DEFAULT_VISIBLE_ELEMENTS = 25;
export function isValueExpandable(
  value: unknown
): value is BSONObject | BSONArray {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (isArray(value)) {
    return true;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === null || prototype === Object.prototype) {
    return !(Symbol.toStringTag in value);
  }
  // `isPlainObject` creates the source text of the whole class to compare it
  return (
    !('_bsontype' in value || value instanceof Date) && isPlainObject(value)
  );
}

const DECRYPTED_KEYS = Symbol.for('@@mdb.decryptedKeys');

function hasDecryptedKeys(value: BSONObject | BSONArray): boolean {
  const decryptedKeys: unknown = Reflect.get(value, DECRYPTED_KEYS);
  if (isArray(decryptedKeys) && decryptedKeys.length > 0) {
    return true;
  }
  return Object.values(value).some(
    (child) => isValueExpandable(child) && hasDecryptedKeys(child)
  );
}

/**
 * Whether the values can be read from the source itself instead of from
 * `copyUntouchedSource()`, because the copy would have the same content
 */
export function hasSameContentAsCopy(source: BSONObject | BSONArray): boolean {
  if (isArray(source)) {
    for (let i = 0; i < source.length; i++) {
      if (!(i in source) || !isSameInCopy(source[i])) {
        return false;
      }
    }
    return true;
  }
  return Object.keys(source).every((key) => isSameInCopy(source[key]));
}

function isSameInCopy(value: unknown): boolean {
  return (
    typeof value !== 'number' &&
    (!isValueExpandable(value) || hasSameContentAsCopy(value))
  );
}

export function countUUIDs(value: BSONObject | BSONArray): {
  subtype4Count: number;
  subtype3Count: number;
} {
  let subtype4Count = 0;
  let subtype3Count = 0;
  for (const child of Object.values(value)) {
    if (isValueExpandable(child)) {
      const counts = countUUIDs(child);
      subtype4Count += counts.subtype4Count;
      subtype3Count += counts.subtype3Count;
    } else if (TypeChecker.type(child) === 'Binary' && isBinary(child)) {
      if (child.sub_type === 4) subtype4Count++;
      if (child.sub_type === 3) subtype3Count++;
    }
  }
  return { subtype4Count, subtype3Count };
}

/**
 * Returns what `generateObject` would return for a list of elements that were
 * never created, without creating them: the elements of one big document take
 * about 1 MB and stay in memory as long as the document.
 */
export function copyUntouchedSource(source: BSONObject): BSONObject;
export function copyUntouchedSource(
  source: BSONObject | BSONArray
): BSONObject | BSONArray;
export function copyUntouchedSource(
  source: BSONObject | BSONArray
): BSONObject | BSONArray {
  const copyValue = (value: unknown): unknown => {
    if (typeof value === 'number') {
      return TypeChecker.cast(value, TypeChecker.type(value));
    }
    return isValueExpandable(value) ? copyUntouchedSource(value) : value;
  };
  const decryptedKeys: unknown = Reflect.get(source, DECRYPTED_KEYS);
  let copy: BSONObject | BSONArray;
  if (isArray(source)) {
    copy = Object.values(source).map(copyValue);
  } else {
    const object: BSONObject = Object.create(null);
    for (const [key, value] of Object.entries(source)) {
      object[key] = copyValue(value);
    }
    copy = object;
  }
  if (isArray(decryptedKeys)) {
    const keys = decryptedKeys.map(String);
    const copiedKeys = Object.keys(source).filter((key) => keys.includes(key));
    if (copiedKeys.length > 0) {
      Object.defineProperty(copy, DECRYPTED_KEYS, {
        value: copiedKeys,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
  return copy;
}

/**
 * Represents an element in a document.
 */
export class Element extends EventEmitter {
  uuid: string;
  key: string | number;
  currentKey: string | number;
  value: BSONValue;
  currentValue: BSONValue;
  added: boolean;
  declare placeholder?: true;
  removed: boolean;
  elements?: ElementList;
  // With Arrays and Objects we store the value in the
  // `elements` instead of currentValue. We use `originalExpandableValue`
  // to store the original value that was passed in. This is necessary
  // to be able to revert to the original value when the user cancels
  // any changes.
  originalExpandableValue?: BSONObject | BSONArray;
  parent: Element | Document | null;
  type: TypeCastTypes;
  currentType: TypeCastTypes;
  level: number;
  currentTypeValid?: boolean;
  invalidTypeMessage?: string;
  decrypted: boolean;
  expanded = false;
  maxVisibleElementsCount = DEFAULT_VISIBLE_ELEMENTS;

  /**
   * Cancel any modifications to the element.
   */
  cancel(): void {
    if (this.elements && !this.elements.untouchedSource) {
      // Cancel will remove elements from iterator, clone it before iterating
      // otherwise we will skip items
      for (const element of Array.from(this.elements)) {
        element.cancel();
      }
    }
    if (this.isModified()) {
      this.revert();
    }
  }

  /**
   * Create the element.
   *
   * @param key - The key.
   * @param value - The value.
   * @param parent - The parent element.
   * @param added - Is the element a new 'addition'?
   */
  constructor(
    key: string | number,
    value: BSONValue | number,
    parent: Element | Document | null = null,
    added = false
  ) {
    super();
    this.uuid = String(++lastElementId);
    this.key = key;
    this.currentKey = key;
    this.parent = parent;
    this.added = added;
    this.removed = false;
    this.type = TypeChecker.type(value);
    this.currentType = this.type;
    this.level = this._getLevel();
    // No Valid event here: listeners check the whole document, and a new element
    // cannot have been invalid before
    this.currentTypeValid = true;
    this.invalidTypeMessage = undefined;

    // Make sure that all values that element will hold onto will be explicit
    // bson types: convert JavaScript numbers to either Int32 or Double
    if (typeof value === 'number') {
      value = TypeChecker.cast(value, TypeChecker.type(value));
    }

    if (isValueExpandable(value)) {
      // NB: Important to set `originalExpandableValue` first as element
      // generation will depend on it
      this.originalExpandableValue = value;
      this.elements = this._generateElements(value);
    } else {
      this.value = value;
      this.currentValue = value;
    }

    // The AutoEncrypter marks decrypted entries in a document
    // for us with a special symbol. We opt into this behavior
    // in the devtools-connect package.
    let parentValue;
    if (this.parent) {
      parentValue = this.parent.isRoot()
        ? this.parent.doc
        : this.parent.originalExpandableValue;
    }
    const parentDecryptedKeys =
      parentValue && (parentValue as any)[Symbol.for('@@mdb.decryptedKeys')];

    this.decrypted = (parentDecryptedKeys || [])
      .map(String)
      .includes(String(key));
  }

  get nextElement(): Element | undefined {
    return this.parent?.elements?.findNext(this);
  }

  get previousElement(): Element | undefined {
    return this.parent?.elements?.findPrevious(this);
  }

  _getLevel(): number {
    let level = -1;
    let parent = this.parent;
    while (parent) {
      level++;
      parent = (parent as Element).parent;
    }
    return level;
  }

  /**
   * Edit the element.
   *
   * @param value - The new value.
   */
  edit(value: BSONValue): void {
    if (this.getRoot()?.writePending) return;
    this.currentType = TypeChecker.type(value);
    if (isValueExpandable(value) && !isValueExpandable(this.currentValue)) {
      this.currentValue = null;
      this.elements = this._generateElements(value);
    } else if (!isValueExpandable(value) && this.elements) {
      this.currentValue = value;
      this.elements = undefined;
    } else {
      // if they are both integer types and equal if made the previous type, don't update.
      this.currentValue = value;
    }
    this.setValid();
    this._bubbleUp(ElementEvents.Edited, this);
  }

  preserveType(otherElement: Element): void {
    switch (this.currentType) {
      case 'Object': {
        if (!this.elements) {
          return;
        }
        for (const child of this.elements) {
          const otherChild = otherElement.get(child.currentKey);
          if (!otherChild) {
            continue;
          }
          child.preserveType(otherChild);
        }
        break;
      }
      case 'Int32': {
        const otherType = otherElement.currentType;
        if (otherType === 'Double') {
          this.changeType('Double');
        }
        if (otherType === 'Int64') {
          this.changeType('Int64');
        }
        break;
      }
      default:
        // NOTE: Purposefully leaving Array elements alone because deciding
        // whether to turn on Int32 into a Double or Int64 or not is complex and
        // error-prone. Also leaving every other type alone.
        break;
    }
  }

  /**
   * Adjust this element's type based on the collection's existing schema.
   * Only converts Int32 → Double or Int32 → Int64 when the schema indicates
   * the field should be one of those types. This prevents unintended type
   * narrowing when inserting new documents (e.g. 5.0 becoming Int32 when
   * the field is typically Double).
   *
   * @param schemaFields - A map of dotted field paths to objects containing
   *   a `type` property with their schema type(s). Type values use
   *   mongodb-schema naming: 'Double', 'Int32', 'Long'.
   * @param parentPath - The dotted path prefix for nested elements.
   */
  preserveTypeFromSchema(
    schemaFields: Readonly<Record<string, { type: string | string[] }>>,
    parentPath: string,
    input?: { value: unknown }
  ): void {
    const fieldPath = parentPath
      ? `${parentPath}.${String(this.currentKey)}`
      : String(this.currentKey);

    if (this.currentType === 'Object' && this.elements) {
      for (const child of this.elements) {
        child.preserveTypeFromSchema(
          schemaFields,
          fieldPath,
          input
            ? {
                value:
                  isValueExpandable(input.value) && !isArray(input.value)
                    ? input.value[child.currentKey]
                    : undefined,
              }
            : undefined
        );
      }
      return;
    }

    // NOTE: Purposefully leaving Array elements alone because deciding
    // whether to turn an Int32 into a Double or Int64 or not is complex
    // and error-prone. Also leaving every other non-Int32 type alone.
    if (
      this.currentType !== 'Int32' ||
      (input && typeof input.value !== 'number')
    ) {
      return;
    }

    const schemaType = schemaFields[fieldPath]?.type;
    if (!schemaType) {
      return;
    }

    const types = Array.isArray(schemaType) ? schemaType : [schemaType];

    // Prefer Double over Long/Int64 when both are present in the schema,
    // since Double is the more common floating-point representation.
    if (types.includes('Double')) {
      this.changeType('Double');
    } else if (types.includes('Long') || types.includes('Int64')) {
      this.changeType('Int64');
    }
  }

  changeType(newType: TypeCastTypes): void {
    if (this.getRoot()?.writePending) return;
    if (newType === 'Object') {
      this._convertToEmptyObject();
    } else if (newType === 'Array') {
      this._convertToEmptyArray();
    } else {
      try {
        if (newType === 'Date') {
          // Use the current date for:
          // 1. Empty values (null, undefined, empty string, Object/Array)
          //  For Array/Object, the value is stored in elements and this.currentValue is falsy.
          // 2. Boolean values (true, false).
          const newValue =
            !this.currentValue || this.currentType === 'Boolean'
              ? new Date()
              : this.generateObject();
          const editor = new DateEditor(this);
          editor.edit(newValue);
          editor.complete();
        } else if (
          isUUIDType(newType) &&
          isUUIDType(this.currentType) &&
          isBinary(this.currentValue)
        ) {
          // Special handling for converting between UUID types
          // We need to use the source type to properly decode the binary
          const convertedBinary = convertBinaryUUID(
            this.currentValue,
            this.currentType,
            newType
          );
          this.edit(convertedBinary);
          this.currentType = newType;
          this._bubbleUp(ElementEvents.Edited, this);
        } else {
          this.edit(TypeChecker.cast(this.generateObject(), newType));
          // For UUID types, explicitly set the currentType since TypeChecker.type()
          // may not return the specific UUID type for legacy UUIDs (subtype 3)
          if (isUUIDType(newType)) {
            this.currentType = newType;
            // Fire another event to notify the UI of the type change
            this._bubbleUp(ElementEvents.Edited, this);
          }
        }
      } catch (e: unknown) {
        this.setInvalid(this.currentValue, newType, (e as Error).message);
      }
    }
  }

  getRoot(): Document {
    let parent = this.parent;
    while ((parent as Element)?.parent) {
      parent = (parent as Element).parent;
    }
    return parent as Document;
  }

  /**
   * Get an element by its key.
   *
   * @param key - The key name.
   *
   * @returns The element.
   */
  get(key: string | number): Element | undefined {
    return this.elements?.get(key);
  }

  /**
   * Get an element by its index.
   *
   * @param i - The index.
   *
   * @returns The element.
   */
  at(i: number): Element | undefined {
    return this.elements?.at(i);
  }

  /**
   * Rename the element. Update the parent's mapping if available.
   *
   * @param key - The new key.
   */
  rename(key: string | number): void {
    if (this.getRoot()?.writePending) return;
    this.currentKey = key;
    this._bubbleUp(ElementEvents.Edited, this);
  }

  /**
   * Generate the javascript object for this element.
   *
   * @returns The javascript object.
   */
  generateObject(options?: ObjectGeneratorOptions): BSONValue {
    const untouched = this.elements?.untouchedSource;
    if (untouched && !options?.excludeInternalFields) {
      return copyUntouchedSource(untouched);
    }
    if (this.currentType === 'Array') {
      return ObjectGenerator.generateArray(this.elements!, options);
    }
    if (this.currentType === 'Object') {
      return ObjectGenerator.generate(this.elements!, options);
    }
    return this.currentValue;
  }

  /**
   * Generate the javascript object representing the original values
   * for this element (pre-element removal, renaming, editing).
   *
   * @returns The javascript object.
   */
  generateOriginalObject(options?: ObjectGeneratorOptions): BSONValue {
    if (this.type === 'Array') {
      const originalElements = this._generateElements(
        this.originalExpandableValue as BSONArray
      );
      return ObjectGenerator.generateOriginalArray(originalElements, options);
    }
    if (this.type === 'Object') {
      const originalElements = this._generateElements(
        this.originalExpandableValue as BSONObject
      );
      return ObjectGenerator.generateOriginal(originalElements, options);
    }

    return this.value;
  }

  /**
   * Generate the Shell Syntax string representation of this element.
   *
   * @returns The Shell Syntax string.
   */
  toShellSyntax(
    source: 'original' | 'current' = 'current',
    options: HadronShellSyntaxOptions = {}
  ): string {
    const generated =
      source === 'original'
        ? this.generateOriginalObject()
        : this.generateObject();
    return toJSString(generated, options.indent) || '{}';
  }

  /**
   * Insert an element after the provided element. If this element is an array,
   * then ignore the key specified by the caller and use the correct index.
   * Update the keys of the rest of the elements in the LinkedList.
   *
   * @param element - The element to insert after.
   * @param key - The key.
   * @param value - The value.
   *
   * @returns The new element.
   */
  insertAfter(
    element: Element,
    key: string | number,
    value: BSONValue,
    placeholder = false
  ): Element {
    if (!this.elements) {
      throw new Error('Cannot insert values on non-array/non-object elements');
    }
    const newElement = this.elements.insertAfter(
      element,
      key,
      value,
      true,
      placeholder
    );
    newElement!._bubbleUp(ElementEvents.Added, newElement, this);
    if (
      newElement &&
      this.elements.at(this.maxVisibleElementsCount - 1) === element
    ) {
      this.maxVisibleElementsCount++;
    }
    this.emitVisibleElementsChanged();
    return newElement!;
  }

  /**
   * Add a new element to this element.
   *
   * @param| Number} key - The element key.
   * @param value - The value.
   *
   * @returns The new element.
   */
  insertEnd(
    key: string | number,
    value: BSONValue,
    placeholder = false
  ): Element {
    if (!this.elements) {
      throw new Error('Cannot insert values on non-array/non-object elements');
    }
    const newElement = this.elements.insertEnd(key, value, true, placeholder);
    this._bubbleUp(ElementEvents.Added, newElement);
    this.emitVisibleElementsChanged();
    return newElement;
  }

  /**
   * Insert a placeholder element at the end of the element.
   *
   * @returns The placeholder element.
   */
  insertPlaceholder(): Element {
    // When adding a placeholder value to an array we default to the type
    // of the last value currently in the array. Otherwise empty string.
    const placeholderValue: BSONValue =
      this.currentType === 'Array' && this.elements?.lastElement
        ? getDefaultValueForType(this.elements?.lastElement.currentType)
        : '';

    return this.insertEnd('', placeholderValue, true);
  }

  insertSiblingPlaceholder(): Element {
    // When adding a sibling placeholder value to an array we default the
    // new values' type to the preceding element's type to hopefully make
    // it so folks don't have to change the type later. Otherwise empty string.
    const placeholderValue: BSONValue =
      this.parent?.currentType === 'Array'
        ? getDefaultValueForType(this.currentType)
        : '';
    return this.parent!.insertAfter(this, '', placeholderValue, true)!;
  }

  /**
   * Is the element a newly added element
   *
   * @returns If the element is newly added.
   */
  isAdded(): boolean {
    return this.added || !!this.parent?.isAdded();
  }

  /**
   * Is the element blank?
   *
   * @returns If the element is blank.
   */
  isBlank(): boolean {
    return this.isUnfilledPlaceholder() && this.currentValue === '';
  }

  isUnfilledPlaceholder(): boolean {
    return this.placeholder === true && this.currentKey === '';
  }

  /**
   * Does the element have a valid value for the current type?
   *
   * @returns If the value is valid.
   */
  isCurrentTypeValid(): boolean {
    return !!this.currentTypeValid;
  }

  /**
   * Set the element as valid.
   */
  setValid(): void {
    if (this.getRoot()?.writePending) return;
    this.currentTypeValid = true;
    this.invalidTypeMessage = undefined;
    this._bubbleUp(ElementEvents.Valid, this);
  }

  /**
   * Set the element as invalid.
   *
   * @param value - The value.
   * @param newType - The new type.
   * @param message - The error message.
   */
  setInvalid(value: BSONValue, newType: TypeCastTypes, message: string): void {
    if (this.getRoot()?.writePending) return;
    this.currentValue = value;
    this.currentType = newType;
    this.currentTypeValid = false;
    this.invalidTypeMessage = message;
    this._bubbleUp(ElementEvents.Invalid, this);
  }

  /**
   * Determine if the key is a duplicate.
   *
   * @param value - The value to check.
   *
   * @returns If the key is a duplicate.
   */
  isDuplicateKey(value: string | number): boolean {
    if (value === '' && this.placeholder) {
      return false;
    }
    return (
      this.parent?.elements?.some((element) => {
        return (
          element.currentKey === value &&
          element !== this &&
          !element.isUnfilledPlaceholder()
        );
      }) ?? false
    );
  }

  /**
   * Determine if the element is edited - returns true if
   * the key or value changed. Does not count array values whose keys have
   * changed as edited.
   *
   * @returns If the element is edited.
   */
  isEdited(): boolean {
    return (
      (this.isRenamed() ||
        !this._valuesEqual() ||
        this.type !== this.currentType) &&
      !this.isAdded()
    );
  }

  /**
   * Check for value equality.

   * @returns If the value is equal.
   */
  _valuesEqual(): boolean {
    if (this.currentType === 'Date' && isString(this.currentValue)) {
      return isEqual(this.value, new Date(this.currentValue));
    } else if (this.currentType === 'ObjectId' && isString(this.currentValue)) {
      return this._isObjectIdEqual();
    }
    return isEqual(this.value, this.currentValue);
  }

  _isObjectIdEqual(): boolean {
    try {
      return (this.value as ObjectId).toHexString() === this.currentValue;
    } catch {
      return false;
    }
  }

  _isExpandable(): boolean {
    return this.currentType === 'Array' || this.currentType === 'Object';
  }

  /**
   * Is the element the last in the elements.
   *
   * @returns If the element is last.
   */
  isLast(): boolean {
    return this.parent?.elements?.lastElement === this;
  }

  /**
   * Determine if the element was explicitly renamed by the user.
   *
   * @returns If the element was explicitly renamed by the user.
   */
  isRenamed(): boolean {
    if (
      !this.parent ||
      this.parent.isRoot() ||
      this.parent.currentType === 'Object'
    ) {
      return this.key !== this.currentKey;
    }
    return false;
  }

  /**
   * Determine if the element was renamed, potentially as part
   * of moving array elements.
   *
   * @returns If the element was renamed, explicitly or implicitly.
   */
  hasChangedKey(): boolean {
    return this.key !== this.currentKey;
  }

  /**
   * Can changes to the element be reverted?
   *
   * @returns If the element can be reverted.
   */
  isRevertable(): boolean {
    return this.isEdited() || this.isRemoved();
  }

  /**
   * Can the element be removed?
   *
   * @returns If the element can be removed.
   */
  isRemovable(): boolean {
    return !this.parent!.isRemoved();
  }

  /**
   * Can no action be taken on the element
   *
   * @returns If no action can be taken.
   */
  isNotActionable(): boolean {
    return (
      ((this.key === ID || this.isInternalField()) && !this.isAdded()) ||
      !this.isRemovable()
    );
  }

  /**
   * Determine if the value has been decrypted via CSFLE.
   *
   * Warning: This does *not* apply to the children of decrypted elements!
   * This only returns true for the exact field that was decrypted.
   *
   * a: Object
   *  \-- b: Object <- decrypted
   *      \-- c: number
   *
   * a.isValueDecrypted() === false
   * a.get('b')?.isValueDecrypted() === true
   * a.get('b')?.get('c')?.isValueDecrypted() === true
   *
   * @returns If the value was encrypted on the server and is now decrypted.
   */
  isValueDecrypted(): boolean {
    return this.decrypted;
  }

  /**
   * Detemine if this value or any of its children were marked
   * as having been decrypted with CSFLE.
   *
   * Warning: This does *not* apply to the children of decrypted elements!
   * This only returns true for the exact field that was decrypted
   * and its parents.
   *
   * a: Object
   *  \-- b: Object <- decrypted
   *      \-- c: number
   *
   * a.containsDecryptedChildren() === true
   * a.get('b')?.containsDecryptedChildren() === true
   * a.get('b')?.get('c')?.containsDecryptedChildren() === false
   *
   * @returns If any child of this element has been decrypted directly.
   */
  containsDecryptedChildren(): boolean {
    if (this.isValueDecrypted()) {
      return true;
    }
    if (this.elements?.untouchedSource) {
      return this.elements.sourceHasDecryptedKeys;
    }
    for (const element of this.elements || []) {
      if (element.containsDecryptedChildren()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Determine if the value is editable.
   *
   * @returns If the value is editable.
   */
  isValueEditable(): boolean {
    // UUID types are editable even though Binary is in UNEDITABLE_TYPES
    const isCurrentTypeUUID = isUUIDType(this.currentType);
    // Also check for Binary values that are actually UUIDs (subtype 3 or 4)
    // This handles the case where currentType is 'Binary' but it's actually a UUID
    const isBinaryUUIDValue =
      this.currentType === 'Binary' &&
      isBinary(this.currentValue) &&
      (this.currentValue.sub_type === Binary.SUBTYPE_UUID ||
        (this.currentValue.sub_type === Binary.SUBTYPE_UUID_OLD &&
          this.currentValue.buffer.length === 16));
    return (
      this._isKeyLegallyEditable() &&
      (isCurrentTypeUUID ||
        isBinaryUUIDValue ||
        !UNEDITABLE_TYPES.includes(this.currentType))
    );
  }

  /**
   * Determine if the key of the parent element is editable.
   *
   * @returns If the parent's key is editable.
   */
  isParentEditable(): boolean {
    if (this.parent && !this.parent.isRoot()) {
      return this.parent._isKeyLegallyEditable();
    }
    return true;
  }

  _isKeyLegallyEditable(): boolean {
    return (
      this.isParentEditable() &&
      (this.isAdded() ||
        ((this.currentKey !== ID || !this.parent?.isRoot()) &&
          !this.isInternalField()))
    );
  }

  /**
   * Determine if the key is editable.
   *
   * @returns If the key is editable.
   */
  isKeyEditable(): boolean {
    return this._isKeyLegallyEditable() && !this.containsDecryptedChildren();
  }

  /**
   * Is this a field that is used internally by the MongoDB driver or server
   * and not for user consumption?
   *
   * @returns
   */
  isInternalField(): boolean {
    if (!this.parent) {
      return false;
    }
    if (!this.parent.isRoot() && this.parent.isInternalField()) {
      return true;
    }
    if (this.parent.isRoot() && isInternalFieldPath(this.currentKey)) {
      return true;
    }
    return false;
  }

  /**
   * Determine if the element is modified at all.
   *
   * @returns If the element is modified.
   */
  isModified(): boolean {
    if (this.elements && !this.elements.untouchedSource) {
      for (const element of this.elements) {
        if (element.isModified()) {
          return true;
        }
      }
    }
    return this.isAdded() || this.isEdited() || this.isRemoved();
  }

  /**
   * Is the element flagged for removal?
   *
   * @returns If the element is flagged for removal.
   */
  isRemoved(): boolean {
    return this.removed;
  }

  /**
   * Are any immediate children of this element flagged for removal?
   *
   * @returns If any immediate children of this element are flagged for removal.
   */
  hasAnyRemovedChild(): boolean {
    if (this.elements && !this.elements.untouchedSource) {
      for (const element of this.elements) {
        if (element.isRemoved()) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Elements themselves are not the root.
   *
   * @returns Always false.
   */
  isRoot(): false {
    return false;
  }

  /**
   * Flag the element for removal.
   */
  remove(): void {
    if (this.getRoot()?.writePending) return;
    this.revert();
    this.removed = true;
    if (this.parent) {
      this._bubbleUp(ElementEvents.Removed, this, this.parent);
      this.emitVisibleElementsChanged(this.parent);
    }
  }

  /**
   * Revert the changes to the element.
   */
  revert(): void {
    if (this.getRoot()?.writePending) return;
    if (this.isAdded()) {
      this.parent?.elements?.remove(this);
      this._bubbleUp(ElementEvents.Removed, this, this.parent);
      if (this.parent) {
        this.emitVisibleElementsChanged(this.parent);
      }
      delete (this as any).parent;
    } else {
      if (this.originalExpandableValue) {
        this.elements = this._generateElements(this.originalExpandableValue);
        this.currentValue = undefined;
      } else {
        if (this.currentValue === null && this.value !== null) {
          delete this.elements;
        } else {
          this._removeAddedElements();
        }
        this.currentValue = this.value;
      }
      this.currentKey = this.key;
      this.currentType = this.type;
      this.removed = false;
    }
    this.setValid();
    this._bubbleUp(ElementEvents.Reverted, this);
  }

  /**
   * Expands the target element and optionally its children as well.
   * Document.expand is when we would want to expand the children otherwise we
   * will most expand the element itself.
   */
  expand(expandChildren = false): void {
    if (!this._isExpandable()) {
      return;
    }

    this.expanded = true;
    if (expandChildren && this.elements) {
      if (this.elements.untouchedSource) {
        this.elements.expandOnCreate = true;
      } else {
        for (const element of this.elements) {
          element.expand(expandChildren);
        }
      }
    }
    this.emit(ElementEvents.Expanded, this);
    this.emitVisibleElementsChanged();
  }

  /**
   * Collapses only the target element
   */
  collapse(): void {
    if (!this._isExpandable()) {
      return;
    }

    this.expanded = false;
    if (this.elements?.untouchedSource) {
      this.elements.expandOnCreate = false;
    } else if (this.elements) {
      for (const element of this.elements) {
        element.collapse();
      }
    }
    this.emit(ElementEvents.Collapsed, this);
    this.emitVisibleElementsChanged();
  }

  /**
   * Fire and bubble up the event.
   *
   * @param evt - The event.
   * @paramdata - Optional.
   */
  _bubbleUp(evt: ElementEventsType, ...data: BSONArray): void {
    this.emit(evt, ...data);
    const element = this.parent;
    if (element) {
      if (element.isRoot()) {
        element.emit(evt as DocumentEventsType, ...data);
      } else {
        element._bubbleUp(evt, ...data);
      }
    }
  }

  /**
   * Convert this element to an empty object.
   */
  _convertToEmptyObject(): void {
    this.edit({});
    this.insertPlaceholder();
  }

  /**
   * Convert to an empty array.
   */
  _convertToEmptyArray(): void {
    this.edit([]);
    this.insertPlaceholder();
  }

  /**
   * Is the element empty?
   *
   * @param element - The element to check.
   *
   * @returns If the element is empty.
   */
  _isElementEmpty(element: Element | undefined | null): boolean {
    return !!element && element.isAdded() && element.isBlank();
  }

  /**
   * Generates a sequence of child elements.
   *
   * @param object - The object to generate from.
   *
   * @returns The elements.
   */
  _generateElements(object: BSONObject | BSONArray): ElementList {
    return new ElementList(this, object);
  }

  /**
   * Removes the added elements from the element.
   */
  _removeAddedElements(): void {
    if (this.elements && !this.elements.untouchedSource) {
      for (const element of this.elements) {
        if (element.isAdded()) {
          this.elements.remove(element);
        }
      }
    }
  }

  getVisibleElements() {
    if (!this.elements || !this.expanded) {
      return [];
    }
    return this.elements.slice(0, this.maxVisibleElementsCount);
  }

  setMaxVisibleElementsCount(newCount: number) {
    if (!this._isExpandable()) {
      return;
    }
    this.maxVisibleElementsCount = newCount;
    this.emitVisibleElementsChanged();
  }

  getTotalVisibleElementsCount(): number {
    if (!this.elements || !this.expanded) {
      return 0;
    }
    return this.getVisibleElements().reduce(
      (totalVisibleChildElements, element) => {
        return (
          totalVisibleChildElements + 1 + element.getTotalVisibleElementsCount()
        );
      },
      0
    );
  }

  findUUIDs(): { subtype4Count: number; subtype3Count: number } {
    let subtype4Count = 0;
    let subtype3Count = 0;

    if (!this.elements) {
      return { subtype4Count, subtype3Count };
    }
    const untouched = this.elements.untouchedSource;
    if (untouched) {
      return countUUIDs(untouched);
    }
    for (const element of this.elements) {
      if (element.currentType === 'Binary') {
        if ((element.currentValue as Binary).sub_type === 4) {
          subtype4Count++;
        }
        if ((element.currentValue as Binary).sub_type === 3) {
          subtype3Count++;
        }
      } else if (
        element.currentType === 'Object' ||
        element.currentType === 'Array'
      ) {
        const { subtype3Count: sub3, subtype4Count: sub4 } =
          element.findUUIDs();
        subtype3Count += sub3;
        subtype4Count += sub4;
      }
    }

    return { subtype4Count, subtype3Count };
  }

  private emitVisibleElementsChanged(targetElement: Element | Document = this) {
    if (targetElement.isRoot()) {
      targetElement.emit(DocumentEvents.VisibleElementsChanged, targetElement);
    } else if (targetElement.expanded) {
      targetElement._bubbleUp(
        ElementEvents.VisibleElementsChanged,
        targetElement,
        targetElement.getRoot()
      );
    }
  }

  /**
   * @deprecated Use ElementEvents import instead
   */
  static get Events(): typeof ElementEvents {
    return ElementEvents;
  }
}

/**
 * Represents a doubly linked list.
 */
export class ElementList implements Iterable<Element> {
  private parent: Document | Element;
  // Creating an Element for every nested field of every loaded document is what
  // makes big documents expensive, and most of them are never expanded. The
  // children are only created when something actually needs them.
  private createdElements: Element[] | null = null;
  /** Whether children start expanded, with everything below them */
  expandOnCreate = false;
  private source: BSONObject | BSONArray;
  private readonly sourceIsArray: boolean;
  private readonly sourceIsCloned: boolean;
  constructor(
    parent: Document | Element,
    originalDoc: BSONObject | BSONArray | null | undefined
  ) {
    this.parent = parent;
    this.source = originalDoc ?? {};
    this.sourceIsArray = this.isArray();
    this.sourceIsCloned = parent.isRoot() ? parent.cloned : false;
  }

  private get elements(): Element[] {
    if (!this.createdElements) {
      const source = this.source;
      this.source = {};
      this.createdElements = Object.entries(source).map(([k, v]) => {
        return new Element(
          this.sourceIsArray ? parseInt(k, 10) : k,
          v as BSONValue,
          this.parent,
          this.sourceIsCloned
        );
      });
      if (this.expandOnCreate) {
        // Nothing can listen to these elements yet, so no events are needed
        for (const element of this.createdElements) {
          if (element.elements) {
            element.expanded = true;
            element.elements.expandOnCreate = true;
          }
        }
      }
    }
    return this.createdElements;
  }

  /**
   * The value the list was created from, as long as no child elements exist yet.
   * In that case nothing below it can be added, edited, removed or expanded.
   */
  get untouchedSource(): BSONObject | BSONArray | undefined {
    return this.createdElements || this.sourceIsCloned
      ? undefined
      : this.source;
  }

  private decryptedKeysInSource?: boolean;

  /** Every render of every field asks for this, and the source never changes */
  get sourceHasDecryptedKeys(): boolean {
    return (this.decryptedKeysInSource ??= hasDecryptedKeys(this.source));
  }

  private isArray(): boolean {
    return this.parent.currentType === 'Array';
  }

  get size(): number {
    if (!this.createdElements) {
      return Object.keys(this.source).length;
    }
    return this.elements.length;
  }

  /**
   * Number of fields in the object that the elements stand for. Two elements
   * can have the same key while one of them is being renamed
   */
  get keyCount(): number {
    if (!this.createdElements) {
      return this.size;
    }
    return new Set(this.createdElements.map((el) => String(el.currentKey)))
      .size;
  }

  at(index: number): Element | undefined {
    return this.elements[index];
  }

  slice(start: number, end: number): Element[] {
    return this.elements.slice(start, end);
  }

  get(key: string | number): Element | undefined {
    return this.elements.find((el) => {
      return el.currentKey === key;
    });
  }

  some(
    predicate: (value: Element, index: number, array: Element[]) => unknown
  ): boolean {
    return this.elements.some(predicate);
  }

  every(
    predicate: (value: Element, index: number, array: Element[]) => unknown
  ): boolean {
    return this.elements.every(predicate);
  }

  get firstElement(): Element | undefined {
    return this.elements[0];
  }

  get lastElement(): Element | undefined {
    return this.elements[this.elements.length - 1];
  }

  /**
   * Insert data after the provided element.
   *
   * @param afterElement - The element to insert after.
   * @param key - The element key.
   * @param value - The element value.
   * @param added - If the element is new.
   *
   * @returns The inserted element.
   */
  insertAfter(
    afterElement: Element,
    key: string | number,
    value: BSONValue,
    added = true,
    placeholder = false
  ): Element | undefined {
    let newElement;
    let newElementIdx = -1;
    for (const [idx, el] of this.elements.entries()) {
      if (afterElement === el) {
        newElementIdx = idx + 1;
        newElement = new Element(
          this.isArray() ? newElementIdx : key,
          value,
          this.parent,
          added
        );
        continue;
      }
      if (newElement && this.isArray()) {
        el.currentKey = idx + 1;
      }
    }
    if (newElement) {
      if (placeholder) {
        newElement.placeholder = true;
      }
      this.elements.splice(newElementIdx, 0, newElement);
    }
    return newElement;
  }

  /**
   * Insert data before the provided element.
   *
   * @param beforeElement - The element to insert before.
   * @param key - The element key.
   * @param value - The element value.
   * @param added - If the element is new.
   *
   * @returns The inserted element.
   */
  insertBefore(
    beforeElement: Element,
    key: string | number,
    value: BSONValue,
    added = true
  ): Element | undefined {
    let newElement;
    let newElementIdx = -1;
    for (const [idx, el] of this.elements.entries()) {
      if (beforeElement === el) {
        newElementIdx = idx;
        newElement = new Element(
          this.isArray() ? newElementIdx : key,
          value,
          this.parent,
          added
        );
      }
      if (newElement && this.isArray()) {
        el.currentKey = idx + 1;
      }
    }
    if (newElement) {
      this.elements.splice(newElementIdx, 0, newElement);
    }
    return newElement;
  }

  /**
   * Insert data at the beginning of the list.
   *
   * @param key - The element key.
   * @param value - The element value.
   * @param added - If the element is new.
   *
   * @returns The data element.
   */
  insertBeginning(
    key: string | number,
    value: BSONValue,
    added = true
  ): Element {
    const newElement = new Element(
      this.isArray() ? 0 : key,
      value,
      this.parent,
      added
    );
    if (this.isArray()) {
      this.elements.forEach((el) => {
        (el.currentKey as number) += 1;
      });
    }
    this.elements.unshift(newElement);
    return newElement;
  }

  /**
   * Insert data at the end of the list.
   *
   * @param key - The element key.
   * @param value - The element value.
   * @param added - If the element is new.
   *
   * @returns The data element.
   */
  insertEnd(
    key: string | number,
    value: BSONValue,
    added = true,
    placeholder = false
  ): Element {
    const newElement = new Element(
      this.isArray() ? this.elements.length : key,
      value,
      this.parent,
      added
    );
    if (placeholder) {
      newElement.placeholder = true;
    }
    this.elements.push(newElement);
    return newElement;
  }

  /**
   * Remove the element from the list.
   *
   * @param removeElement - The element to remove.
   *
   * @returns The list with the element removed.
   */
  remove(removeElement: Element): this {
    let removeIdx = -1;
    for (const [idx, el] of this.elements.entries()) {
      if (el === removeElement) {
        removeIdx = idx;
        continue;
      }
      if (removeIdx !== -1 && this.isArray()) {
        (el.currentKey as number) -= 1;
      }
    }
    if (removeIdx !== -1) {
      this.elements.splice(removeIdx, 1);
    }
    return this;
  }

  findNext(el: Element): Element | undefined {
    const idx = this.elements.indexOf(el);
    return idx !== -1 ? this.elements[idx + 1] : undefined;
  }

  findPrevious(el: Element): Element | undefined {
    const idx = this.elements.indexOf(el);
    return idx !== -1 ? this.elements[idx - 1] : undefined;
  }

  *[Symbol.iterator](): Iterator<Element> {
    yield* this.elements;
  }
}
