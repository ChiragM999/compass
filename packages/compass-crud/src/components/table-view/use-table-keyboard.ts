import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useCurrentValueRef } from '@mongodb-js/compass-components';
import type {
  Address,
  DocumentTableModel,
  DocumentTableSnapshot,
  Request,
  TableKeyboard,
  Viewport,
} from './table-contract';

function sameCell(a: Address | null, b: Address) {
  return a?.uuid === b.uuid && a.columnId === b.columnId;
}

function exists({ entries, fields }: DocumentTableSnapshot, target: Address) {
  return (
    entries.some((e) => e.kind === 'document' && e.doc.uuid === target.uuid) &&
    fields.some((f) => f.id === target.columnId)
  );
}

type Move = {
  target: Address;
  edit: boolean;
  header?: HTMLElement;
};

type Navigation = {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
};

export function nextCell(
  { snapshot, commands }: DocumentTableModel,
  from: Address,
  { key, shiftKey, ctrlKey, metaKey }: Navigation,
  pageSize = 1
): Address | null {
  const { entries, fields, active } = snapshot;
  let row = entries.findIndex(
    (e) => e.kind === 'document' && e.doc.uuid === from.uuid
  );
  let col = fields.findIndex((f) => f.id === from.columnId);
  if (row < 0 || col < 0) {
    return null;
  }

  const jump = ctrlKey || metaKey;
  const last = fields.length - 1;
  switch (key) {
    case 'Tab': {
      const step = shiftKey ? -1 : 1;
      for (col += step; col >= 0 && col <= last; col += step) {
        const target = { uuid: from.uuid, columnId: fields[col].id };
        if (!sameCell(active, from) || commands.canEdit(target)) {
          return target;
        }
      }
      return null;
    }
    case 'Home':
    case 'End':
      col = key === 'Home' ? 0 : last;
      if (jump) {
        row = key === 'Home' ? 0 : entries.length - 1;
        if (entries[row]?.kind === 'footer') {
          row--;
        }
      }
      break;
    case 'ArrowLeft':
      col = jump ? 0 : col - 1;
      break;
    case 'ArrowRight':
      col = jump ? last : col + 1;
      break;
    case 'ArrowUp':
    case 'ArrowDown':
    case 'PageUp':
    case 'PageDown': {
      const step = key.endsWith('Up') ? -1 : 1;
      if (key.startsWith('Page')) {
        row = Math.max(0, Math.min(entries.length - 1, row + step * pageSize));
      } else if (jump) {
        row = step < 0 ? 0 : entries.length - 1;
      } else {
        row += step;
      }
      if (entries[row]?.kind === 'footer') {
        row += row === entries.length - 1 ? -1 : step;
      }
      break;
    }
    default:
      return null;
  }

  const entry = entries[row];
  if (entry?.kind !== 'document' || !fields[col]) {
    return null;
  }
  const target = { uuid: entry.doc.uuid, columnId: fields[col].id };
  return sameCell(from, target) ? null : target;
}

function pageSize(event: KeyboardEvent<HTMLDivElement>) {
  if (!event.key.startsWith('Page')) {
    return 1;
  }
  const cell = event.currentTarget;
  const grid = cell.closest('[role="grid"]');
  const header = grid?.querySelector('[role="columnheader"]');
  const height = (grid?.clientHeight ?? 0) - (header?.clientHeight ?? 0);
  return Math.max(1, Math.floor(height / (cell.offsetHeight || 28)));
}

function ignoreKey(event: KeyboardEvent<HTMLDivElement>) {
  return (
    event.defaultPrevented || event.altKey || event.nativeEvent.isComposing
  );
}

function currentRequest(snapshot: DocumentTableSnapshot, request: Request) {
  return (
    snapshot.request?.sequence === request.sequence &&
    sameCell(snapshot.request.target, request.target) &&
    exists(snapshot, request.target)
  );
}

