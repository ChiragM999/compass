import React from 'react';
import type { ItemAction } from '@mongodb-js/compass-components';
import { ItemActionGroup } from '@mongodb-js/compass-components';
import type { DocumentTableCommands, Entry } from './table-contract';

type RowActionsRendererProps = {
  entry: Extract<Entry, { kind: 'document' }>;
  commands: DocumentTableCommands;
};

type RowAction = 'edit' | 'remove' | 'clone' | 'copy';

const edit: ItemAction<RowAction>[] = [
  { action: 'edit', label: 'Edit Document', icon: 'Edit' },
];
const all: ItemAction<RowAction>[] = [
  ...edit,
  { action: 'copy', label: 'Copy Document', icon: 'Copy' },
  { action: 'clone', label: 'Clone Document', icon: 'Clone' },
  { action: 'remove', label: 'Delete Document', icon: 'Trash' },
];

export default function RowActionsRenderer({
  entry,
  commands,
}: RowActionsRendererProps) {
  'use no memo';
  const { uuid } = entry.doc;
  const allowed = commands.rowActions(uuid);
  if (!allowed) return null;
  const onAction = (action: RowAction) => {
    switch (action) {
      case 'edit':
        return commands.openFooter(uuid, 'editing');
      case 'remove':
        return commands.openFooter(uuid, 'deleting');
      case 'clone':
        return commands.clone(uuid);
      case 'copy':
        return commands.copy(uuid);
    }
  };
  return (
    <div className="table-view-row-actions">
      <div className="table-view-row-actions-panel">
        <ItemActionGroup<RowAction>
          data-testid="table-view-row-actions"
          actions={allowed === 'all' ? all : edit}
          onAction={onAction}
          iconSize="xsmall"
        />
      </div>
    </div>
  );
}
