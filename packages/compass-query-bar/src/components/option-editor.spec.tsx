import React from 'react';
import { expect } from 'chai';
import {
  cleanup,
  render,
  screen,
  waitFor,
  userEvent,
  fireEvent,
} from '@mongodb-js/testing-library-compass';
import type { SinonSpy } from 'sinon';
import sinon from 'sinon';
import { createSandboxFromDefaultPreferences } from '@mongodb-js/compass-preferences-model';
import { DocumentList } from '@mongodb-js/compass-components';
import { PreferencesProvider } from '@mongodb-js/compass-preferences-model/provider';
import * as lenientlyFixQueryModule from '../query/leniently-fix-query';
import { applyFromHistory } from '../stores/query-bar-reducer';
import { OptionEditor, getOptionBasedQueries } from './option-editor';

class MockPasteEvent extends window.Event {
  private text: string;
  constructor(text: string) {
    super('paste', { bubbles: true, cancelable: true });
    this.text = text;
  }
  clipboardData = {
    getData: () => {
      return this.text;
    },
  };
}

async function renderOptionEditor(
  props: Partial<React.ComponentProps<typeof OptionEditor>> = {}
) {
  const preferencesAccess = await createSandboxFromDefaultPreferences();
  return render(
    <PreferencesProvider value={preferencesAccess}>
      <OptionEditor
        optionName="filter"
        namespace="test.test"
        insertEmptyDocOnFocus
        onChange={() => {}}
        onUnsafeInteger={() => {}}
        value=""
        recentQueries={[]}
        favoriteQueries={[]}
        onApplyQuery={applyFromHistory}
        {...props}
      ></OptionEditor>
    </PreferencesProvider>
  );
}