export function useTableKeyboard(
  model: DocumentTableModel,
  viewport: Viewport
): TableKeyboard {
  const { snapshot, commands } = model;
  const { entries, fields, active } = snapshot;
  const [selection, select] = useState<(Address & { index: number }) | null>(
    null
  );
  const [move, setMove] = useState<Move | null>(null);
  const lastElement = useRef<HTMLElement | null>(null);
  const latest = useRef(snapshot);
  const revealed = useRef<Move | null>(null);
  const acknowledged = useRef<number | null>(null);

  const documents = useMemo(
    () => entries.filter((entry) => entry.kind === 'document'),
    [entries]
  );
  const first = documents[0];
  const focused = useMemo(() => {
    if (!first || !fields.length) return null;
    if (!selection) return { uuid: first.doc.uuid, columnId: fields[0].id };
    // Saving replaces the UUID. Deleting moves the following document into its place.
    const current =
      documents.find((entry) => entry.doc.uuid === selection.uuid) ??
      documents[Math.min(selection.index, documents.length - 1)];
    const columnId = fields.some((field) => field.id === selection.columnId)
      ? selection.columnId
      : fields[0].id;
    return { uuid: current.doc.uuid, columnId };
  }, [selection, documents, fields, first]);
  const remember = useCallback(
    (address: Address) => {
      const index = documents.findIndex(
        (entry) => entry.doc.uuid === address.uuid
      );
      if (index < 0) return;
      select((old) =>
        old && old.index === index && sameCell(old, address)
          ? old
          : { ...address, index }
      );
    },
    [documents]
  );

  const request =
    snapshot.request && exists(snapshot, snapshot.request.target)
      ? snapshot.request
      : null;
  const intent = request ?? move;
  const pending = intent?.target ?? active ?? focused;

  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    return () => {
      const previous = lastElement.current;
      restoreFocus.current =
        !!previous && previous.ownerDocument.activeElement === previous;
    };
  }, []);

  // Ref attachment can lag reveal by a virtualizer render with unchanged model and viewport.
  useLayoutEffect(() => {
    latest.current = snapshot;
    if (!intent) {
      revealed.current = null;
      const previous = lastElement.current;
      const returning = restoreFocus.current;
      restoreFocus.current = false;
      if (previous && (returning || !previous.isConnected)) {
        lastElement.current = null;
        if (
          focused &&
          previous.ownerDocument.activeElement === previous.ownerDocument.body
        ) {
          viewport.cell(focused)?.focus({ preventScroll: true });
        }
      }
      return;
    }

    if (move && (request || !exists(snapshot, move.target))) {
      setMove(null);
    }
    if (!exists(snapshot, intent.target)) {
      return;
    }
    if (request && acknowledged.current === request.sequence) {
      return;
    }
    const address = intent.target;
    if (revealed.current !== intent) {
      revealed.current = intent;
      if (!request && move?.header) viewport.reveal(address, 'horizontal');
      else viewport.reveal(address);
    }
    const element =
      !request && move?.header
        ? move.header.querySelector<HTMLElement>(
            '[role="columnheader"][aria-colindex="' +
              (fields.findIndex((f) => f.id === address.columnId) + 1) +
              '"]'
          )
        : viewport.cell(address);
    if (!element?.isConnected || revealed.current !== intent) {
      return;
    }
    element.focus({ preventScroll: true });
    if (
      revealed.current !== intent ||
      (request
        ? !currentRequest(latest.current, request)
        : !exists(latest.current, address))
    ) {
      return;
    }
    if (
      intent.edit &&
      !sameCell(latest.current.active, address) &&
      commands.canEdit(address)
    ) {
      commands.begin(address);
    }
    if (request && currentRequest(latest.current, request)) {
      acknowledged.current = request.sequence;
      commands.ack(request.sequence);
    }
    if (move && !request) {
      if (move.header) {
        remember(address);
      }
      setMove(null);
    }
  });

  const navigate = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, address: Address) => {
      // React bubbles events from editors and portals through the owning cell.
      const valueTab =
        event.key === 'Tab' &&
        event.target instanceof HTMLInputElement &&
        event.currentTarget.contains(event.target) &&
        event.target.closest('.editable-element-value-wrapper') &&
        (!event.shiftKey ||
          event.currentTarget.querySelector('input') === event.target);
      if (
        (!valueTab && event.target !== event.currentTarget) ||
        ignoreKey(event)
      ) {
        return;
      }
      const { key, ctrlKey, metaKey, currentTarget } = event;
      const editing = sameCell(active, address);
      if (editing && (key === 'Escape' || key === 'Enter')) {
        event.preventDefault();
        commands.finish();
        return;
      }
      if (
        !ctrlKey &&
        !metaKey &&
        (key === 'Enter' || key === 'F2' || key.length === 1)
      ) {
        if (!editing && commands.canEdit(address)) {
          event.preventDefault();
          setMove({ target: address, edit: true });
        }
        return;
      }
      if (key === 'Tab' && (ctrlKey || metaKey)) {
        return;
      }
      const next = nextCell(model, address, event, pageSize(event));
      if (next) {
        event.preventDefault();
        // Keep handled arrow navigation inside the grid.
        if (key.startsWith('Arrow')) event.stopPropagation();
        if (editing) {
          commands.finish();
        }
        setMove({ target: next, edit: editing && key === 'Tab' });
      } else if (editing && key === 'Tab') {
        commands.finish();
      } else if (
        key === 'ArrowUp' &&
        !ctrlKey &&
        !metaKey &&
        first?.doc.uuid === address.uuid
      ) {
        const grid = currentTarget.closest<HTMLElement>('[role="grid"]');
        if (grid) {
          event.preventDefault();
          if (editing) {
            commands.finish();
          }
          setMove({ target: address, edit: false, header: grid });
        }
      } else if (
        key.startsWith('Arrow') ||
        key.startsWith('Page') ||
        key === 'Home' ||
        key === 'End'
      ) {
        event.preventDefault();
      }
    },
    [active, commands, first, model]
  );

  const current = useCurrentValueRef({
    active,
    commands,
    move,
    navigate,
    remember,
  });
  const cellEvents = useCallback<TableKeyboard['cellEvents']>(
    (address) => {
      return {
        onFocus(event) {
          if (!event.currentTarget.contains(event.target)) {
            return;
          }
          const { active, move, commands, remember } = current.current;
          if (active && !sameCell(active, address) && !move) {
            commands.finish();
          }
          remember(address);
        },
        onKeyDown(event) {
          current.current.navigate(event, address);
        },
        onDoubleClick(event) {
          const { active, commands } = current.current;
          const { target: child, currentTarget: cell } = event;
          if (
            event.defaultPrevented ||
            !(child instanceof Element) ||
            !cell.contains(child) ||
            child.closest(
              'button, a, input, textarea, select, [contenteditable], [role="button"], [role="menu"]'
            )
          ) {
            return;
          }
          if (!sameCell(active, address) && commands.canEdit(address)) {
            setMove({ target: address, edit: true });
          }
        },
      };
    },
    [current]
  );

  return {
    focused,
    pending,
    gridProps: {
      onFocus(event) {
        if (event.currentTarget.contains(event.target)) {
          lastElement.current = event.target;
          const footer = event.target.closest<HTMLElement>(
            '[data-footer-index]'
          );
          if (footer && fields.length) {
            const doc = documents[Number(footer.dataset.footerIndex)];
            if (doc)
              remember({
                uuid: doc.doc.uuid,
                columnId: focused?.columnId ?? fields[0].id,
              });
          }
        }
      },
      onBlur(event) {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          lastElement.current = null;
        }
      },
      onKeyDown(event) {
        const { target: header, currentTarget: grid, key } = event;
        if (
          ignoreKey(event) ||
          !(header instanceof HTMLElement) ||
          !grid.contains(header) ||
          header.getAttribute('role') !== 'columnheader' ||
          !first
        ) {
          return;
        }
        const field = fields[Number(header.getAttribute('aria-colindex')) - 1];
        if (!field) {
          return;
        }
        const address = { uuid: first.doc.uuid, columnId: field.id };
        if (key === 'ArrowDown') {
          event.preventDefault();
          setMove({ target: address, edit: false });
        } else if (
          ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab'].includes(key)
        ) {
          const next = nextCell(model, address, event);
          if (next) {
            event.preventDefault();
            setMove({ target: next, edit: false, header: grid });
          }
        }
      },
    },
    cellEvents,
    cellProps(address) {
      return {
        ...cellEvents(address),
        tabIndex: sameCell(focused, address) ? 0 : -1,
      };
    },
  };
}
