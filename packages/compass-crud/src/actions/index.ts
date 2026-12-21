import Reflux from 'reflux';

const configureActions = () => {
  const actions = Reflux.createActions([
    'addColumn',
    'cleanCols',
    'closeInsertDocumentDialog',
    'closeBulkUpdateModal',
    'copyToClipboard',
    'documentRemoved',
    'drillDown',
    'elementAdded',
    'elementMarkRemoved',
    'elementRemoved',
    'elementTypeChanged',
    'getPage',
    'insertDocument',
    'insertMany',
    'toggleInsertDocumentView',
    'openInsertDocumentDialog',
    'openBulkUpdateModal',
    'updateBulkUpdatePreview',
    'runBulkUpdate',
    'openExportFileDialog',
    'openImportFileDialog',
    'pathChanged',
    'refreshDocuments',
    'cancelOperation',
    'removeDocument',
    'removeColumn',
    'renameColumn',
    'replaceDoc',
    'replaceDocument',
    'resetColumns',
    'updateDocument',
    'updateInsertDocText',
    'viewChanged',
    'updateComment',
    'updateMaxDocumentsPerPage',
  ]);

  // DocumentList must flush the store notification inside the switcher's click.
  actions.viewChanged.sync = true;
  // The store must acquire the document's write lock before the UI can edit again.
  actions.updateDocument.sync = true;
  actions.replaceDocument.sync = true;
  actions.removeDocument.sync = true;
  return actions;
};

export default configureActions;
