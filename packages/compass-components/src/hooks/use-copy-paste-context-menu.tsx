import React from 'react';

import { useContextMenuGroups } from '../components/context-menu';

const NON_TEXT_INPUT_TYPES = [
  'checkbox',
  'radio',
  'submit',
  'button',
  'image',
  'file',
  'color',
  'range',
];
const isEditableTextElement = (
  element: Element | null
): element is HTMLElement => {
  if (!element) return false;

  if (element instanceof HTMLInputElement) {
    return (
      !NON_TEXT_INPUT_TYPES.includes(element.type.toLowerCase()) &&
      !element.readOnly
    );
  }

  if (element instanceof HTMLTextAreaElement) {
    return !element.readOnly;
  }

  return element.getAttribute('contenteditable') === 'true';
};

function elementIsTextInput(
  element: Element | null
): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    !!element &&
    (element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement)
  );
}

type SelectionState = ReturnType<typeof getSelectionState>;

const getSelectionState = () => {
  const activeElement = document.activeElement;
  const selection = window.getSelection();

  let selectionStart = 0;
  let selectionEnd = 0;
  let selectedText = '';

  if (elementIsTextInput(activeElement)) {
    selectionStart = activeElement.selectionStart || 0;
    selectionEnd = activeElement.selectionEnd || 0;
    selectedText = activeElement.value.substring(selectionStart, selectionEnd);
  } else if (selection) {
    selectedText = selection.toString();
  }

  return {
    activeElement,
    selectionStart,
    selectionEnd,
    selectedText,
  };
};

const cut = async ({ activeElement, selectedText }: SelectionState) => {
  if (!selectedText || !activeElement) return;

  await navigator.clipboard.writeText(selectedText);
  document.execCommand('delete');
};

const copy = async ({ selectedText }: SelectionState) => {
  if (!selectedText) return;

  await navigator.clipboard.writeText(selectedText);
};

const paste = async ({ activeElement }: SelectionState) => {
  if (!isEditableTextElement(activeElement)) return;

  try {
    const text = await navigator.clipboard.readText();
    document.execCommand('insertText', false, text);
  } catch {
    // Ignore a paste error, the users may have strict permissions enabled
    // for websites to paste in their browser.
  }
};

// Reading the selection makes the browser lay out the page, so this happens
// only when the menu opens and not whenever the selection changes
const getItems = () => {
  // Firefox up till 2024 didn't have readText.
  if (typeof navigator.clipboard?.writeText !== 'function') {
    return [];
  }
  const selection = getSelectionState();
  const hasSelection = selection.selectedText.length > 0;
  const isEditable = isEditableTextElement(selection.activeElement);
  return [
    hasSelection && isEditable
      ? { label: 'Cut', onAction: () => void cut(selection) }
      : undefined,
    hasSelection
      ? { label: 'Copy', onAction: () => void copy(selection) }
      : undefined,
    isEditable
      ? { label: 'Paste', onAction: () => void paste(selection) }
      : undefined,
  ].filter((item) => item !== undefined);
};

export function useCopyPasteContextMenu() {
  return useContextMenuGroups(
    () => [{ telemetryLabel: 'Edit Menu', items: getItems() }],
    []
  );
}

const contextMenuContainerStyles = {
  display: 'contents',
};

export type CopyPasteContextMenuProps = {
  children: React.ReactNode;
};

export function CopyPasteContextMenu({ children }: CopyPasteContextMenuProps) {
  const contextMenuRef = useCopyPasteContextMenu();

  return (
    <div
      data-testid="copy-paste-context-menu-container"
      ref={contextMenuRef}
      style={contextMenuContainerStyles}
    >
      {children}
    </div>
  );
}
