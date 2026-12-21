import React from 'react';
import { DocumentList } from '@mongodb-js/compass-components';
import type { FooterProps } from './table-contract';

export default React.memo(function FullWidthCellRenderer({
  entry: { doc, mode },
  commands,
}: FooterProps) {
  if (mode === 'blocked') {
    return <div role="status">Finish or discard in JSON view.</div>;
  }
  // Cancel reverts the document inside the shared footer, before onCancel.
  return (
    <div onClickCapture={() => commands.finish()}>
      <DocumentList.DocumentEditActionsFooter
        doc={doc}
        editing={mode === 'editing'}
        deleting={mode === 'deleting'}
        onUpdate={(force) => commands.update(doc.uuid, force)}
        onDelete={() => commands.delete(doc.uuid)}
        onCancel={() => commands.closeFooter(doc.uuid)}
      />
    </div>
  );
});
