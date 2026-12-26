import React from 'react';
import {
  act,
  fireEvent,
  screen,
  userEvent,
} from '@mongodb-js/testing-library-compass';
import { expect } from 'chai';
import sinon from 'sinon';
import HadronDocument from '@mongodb-js/hadron-document';
import type { PreferencesAccess } from '@mongodb-js/compass-preferences-model';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import { renderWithQueryBar } from '../../test/render-with-query-bar';
import { DocumentListViewItem } from './document-list-view-item';

describe('DocumentListViewItem', function () {
  let doc: HadronDocument;
  let copyToClipboardStub: sinon.SinonStub;
  let openInsertDocumentDialogStub: sinon.SinonStub;
  let preferences: PreferencesAccess;

  function renderDocumentListViewItem(
    props?: Partial<React.ComponentProps<typeof DocumentListViewItem>>
  ) {
    return renderWithQueryBar(
      <DocumentListViewItem
        doc={doc}
        docRef={null}
        docIndex={0}
        isEditable={true}
        copyToClipboard={copyToClipboardStub}
        openInsertDocumentDialog={openInsertDocumentDialogStub}
        {...props}
      />,
      {
        preferences,
      }
    );
  }

  beforeEach(async function () {
    doc = new HadronDocument({
      _id: 1,
      name: 'test',
      url: 'https://mongodb.com',
      nested: { field: 'value' },
    });

    copyToClipboardStub = sinon.stub();
    openInsertDocumentDialogStub = sinon.stub();
    preferences = await createSandboxFromDefaultPreferences();
  });

  afterEach(function () {
    sinon.restore();
  });

  it('renders the document component', function () {
    renderDocumentListViewItem();

    // Should render without error
    expect(document.querySelector('[data-testid="editable-document"]')).to
      .exist;
  });

  it('renders context menu when right-clicked', function () {
    const { container } = renderDocumentListViewItem();

    const element = container.firstChild as HTMLElement;

    // Right-click to open context menu
    userEvent.click(element, { button: 2 });

    // Should show context menu with expected items
    expect(screen.getByText('Copy document as Shell Syntax')).to.exist;
    expect(screen.getByText('Copy document as EJSON')).to.exist;
    expect(screen.getByText('Clone document...')).to.exist;
    expect(screen.getByText('Delete document')).to.exist;
  });

  it('keeps a draft when a previously opened Edit action is clicked', function () {
    renderDocumentListViewItem();
    const document = screen.getByTestId('editable-document');
    fireEvent.contextMenu(document);
    const editAction = screen.getByText('Edit document');

    act(() => doc.startEditing());
    fireEvent.change(screen.getByDisplayValue('test'), {
      target: { value: 'draft' },
    });
    fireEvent.click(editAction);
    expect(screen.getByDisplayValue('draft')).to.be.visible;

    fireEvent.contextMenu(document);
    expect(screen.queryByText('Edit document')).to.equal(null);
    expect(screen.queryByText('Delete document')).to.equal(null);
    fireEvent.click(screen.getByText('Cancel editing'));
    expect(screen.queryByDisplayValue('draft')).to.equal(null);
    expect(screen.getByTitle('"test"')).to.be.visible;
  });

  it('offers Collapse after expanding all fields from the menu', function () {
    renderDocumentListViewItem();
    const document = screen.getByTestId('editable-document');
    fireEvent.contextMenu(document);
    fireEvent.click(screen.getByText('Expand all fields'));

    fireEvent.contextMenu(document);
    expect(screen.getByText('Collapse all fields')).to.be.visible;
  });

  it('renders scroll trigger when docIndex is 0', function () {
    const scrollTriggerRef = React.createRef<HTMLDivElement>();

    renderDocumentListViewItem({
      scrollTriggerRef,
    });

    expect(scrollTriggerRef.current).to.exist;
  });

  it('does not render scroll trigger when docIndex is not 0', function () {
    const scrollTriggerRef = React.createRef<HTMLDivElement>();

    renderDocumentListViewItem({
      docIndex: 1,
      scrollTriggerRef,
    });

    expect(scrollTriggerRef.current).to.be.null;
  });
});
