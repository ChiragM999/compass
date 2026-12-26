import React from 'react';
import {
  fireEvent,
  render,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import HadronDocument from '@mongodb-js/hadron-document';
import { DocumentJsonViewItem } from './document-json-view-item';

describe('DocumentJsonViewItem', function () {
  let doc: HadronDocument;
  let copyToClipboardStub: sinon.SinonStub;
  let openInsertDocumentDialogStub: sinon.SinonStub;

  beforeEach(function () {
    doc = new HadronDocument({
      _id: 1,
      name: 'test',
      url: 'https://mongodb.com',
      nested: { field: 'value' },
    });

    copyToClipboardStub = sinon.stub();
    openInsertDocumentDialogStub = sinon.stub();
  });

  afterEach(function () {
    sinon.restore();
  });

  it('renders the JSON editor component', function () {
    render(
      <DocumentJsonViewItem
        doc={doc}
        docRef={null}
        docIndex={0}
        namespace="test.test"
        isEditable={true}
        copyToClipboard={copyToClipboardStub}
        openInsertDocumentDialog={openInsertDocumentDialogStub}
      />
    );

    // Should render without error
    expect(document.querySelector('[data-testid="editable-json"]')).to.exist;
  });

  it('renders context menu when right-clicked', function () {
    const { container } = render(
      <DocumentJsonViewItem
        doc={doc}
        docRef={null}
        docIndex={0}
        namespace="test.test"
        isEditable={true}
        copyToClipboard={copyToClipboardStub}
        openInsertDocumentDialog={openInsertDocumentDialogStub}
      />
    );

    const element = container.firstChild as HTMLElement;

    // Right-click to open context menu
    userEvent.click(element, { button: 2 });

    // Should show context menu with expected items
    expect(screen.getByText('Copy document as Shell Syntax')).to.exist;
    expect(screen.getByText('Copy document as EJSON')).to.exist;
    expect(screen.getByText('Clone document...')).to.exist;
    expect(screen.getByText('Delete document')).to.exist;
  });

  it('opens the JSON editor from the Edit document menu item', function () {
    render(
      <DocumentJsonViewItem
        doc={doc}
        docRef={null}
        docIndex={0}
        namespace="test.test"
        isEditable
      />
    );

    fireEvent.contextMenu(screen.getByTestId('editable-json'));
    fireEvent.click(screen.getByText('Edit document'));

    expect(screen.getByRole('button', { name: 'Replace' })).to.be.visible;
    expect(screen.getByRole('button', { name: 'Cancel' })).to.be.visible;
  });

  it('keeps Edit out of the menu for documents restricted to List view', function () {
    const restrictedDoc = new HadronDocument({
      saved: { $numberInt: '7', extra: 'retain' },
    });
    render(
      <DocumentJsonViewItem
        doc={restrictedDoc}
        docRef={null}
        docIndex={0}
        namespace="test.test"
        isEditable
      />
    );

    fireEvent.contextMenu(screen.getByTestId('editable-json'));

    expect(screen.getByText('Copy document as EJSON')).to.be.visible;
    expect(screen.queryByText('Edit document')).to.equal(null);
  });

  it('renders scroll trigger when docIndex is 0', function () {
    const scrollTriggerRef = React.createRef<HTMLDivElement>();

    render(
      <DocumentJsonViewItem
        doc={doc}
        docRef={null}
        docIndex={0}
        namespace="test.test"
        isEditable={true}
        scrollTriggerRef={scrollTriggerRef}
        copyToClipboard={copyToClipboardStub}
        openInsertDocumentDialog={openInsertDocumentDialogStub}
      />
    );

    expect(scrollTriggerRef.current).to.exist;
  });

  it('does not render scroll trigger when docIndex is not 0', function () {
    const scrollTriggerRef = React.createRef<HTMLDivElement>();

    render(
      <DocumentJsonViewItem
        doc={doc}
        docRef={null}
        docIndex={1}
        namespace="test.test"
        isEditable={true}
        scrollTriggerRef={scrollTriggerRef}
        copyToClipboard={copyToClipboardStub}
        openInsertDocumentDialog={openInsertDocumentDialogStub}
      />
    );

    expect(scrollTriggerRef.current).to.be.null;
  });
});