describe('OptionEditor', function () {
  beforeEach(function () {
    if ((process as any).type === 'renderer') {
      // Skipping due to COMPASS-7103
      this.skip();
    }
  });

  afterEach(function () {
    cleanup();
  });

  for (const { value, reason, position } of [
    {
      value: '{ other: 1,\n city: }',
      reason: 'Missing value after city:',
      position: 'Line 2, column 8.',
    },
    {
      value: '{ other: "\u{10400}", city: }',
      reason: 'Missing value after city:',
      position: 'Line 1, column 21.',
    },
    {
      value: '{ city: 1',
      reason: 'Close the bracket with }.',
      position: 'Line 1, column 10.',
    },
  ]) {
    it(`explains and jumps to the original filter error (${position})`, async function () {
      await renderOptionEditor({
        value,
        hasError: true,
        filterDiagnostic: { code: 'invalid-filter' },
        diagnosticText: value,
      });
      expect(screen.queryByText(reason)).to.be.null;
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
      expect(screen.getByText(reason)).to.have.attribute(
        'title',
        `${reason} ${position}`
      );
      userEvent.click(screen.getByText('Go to error'));
      expect(document.activeElement).to.equal(screen.getByRole('textbox'));
    });
  }

  it('does not lose Enter while a new suggestion list still ignores keys', async function () {
    const onApply = sinon.spy();
    const onApplyQuery = sinon.spy();
    await renderOptionEditor({
      onApply,
      onApplyQuery,
      recentQueries: [
        { _id: '1', _lastExecuted: new Date(), filter: { a: 1 } },
      ],
    });
    const editor = screen.getByRole('textbox');
    userEvent.click(editor);
    await waitFor(() => screen.getByLabelText('Completions'));
    fireEvent.keyDown(editor, { key: 'Enter' });
    expect(onApply.callCount + onApplyQuery.callCount).to.equal(1);
  });

  it('uses the general reason without an offset when validation rewrote the filter', async function () {
    const value = '{ city: }';
    await renderOptionEditor({
      value,
      hasError: true,
      filterDiagnostic: { code: 'rewritten-filter' },
      diagnosticText: value,
    });
    const reason = 'Invalid filter. Check the field names and values.';
    expect(screen.queryByText(reason)).to.be.null;
    expect(await screen.findByText(reason, {}, { timeout: 2000 })).to.be
      .visible;
    expect(screen.queryByText('Go to error')).to.be.null;
  });

  it('converts hex lists and undoes the conversion independently of the paste', async function () {
    const ids = ['ABCDEF123456ABCDEF123456', 'abcdef123456abcdef123456'];
    await renderOptionEditor({ documentsFilter: true });
    userEvent.tab();
    const textbox = screen.getByRole('textbox');
    await waitFor(() => expect(textbox.textContent).to.equal('{}'));
    fireEvent(textbox, new MockPasteEvent(ids.join(',')));
    expect(textbox.textContent).to.equal(
      `{ _id: { $in: ${JSON.stringify(ids)} } }`
    );
    userEvent.click(screen.getByText('Undo'));
    expect(textbox.textContent).to.equal(`{${ids.join(',')}}`);
    userEvent.keyboard('{Control>}z{/Control}');
    expect(textbox.textContent).to.equal('{}');
  });

  it('leaves text IDs as pasted until the explicit action is used', async function () {
    await renderOptionEditor({ documentsFilter: true });
    userEvent.tab();
    const textbox = screen.getByRole('textbox');
    await waitFor(() => expect(textbox.textContent).to.equal('{}'));
    fireEvent(textbox, new MockPasteEvent('001,002,001'));
    expect(textbox.textContent).to.equal('{001,002,001}');
    userEvent.click(screen.getByText('Use as text IDs'));
    expect(textbox.textContent).to.equal('{ _id: { $in: ["001","002"] } }');
    expect(screen.getByRole('status')).to.have.text(
      '2 IDs pasted · 1 duplicate removed '
    );
  });

  it('pastes a large filter object without adding a second pair of braces', async function () {
    const onChange = sinon.spy();
    await renderOptionEditor({ documentsFilter: true, onChange });
    userEvent.tab();
    const textbox = screen.getByRole('textbox');
    await waitFor(() => expect(textbox.textContent).to.equal('{}'));
    const object = `{ payload: "${'a'.repeat(65536)}" }`;
    fireEvent(textbox, new MockPasteEvent(object));
    expect(onChange.lastCall.firstArg === object).to.equal(true);
    expect(screen.queryByText(/List too large/)).to.be.null;
  });

  it('reports and refuses a list with an unpaired Unicode surrogate', async function () {
    await renderOptionEditor({ documentsFilter: true });
    userEvent.tab();
    const textbox = screen.getByRole('textbox');
    await waitFor(() => expect(textbox.textContent).to.equal('{}'));
    fireEvent(textbox, new MockPasteEvent(JSON.stringify(['\ud800', 'okay'])));
    expect(screen.getByText(/IDs contain invalid Unicode/)).to.be.visible;
    expect(textbox.textContent).to.equal('{}');
  });

  it('reads page values only after the explicit suggestion and inserts a draft', async function () {
    const read = sinon.stub().resolves(['open', 'sent']);
    const onApply = sinon.spy();
    const source = { getGeneration: () => 7, read };
    await renderOptionEditor({
      documentsFilter: true,
      onApply,
      getPageValueSource: () => source,
      value: '{ status: ',
    });
    const textbox = screen.getByRole('textbox');
    userEvent.click(textbox);
    userEvent.keyboard('{End}');
    fireEvent.keyDown(textbox, { key: ' ', code: 'Space', ctrlKey: true });
    const request = await screen.findByText('Show page values');
    expect(read.called).to.equal(false);
    userEvent.click(request);
    const value = await screen.findByText('"open"');
    expect(read.firstCall.args[0]).to.equal('status');
    userEvent.click(value);
    expect(textbox.textContent).to.include('status: "open"');
    expect(onApply.called).to.equal(false);
  });

  it('inserts an absolute date range without applying Find', async function () {
    const onApply = sinon.spy();
    const clock = sinon.useFakeTimers({
      now: new Date('2026-01-03T12:00Z'),
      toFake: ['Date'],
    });
    try {
      await renderOptionEditor({
        documentsFilter: true,
        onApply,
        value: '{ createdAt: ',
      });
      const textbox = screen.getByRole('textbox');
      userEvent.click(textbox);
      userEvent.keyboard('{End}');
      fireEvent.keyDown(textbox, { key: ' ', code: 'Space', ctrlKey: true });
      const today = await screen.findByText('Today');
      userEvent.click(today);
      expect(textbox.textContent).to.include(
        'ISODate("2026-01-03T00:00:00.000Z")'
      );
      expect(textbox.textContent).to.include(
        'ISODate("2026-01-04T00:00:00.000Z")'
      );
      expect(onApply.called).to.equal(false);
      userEvent.keyboard('{Control>}z{/Control}');
      expect(textbox.textContent).to.equal('{ createdAt: ');
    } finally {
      clock.restore();
    }
  });

  describe('with autofix enabled', function () {
    it('fills the input with an empty object "{}" when empty on focus', async function () {
      await renderOptionEditor();

      expect(screen.getByRole('textbox').textContent).to.eq('');

      userEvent.click(screen.getByRole('textbox'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{}');
      });
    });

    it('does not change input value when empty on focus', async function () {
      await renderOptionEditor({
        value: '{ foo: 1 }',
      });

      expect(screen.getByRole('textbox').textContent).to.eq('{ foo: 1 }');

      userEvent.click(screen.getByRole('textbox'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{ foo: 1 }');
      });
    });

    it('should adjust pasted query if pasting over empty brackets with the cursor in the middle', async function () {
      await renderOptionEditor();

      userEvent.tab();

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{}');
      });

      screen
        .getByRole('textbox')
        .dispatchEvent(new MockPasteEvent('{ foo: 1 }'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{ foo: 1 }');
      });
    });

    it('pastes the text as is when it does not need fixing', async function () {
      await renderOptionEditor();

      userEvent.tab();
      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{}');
      });

      screen.getByRole('textbox').dispatchEvent(new MockPasteEvent('foo: 1'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{foo: 1}');
      });
    });

    it('keeps text typed while the pasted query is being fixed', async function () {
      let resolveFix!: (snippet: string) => void;
      const fixDone = new Promise<string>((resolve) => {
        resolveFix = resolve;
      });
      const fixStub = sinon
        .stub(lenientlyFixQueryModule, 'lenientlyFixQuery')
        .returns(fixDone);

      try {
        await renderOptionEditor({ 'data-testid': 'filter-editor' });

        userEvent.tab();
        await waitFor(() => {
          expect(screen.getByRole('textbox').textContent).to.eq('{}');
        });

        screen
          .getByRole('textbox')
          .dispatchEvent(new MockPasteEvent('{ foo: 1 }'));
        expect(fixStub).to.have.been.calledOnceWith('{{ foo: 1 }}');

        const editor = (screen.getByTestId('filter-editor') as any)._cm;
        editor.dispatch(editor.state.replaceSelection('a'));

        resolveFix('\\{ foo: 1 ${}}');
        await fixDone;
        // Let the paste handler continue past its await before asserting
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(screen.getByRole('textbox').textContent).to.eq('{{ foo: 1 }a}');
      } finally {
        fixStub.restore();
      }
    });

    it('should not modify user text whe pasting when cursor moved', async function () {
      await renderOptionEditor();

      userEvent.tab();

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{}');
      });

      userEvent.keyboard('{arrowright}');

      screen
        .getByRole('textbox')
        .dispatchEvent(new MockPasteEvent('{ foo: 1 }'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{}{ foo: 1 }');
      });
    });

    it('should not modify user text when pasting in empty input', async function () {
      await renderOptionEditor();

      userEvent.tab();
      userEvent.keyboard('{arrowright}{backspace}{backspace}{backspace}');

      screen
        .getByRole('textbox')
        .dispatchEvent(new MockPasteEvent('{ foo: 1 }'));

      await waitFor(() => {
        expect(screen.getByRole('textbox').textContent).to.eq('{ foo: 1 }');
      });
    });
  });

  describe('when rendering filter option', function () {
    let onApplySpy: SinonSpy;

    beforeEach(async function () {
      onApplySpy = sinon.spy();
      await renderOptionEditor({
        onApplyQuery: onApplySpy,
        recentQueries: [
          {
            _lastExecuted: new Date(),
            filter: { a: 1 },
          },
        ],
        favoriteQueries: [
          {
            _lastExecuted: new Date(),
            filter: { a: 2 },
            sort: { a: -1 },
          },
        ],
      });

      userEvent.click(screen.getByRole('textbox'));
      await waitFor(() => {
        screen.getByLabelText('Completions');
      });
    });

    it('renders autocomplete options', function () {
      expect(screen.getAllByText('{ a: 1 }')[0]).to.be.visible;
      expect(screen.getByText('{ a: 2 }, sort: { a: -1 }')).to.be.visible;
    });

    it('calls onApply with correct params', async function () {
      // Simulate selecting the autocomplete option
      userEvent.click(screen.getByText('{ a: 2 }, sort: { a: -1 }'));
      await waitFor(() => {
        expect(onApplySpy.lastCall).to.be.calledWithExactly(
          {
            filter: { a: 2 },
            sort: { a: -1 },
          },
          []
        );
      });
    });
  });

  describe('when rendering project option', function () {
    let onApplySpy: SinonSpy;

    beforeEach(async function () {
      onApplySpy = sinon.spy();
      await renderOptionEditor({
        optionName: 'project',
        onApplyQuery: onApplySpy,
        recentQueries: [
          {
            _lastExecuted: new Date(),
            project: { a: 1 },
          },
        ],
        favoriteQueries: [
          {
            _lastExecuted: new Date(),
            project: { a: 0 },
            sort: { a: -1 },
          },
        ],
      });
      userEvent.click(screen.getByRole('textbox'));
      await waitFor(() => {
        screen.getByLabelText('Completions');
      });
    });

    it('renders autocomplete options', function () {
      expect(screen.getAllByText('project: { a: 1 }')[0]).to.be.visible;
      expect(screen.getAllByText('project: { a: 0 }')[0]).to.be.visible;
    });

    it('calls onApply with correct params', async function () {
      // Simulate selecting the autocomplete option
      userEvent.click(screen.getByText('project: { a: 0 }'));
      await waitFor(() => {
        expect(onApplySpy).to.have.been.calledOnceWithExactly(
          {
            project: { a: 0 },
          },
          ['filter', 'collation', 'sort', 'hint', 'skip', 'limit', 'maxTimeMS']
        );
      });
    });
  });

  describe('getOptionBasedQueries', function () {
    const savedQueries = [
      {
        _lastExecuted: new Date(),
        filter: { a: 1 },
        project: { b: 1 },
        sort: { c: 1 },
        collation: { locale: 'en' },
        hint: { a: 1 },
        skip: 1,
        limit: 1,
      },
    ];

    it('filters out update queries', function () {
      const queries = getOptionBasedQueries('filter', 'recent', [
        ...savedQueries,
        { _lastExecuted: new Date(), update: { a: 1 }, filter: { a: 2 } },
      ]);
      expect(queries.length).to.equal(1);
    });

    it('filters out empty queries', function () {
      const queries = getOptionBasedQueries('filter', 'recent', [
        ...savedQueries,
        { _lastExecuted: new Date() },
      ]);
      expect(queries.length).to.equal(1);
    });

    it('filters out duplicate queries', function () {
      const queries = getOptionBasedQueries('filter', 'recent', [
        ...savedQueries,
        ...savedQueries,
        ...savedQueries,
        { _lastExecuted: new Date() },
        { _lastExecuted: new Date() },
      ]);
      expect(queries.length).to.equal(1);
    });

    const optionNames = [
      'filter',
      'project',
      'sort',
      'collation',
      'hint',
    ] as const;
    for (const name of optionNames) {
      it(`maps query for ${name}`, function () {
        const queries = getOptionBasedQueries(name, 'recent', savedQueries);

        // For filter, we include all the query properties and for the rest
        // we only include that specific option.
        const queryProperties =
          name === 'filter'
            ? Object.fromEntries(
                Object.entries(savedQueries[0]).filter(
                  ([key]) => key !== '_lastExecuted'
                )
              )
            : {
                [name]: savedQueries[0][name],
              };

        expect(queries).to.deep.equal([
          {
            lastExecuted: savedQueries[0]._lastExecuted,
            queryProperties,
            type: 'recent',
          },
        ]);
      });
    }
  });

  describe('dropping a field dragged from the document list', function () {
    function dataTransferWithField(field: string, value: unknown) {
      const store: Record<string, string> = Object.create(null) as Record<
        string,
        string
      >;
      const dataTransfer = {
        dropEffect: 'none',
        get types() {
          return Object.keys(store);
        },
        setData(type: string, data: string) {
          store[type] = data;
        },
        getData(type: string) {
          return store[type] ?? '';
        },
      };
      // Built with the same helper the document list uses, so that the two
      // sides of the drag cannot drift apart.
      DocumentList.setDraggedDocumentField(
        dataTransfer as unknown as DataTransfer,
        { field, value }
      );
      return dataTransfer;
    }

    it('adds the dropped field to the filter', async function () {
      const onFilterChange = sinon.spy();
      await renderOptionEditor({ onFilterChange });

      fireEvent.drop(screen.getByRole('textbox'), {
        dataTransfer: dataTransferWithField('customer.address.city', 'London'),
      });

      expect(onFilterChange).to.have.been.calledOnceWith({
        type: 'addDistinctValue',
        payload: { field: 'customer.address.city', value: 'London' },
      });
    });

    it('accepts the drag so that the browser delivers the drop', async function () {
      const onFilterChange = sinon.spy();
      await renderOptionEditor({ onFilterChange });

      const dataTransfer = dataTransferWithField('status', 'shipped');
      const dragOver = fireEvent.dragOver(screen.getByRole('textbox'), {
        dataTransfer,
      });

      // fireEvent returns false when a handler called preventDefault, which is
      // what tells the browser this is a valid drop target.
      expect(dragOver).to.equal(false);
      expect(dataTransfer.dropEffect).to.equal('copy');
    });

    it('ignores drops that did not come from the document list', async function () {
      const onFilterChange = sinon.spy();
      await renderOptionEditor({ onFilterChange });

      fireEvent.drop(screen.getByRole('textbox'), {
        dataTransfer: {
          types: ['text/plain'],
          getData: () => 'some pasted text',
        },
      });

      expect(onFilterChange).to.not.have.been.called;
    });

    it('does not accept dropped fields on query options other than the filter', async function () {
      const onFilterChange = sinon.spy();
      await renderOptionEditor({ optionName: 'sort', onFilterChange });

      fireEvent.drop(screen.getByRole('textbox'), {
        dataTransfer: dataTransferWithField('status', 'shipped'),
      });

      expect(onFilterChange).to.not.have.been.called;
    });
  });
});
