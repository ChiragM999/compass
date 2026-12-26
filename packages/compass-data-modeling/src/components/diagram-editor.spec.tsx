import React from 'react';
import { expect } from 'chai';
import sinon from 'sinon';
import { UUID } from 'bson';
import {
  act,
  createDefaultConnectionInfo,
  fireEvent,
  userEvent,
  within,
  createPluginTestHelpers,
  screen,
  waitFor,
} from '@mongodb-js/testing-library-compass';
import {
  DrawerAnchor,
  type DiagramProps,
  DiagramProvider,
  ThemeProvider,
  type Theme,
} from '@mongodb-js/compass-components';
import type { DataModelingStore } from '../../test/setup-store';
import type {
  Edit,
  MongoDBDataModelDescription,
  StaticModel,
} from '../services/data-model-storage';
import { DataModelingWorkspaceTab } from '..';
import {
  addCollection,
  applyEdit,
  deleteCollection,
  openDiagram,
  redoEdit,
  renameCollection,
  selectCollection,
  undoEdit,
  DiagramActionTypes,
} from '../store/diagram';
import { type AnalysisOptions, startAnalysis } from '../store/analysis-process';
import DiagramEditor from './diagram-editor';
import DiagramEditorSidePanel from './drawer/diagram-editor-side-panel';

const mockConnections = [
  { ...createDefaultConnectionInfo(), id: 'connection1' },
  { ...createDefaultConnectionInfo(), id: 'connection2' },
];

const storageItems: MongoDBDataModelDescription[] = [
  {
    id: 'existing-diagram-id',
    name: 'One',
    createdAt: '2023-10-01T00:00:00.000Z',
    updatedAt: '2023-10-03T00:00:00.000Z',
    edits: [
      {
        id: 'edit-id-1',
        timestamp: '2023-10-02T00:00:00.000Z',
        type: 'SetModel',
        model: {
          collections: [
            {
              ns: 'db1.collection1',
              indexes: [],
              displayPosition: [50, 50],
              shardKey: {},
              fieldData: { bsonType: 'object' },
            },
            {
              ns: 'db1.collection2',
              indexes: [],
              displayPosition: [150, 150],
              shardKey: {},
              fieldData: { bsonType: 'object' },
            },
          ],
          relationships: [],
        },
      },
    ],
    connectionId: null,
    database: 'db1',
  },
  {
    id: 'new-diagram-id',
    name: 'Two',
    createdAt: '2023-10-01T00:00:00.000Z',
    updatedAt: '2023-10-03T00:00:00.000Z',
    edits: [
      {
        id: 'edit-id-1',
        timestamp: '2023-10-02T00:00:00.000Z',
        type: 'SetModel',
        model: {
          collections: [
            {
              ns: 'db1.collection1',
              indexes: [],
              displayPosition: [0, 0],
              shardKey: {},
              fieldData: { bsonType: 'object' },
            },
            {
              ns: 'db1.collection2',
              indexes: [],
              displayPosition: [0, 0],
              shardKey: {},
              fieldData: { bsonType: 'object' },
            },
          ],
          relationships: [],
        },
      },
    ],
    connectionId: null,
    database: 'db1',
  },
];

const MockDiagram = ({ nodes }: DiagramProps) => (
  <div data-testid="mock-diagram">
    {nodes
      .filter((node) => node.selected || node.borderVariant === 'preview')
      .map((node) => (
        <span
          key={node.id}
          data-selected={node.selected || undefined}
          data-marked={node.borderVariant === 'preview' || undefined}
        >
          {node.title}
        </span>
      ))}
  </div>
);

const renderDiagramEditor = async ({
  existingDiagram,
  newDiagram,
  theme = 'Light',
  withDrawer = false,
}: (
  | {
      existingDiagram: MongoDBDataModelDescription;
      newDiagram?: never;
    }
  | {
      newDiagram: {
        name: string;
        database: string;
        connectionId: string;
        collections: string[];
        analysisOptions: AnalysisOptions;
      };
      existingDiagram?: never;
    }
) & { theme?: Theme; withDrawer?: boolean }) => {
  const mockDataModelStorage = {
    status: 'READY',
    error: null,
    items: storageItems,
    save: () => {
      return Promise.resolve(false);
    },
    delete: () => {
      return Promise.resolve(false);
    },
    loadAll: () => Promise.resolve(storageItems),
    load: (id: string) => {
      return Promise.resolve(storageItems.find((x) => x.id === id) ?? null);
    },
  };

  const { renderWithActiveConnection } = createPluginTestHelpers(
    DataModelingWorkspaceTab.provider.withMockServices({
      services: {
        dataModelStorage: mockDataModelStorage,
      },
    }),
    {
      namespace: 'foo.bar',
    }
  );
  const {
    plugin: { store },
  } = await renderWithActiveConnection(
    <ThemeProvider theme={{ theme, enabled: true }}>
      <DrawerAnchor>
        <DiagramProvider>
          <DiagramEditor
            // We need to stub the Diagram component because the imported one is
            // not bundled for CJS correctly and will throw on render
            DiagramComponent={MockDiagram}
          />
          {withDrawer && <DiagramEditorSidePanel />}
        </DiagramProvider>
      </DrawerAnchor>
    </ThemeProvider>,
    mockConnections[0],
    {
      connections: mockConnections,
      connectFn: () => {
        return {
          isConnected: () => true,
          sample: () =>
            Promise.resolve([
              {
                _id: 'doc1',
              },
              {
                _id: 'doc2',
              },
            ]),
        };
      },
    }
  );
  if (existingDiagram) store.dispatch(openDiagram(existingDiagram));
  if (newDiagram)
    store.dispatch(
      startAnalysis(
        newDiagram.name,
        newDiagram.connectionId,
        newDiagram.database,
        newDiagram.collections,
        newDiagram.analysisOptions
      )
    );

  return { store };
};

describe('DiagramEditor', function () {
  let store: DataModelingStore;

  context('with existing diagram', function () {
    beforeEach(async function () {
      const result = await renderDiagramEditor({
        existingDiagram: storageItems[0],
      });
      store = result.store;

      // wait till the editor is loaded
      await waitFor(() => {
        expect(screen.getByTestId('model-preview')).to.be.visible;
      });
    });

    it('opens the original map without view controls for a small diagram', function () {
      expect(screen.getByTestId('mock-diagram')).to.be.visible;
      expect(screen.queryByRole('tab', { name: 'Follow links' })).not.to.exist;
    });

    it('does not show the banner', function () {
      expect(screen.queryByText('Worried about your data?')).not.to.exist;
    });

    it('shows a failed save of an edit and offers to retry it', async function () {
      const { id } = storageItems[0];
      const saveFinished = (saved: boolean) =>
        store.dispatch({
          type: DiagramActionTypes.SAVE_FINISHED,
          id,
          saved,
          time: 0,
        });
      saveFinished(false);
      expect(await screen.findByText('Diagram open. Save failed.')).to.be
        .visible;
      expect(screen.getByRole('button', { name: 'Retry save' })).to.be.visible;
      expect(screen.queryByRole('button', { name: 'Show log' })).not.to.exist;
      saveFinished(true);
      await waitFor(() => {
        expect(screen.queryByText('Diagram open. Save failed.')).not.to.exist;
      });
    });

    it('does not change the position of the nodes', function () {
      const state = store.getState();

      expect(state.diagram?.edits.current).to.have.lengthOf(1);
      expect(state.diagram?.edits.current[0].type).to.equal('SetModel');
      const initialEdit = state.diagram?.edits.current[0] as Extract<
        Edit,
        { type: 'SetModel' }
      >;
      const storedEdit = storageItems[0].edits[0] as Extract<
        Edit,
        { type: 'SetModel' }
      >;
      expect(initialEdit.model?.collections[0].displayPosition).to.deep.equal(
        storedEdit.model.collections[0].displayPosition
      );
      expect(initialEdit.model?.collections[1].displayPosition).to.deep.equal(
        storedEdit.model.collections[1].displayPosition
      );
    });
  });

  context('with a new diagram', function () {
    beforeEach(async function () {
      const result = await renderDiagramEditor({
        newDiagram: {
          name: 'New Diagram',
          database: 'test',
          connectionId: 'connection1',
          collections: ['collection1', 'collection2'],
          analysisOptions: {
            automaticallyInferRelations: false,
            samplingOptions: {
              sampleSize: 100,
              allDocuments: false,
            },
          },
        },
      });
      store = result.store;

      // wait till the editor is loaded
      await waitFor(() => {
        expect(screen.getByTestId('model-preview')).to.be.visible;
      });
    });
  });
});

function getLargeDiagram(collectionCount = 62): MongoDBDataModelDescription {
  const names = [
    'orders',
    'customers',
    ...Array.from({ length: collectionCount - 2 }, (_, i) => `item${i}`),
  ];
  const collections: StaticModel['collections'] = names.map((name, i) => ({
    ns: 'db.' + name,
    indexes: [],
    displayPosition: [i * 120, 0],
    fieldData: {
      bsonType: 'object',
      properties: {
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, field) => [
            'field' + field,
            { bsonType: 'string' },
          ])
        ),
        _id: { bsonType: 'objectId' },
        ref: { bsonType: 'objectId' },
      },
    },
  }));
  const relationship = (
    from: string,
    to: string
  ): StaticModel['relationships'][number] => ({
    id: `${from}-${to}`,
    isInferred: false,
    relationship: [
      { ns: 'db.' + from, fields: ['ref'], cardinality: null },
      { ns: 'db.' + to, fields: ['_id'], cardinality: null },
    ],
  });
  return {
    ...storageItems[0],
    database: 'db',
    edits: [
      {
        type: 'SetModel',
        id: 'large-model',
        timestamp: storageItems[0].updatedAt,
        model: {
          collections,
          relationships: [
            ...names.slice(1, 9).map((name) => relationship('orders', name)),
            relationship('customers', 'orders'),
            relationship('item0', 'orders'),
            relationship('item1', 'customers'),
            relationship('orders', 'orders'),
          ],
        },
      },
    ],
  };
}

function stubPngCanvas() {
  const canvas = document.createElement('canvas');
  const fillText = sinon.stub();
  Object.defineProperties(canvas, {
    getContext: {
      value: () => ({
        arc: sinon.stub(),
        beginPath: sinon.stub(),
        bezierCurveTo: sinon.stub(),
        fill: sinon.stub(),
        fillRect: sinon.stub(),
        fillText,
        measureText: (value: string) => ({ width: value.length * 7 }),
        moveTo: sinon.stub(),
        roundRect: sinon.stub(),
        scale: sinon.stub(),
        stroke: sinon.stub(),
      }),
    },
    toBlob: {
      value: (callback: BlobCallback) =>
        callback(new Blob([], { type: 'image/png' })),
    },
  });
  const create = sinon
    .stub(document, 'createElement')
    .value((name: string, options?: ElementCreationOptions) =>
      name === 'canvas'
        ? canvas
        : document.createElementNS(
            'http://www.w3.org/1999/xhtml',
            name,
            options
          )
    );
  const url = sinon.stub(window, 'URL').value(
    class extends window.URL {
      static createObjectURL() {
        return 'blob:view';
      }
      static revokeObjectURL() {}
    }
  );
  const download = sinon.stub(window.HTMLAnchorElement.prototype, 'click');
  return {
    fillText,
    download,
    restore() {
      download.restore();
      url.restore();
      create.restore();
    },
  };
}

describe('Large diagram editor', function () {
  for (const theme of ['Light', 'Dark'] satisfies Theme[]) {
    it(`renders Follow links and Overview in the ${theme} theme and mounts Full map on request`, async function () {
      await renderDiagramEditor({ existingDiagram: getLargeDiagram(), theme });
      const center = screen.getByTestId('diagram-center-box');
      expect(center).to.have.attr(
        'aria-label',
        'orders, links to 8, linked from 2'
      );
      expect(screen.getAllByTestId('diagram-center-field')).to.have.length(12);
      expect(
        screen
          .getAllByTestId('diagram-center-field')
          .slice(0, 2)
          .map((row) => row.firstElementChild?.textContent)
      ).to.deep.equal(['_id', 'ref']);
      expect(screen.getByRole('button', { name: '30 more fields' })).to.be
        .visible;
      expect(screen.queryByTestId('mock-diagram')).not.to.exist;
      userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
      expect(screen.getByRole('region', { name: 'Diagram overview' })).to.be
        .visible;
      const ordersGroup = screen.getByRole('button', {
        name: /^Group orders,/,
      });
      userEvent.hover(ordersGroup);
      const linkedGroup = screen.getByRole('button', {
        name: /^Group customers,/,
      });
      expect(linkedGroup).to.have.attr('data-linked', 'true');
      expect(linkedGroup).not.to.have.attr('data-dimmed');
      expect(
        screen.getByRole('button', { name: /^Group No links,/ })
      ).to.have.attr('data-dimmed', 'true');
      userEvent.click(ordersGroup);
      expect(screen.getAllByTestId('diagram-group-collection')[0]).to.have.attr(
        'title',
        'orders'
      );
      expect(screen.getByTestId('diagram-linked-group')).to.have.attr(
        'data-group',
        'collection:db.customers'
      );
      const allGroups = screen.getByRole('button', { name: 'All groups' });
      expect(allGroups).to.have.text('‹ All groups');
      userEvent.click(allGroups);
      userEvent.type(
        screen.getByRole('textbox', { name: 'Search all collections' }),
        'customers'
      );
      userEvent.click(screen.getByTestId('diagram-collection-row'));
      expect(screen.getByTestId('diagram-center-box')).to.have.attr(
        'data-namespace',
        'db.customers'
      );
      expect(document.activeElement).to.equal(
        screen.getByTestId('diagram-center-box')
      );
      userEvent.click(screen.getByRole('tab', { name: 'Full map' }));
      expect(screen.getByTestId('mock-diagram')).to.be.visible;
      userEvent.click(screen.getByRole('tab', { name: 'Follow links' }));
      expect(screen.getByTestId('diagram-center-box')).to.have.attr(
        'data-namespace',
        'db.customers'
      );
    });
  }

  it('pages, follows with the keyboard, supports rapid navigation, and goes back', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    const outgoing = screen.getByTestId('diagram-follow-outgoing');
    expect(
      within(outgoing).getAllByTestId('diagram-outgoing-box')
    ).to.have.length(5);
    userEvent.click(screen.getByTestId('diagram-outgoing-next'));
    expect(
      within(outgoing).getAllByTestId('diagram-outgoing-box')
    ).to.have.length(3);
    userEvent.click(screen.getByTestId('diagram-outgoing-previous'));
    const center = screen.getByTestId('diagram-center-box');
    center.focus();
    fireEvent.keyDown(center, { key: 'ArrowLeft' });
    expect(document.activeElement).to.equal(
      within(outgoing).getAllByTestId('diagram-outgoing-box')[0]
    );
    userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.customers'
    );
    expect(document.activeElement).to.equal(
      screen.getByTestId('diagram-center-box')
    );
    expect(screen.getAllByTestId('diagram-incoming-box')[0]).to.have.attr(
      'data-previous',
      'true'
    );
    userEvent.click(screen.getAllByTestId('diagram-outgoing-box')[0]);
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.orders'
    );
    fireEvent.keyDown(screen.getByTestId('diagram-center-box'), {
      key: 'Backspace',
    });
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.customers'
    );
    userEvent.click(screen.getAllByTestId('diagram-trail-step')[0]);
    expect(screen.getAllByTestId('diagram-trail-step')).to.have.length(1);
    expect(document.activeElement).to.equal(
      screen.getByTestId('diagram-center-box')
    );
  });

  it('restores middle-card focus after a list row, Back, and a trail step', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });

    function expectCenter(namespace: string) {
      const center = screen.getByTestId('diagram-center-box');
      expect(center).to.have.attr('data-namespace', namespace);
      expect(document.activeElement).to.equal(center);
    }

    userEvent.click(
      screen.getByRole('button', { name: /^customers, .* links$/ })
    );
    expectCenter('db.customers');
    userEvent.click(screen.getByTestId('diagram-follow-back'));
    expectCenter('db.orders');
    userEvent.click(
      screen.getByRole('button', { name: /^customers, .* links$/ })
    );
    userEvent.click(
      within(screen.getByTestId('diagram-follow-incoming')).getByRole(
        'button',
        { name: /^orders/ }
      )
    );
    userEvent.click(screen.getAllByTestId('diagram-trail-step')[1]);
    expectCenter('db.customers');
  });

  it('tracks rename, addition, undo and redo while preserving the original trail', async function () {
    const { store } = await renderDiagramEditor({
      existingDiagram: getLargeDiagram(),
    });
    userEvent.click(screen.getAllByTestId('diagram-outgoing-box')[0]);
    await act(() =>
      store.dispatch(renameCollection('db.customers', 'db.clients'))
    );
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.clients'
    );
    expect(screen.getAllByTestId('diagram-trail-step')[1]).to.have.text(
      'clients'
    );
    await act(() => store.dispatch(undoEdit()));
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.customers'
    );
    await act(() => store.dispatch(redoEdit()));
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.clients'
    );
    await act(() => store.dispatch(addCollection('db.added', [0, 0])));
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.added'
    );
    await act(() => store.dispatch(undoEdit()));
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.clients'
    );
    await act(() => store.dispatch(deleteCollection('db.clients')));
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.orders'
    );
    expect(screen.getAllByTestId('diagram-trail-step')).to.have.length(1);
  });

  it('keeps the open drawer on the centered collection after collection edits', async function () {
    const { store } = await renderDiagramEditor({
      existingDiagram: getLargeDiagram(),
      withDrawer: true,
    });

    async function expectCollection(name: string) {
      expect(screen.getByTestId('diagram-center-box')).to.have.attr(
        'data-namespace',
        'db.' + name
      );
      await waitFor(() =>
        expect(screen.getByLabelText('Name')).to.have.value(name)
      );
    }

    userEvent.click(screen.getByTestId('diagram-center-box'));
    await expectCollection('orders');
    await act(() => store.dispatch(addCollection('db.draft', [0, 0])));
    await expectCollection('draft');
    await act(() => store.dispatch(renameCollection('db.draft', 'db.added')));
    await expectCollection('added');
    await act(() => store.dispatch(undoEdit()));
    await expectCollection('orders');
    await act(() => store.dispatch(redoEdit()));
    await expectCollection('added');
    await act(() => store.dispatch(deleteCollection('db.added')));
    await expectCollection('orders');
  });

  it('keeps arrow keys in the scrollable Fields region', async function () {
    const diagram = getLargeDiagram();
    const setup = diagram.edits[0];
    if (setup.type !== 'SetModel') throw new Error('Expected a model');
    const base = setup.model.relationships[0];
    setup.model.relationships.push(
      ...Array.from(
        { length: 13 },
        (_, i): StaticModel['relationships'][number] => ({
          ...base,
          id: 'extra' + i,
          relationship: [
            { ...base.relationship[0], fields: ['field' + i] },
            base.relationship[1],
          ],
        })
      )
    );
    await renderDiagramEditor({ existingDiagram: diagram });
    const fields = screen.getByRole('group', { name: 'Fields' });
    expect(fields).to.have.attr('data-scrollable', 'true');
    fields.focus();
    expect(fireEvent.keyDown(fields, { key: 'ArrowDown' })).to.equal(true);
    expect(document.activeElement).to.equal(fields);
    expect(fireEvent.keyDown(fields, { key: 'ArrowUp' })).to.equal(true);
  });

  it('moves from the search box to the first match and centers it on Enter', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    const search = screen.getByRole('textbox', { name: 'Find a collection' });
    userEvent.type(search, 'customers');
    const row = screen.getByTestId('diagram-collection-row');
    expect(row).to.have.attr('title', 'customers');
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).to.equal(row);
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.customers'
    );
    expect(document.activeElement).to.equal(
      screen.getByTestId('diagram-center-box')
    );
  });

  it('fits the drawing in a compact pane and stacks the cards below 420 px', async function () {
    let resize: ((width: number) => void) | undefined;
    const observer = sinon.stub(globalThis, 'ResizeObserver').value(
      class implements ResizeObserver {
        private readonly callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }
        observe(target: Element) {
          if (target.getAttribute('data-testid') !== 'diagram-link-drawing')
            return;
          resize = (width) =>
            this.callback(
              [
                {
                  target,
                  contentRect: new DOMRect(0, 0, width, 510),
                  borderBoxSize: [],
                  contentBoxSize: [],
                  devicePixelContentBoxSize: [],
                },
              ],
              this
            );
        }
        unobserve() {}
        disconnect() {}
      }
    );
    try {
      const diagram = getLargeDiagram();
      const setup = diagram.edits[0];
      if (setup.type !== 'SetModel') throw new Error('Expected a model');
      const longFields = {
        outgoing: 'destinationId'.repeat(20),
        incoming: 'sourceOwnerId'.repeat(20),
      };
      setup.model.relationships[0].relationship[0].fields = [
        longFields.outgoing,
      ];
      setup.model.relationships[8].relationship[0].fields = [
        longFields.incoming,
      ];
      const orders = setup.model.collections[0];
      orders.fieldData.properties = {
        [longFields.outgoing]: { bsonType: 'objectId' },
        ...orders.fieldData.properties,
      };
      await renderDiagramEditor({ existingDiagram: diagram });
      if (!resize) throw new Error('Missing resize observer');
      const resizeDrawing = resize;
      act(() => resizeDrawing(540));
      const canvas = screen.getByTestId('diagram-link-canvas');
      expect(canvas).to.have.attr('data-layout', 'compact');
      for (const [side, name] of Object.entries(longFields)) {
        const column = screen.getByTestId(`diagram-follow-${side}`);
        expect(getComputedStyle(column).gridTemplateColumns).to.equal(
          'minmax(0, 1fr)'
        );
        const field = within(column).getByTitle(name);
        expect(getComputedStyle(field).textOverflow).to.equal('ellipsis');
        expect(getComputedStyle(field).minWidth).to.match(/^0(?:px)?$/);
        expect(
          getComputedStyle(field.closest('button') ?? field).justifyContent
        ).to.equal('center');
      }
      expect(
        getComputedStyle(screen.getByTestId('diagram-link-drawing')).overflowX
      ).to.equal('hidden');
      act(() => resizeDrawing(419));
      expect(canvas).to.have.attr('data-layout', 'stacked');
      expect(screen.queryByTestId('diagram-link-line')).not.to.exist;
    } finally {
      observer.restore();
    }
  });

  it('shows the linking field, orders outgoing cards by their rows, and highlights the curve and row', async function () {
    const diagram = getLargeDiagram();
    const setup = diagram.edits[0];
    if (setup.type !== 'SetModel') throw new Error('Expected a model');
    const base = setup.model.relationships[0];
    base.relationship[0].fields = ['field0'];
    setup.model.relationships.push(
      ...[3, 5].map((i): StaticModel['relationships'][number] => ({
        ...base,
        id: 'extra' + i,
        relationship: [
          { ...base.relationship[0], fields: ['field' + i] },
          base.relationship[1],
        ],
      }))
    );
    const incoming = setup.model.relationships[8];
    incoming.relationship[0].fields = ['ownerId'];
    incoming.relationship[1].fields = ['field1'];
    await renderDiagramEditor({ existingDiagram: diagram });

    const first = screen.getAllByTestId('diagram-outgoing-box')[0];
    expect(first).to.have.attr('data-namespace', 'db.customers');
    expect(first.title.split('\n')).to.deep.equal([
      'customers',
      'field0',
      'field3',
      'field5',
    ]);
    expect(within(first).getByText('field0')).to.be.visible;
    expect(within(first).getByText('+2')).to.be.visible;
    expect(first.title).not.to.include('_id');
    const incomingCard = screen
      .getAllByTestId('diagram-incoming-box')
      .find((box) => box.dataset.namespace === 'db.customers');
    if (!incomingCard) throw new Error('Missing incoming card');
    expect(within(incomingCard).getByText('ownerId')).to.be.visible;
    expect(incomingCard.title).not.to.include('field1');

    function line(side: string) {
      return screen
        .getAllByTestId('diagram-link-line')
        .find((row) => row.dataset.linkKey === `${side}:db.customers`);
    }
    await waitFor(() => {
      expect(line('outgoing')).to.have.attr('data-anchor-field', '["field0"]');
      expect(line('incoming')).to.have.attr('data-anchor-field', '["field1"]');
    });
    userEvent.hover(first);
    expect(line('outgoing')).to.have.attr('data-active', 'true');
    expect(line('incoming')).not.to.have.attr('data-active');
    const row = screen
      .getAllByTestId('diagram-center-field')
      .find((field) => field.dataset.centerField === '["field0"]');
    expect(row).to.have.attr('data-active', 'true');
  });

  it('highlights the linked nested path independently of a dotted name', async function () {
    const diagram = getLargeDiagram();
    const setup = diagram.edits[0];
    if (setup.type !== 'SetModel') throw new Error('Expected a model');
    setup.model.collections[0].fieldData = {
      bsonType: 'object',
      properties: {
        _id: { bsonType: 'objectId' },
        'billing.id': { bsonType: 'objectId' },
        billing: {
          bsonType: 'object',
          properties: { id: { bsonType: 'objectId' } },
        },
      },
    };
    setup.model.relationships[0].relationship[0].fields = ['billing', 'id'];
    await renderDiagramEditor({ existingDiagram: diagram });

    const fields = within(screen.getByRole('group', { name: 'Fields' }));
    const nested = fields
      .getByText('billing.id')
      .closest('[data-center-field]');
    const literal = fields
      .getByText('"billing.id"')
      .closest('[data-center-field]');
    expect(nested).to.have.attr('data-link-field', 'true');
    expect(literal).not.to.have.attr('data-link-field');
  });

  it('keeps overview collection cards compact in a small group', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    userEvent.click(screen.getByRole('button', { name: /^Group orders,/ }));
    const card = screen.getAllByTestId('diagram-group-collection')[0];
    expect(getComputedStyle(card).height).not.to.include('340px');
    expect(getComputedStyle(card).display).not.to.equal('flex');
  });

  it('opens Full map centered on a marked collection at 60 percent without selecting it', async function () {
    const { store } = await renderDiagramEditor({
      existingDiagram: getLargeDiagram(),
    });
    userEvent.click(
      screen.getByRole('button', { name: /^customers, .* links$/ })
    );
    userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    act(() => {
      store.dispatch(selectCollection('db.orders'));
    });
    userEvent.click(screen.getByRole('tab', { name: 'Full map' }));
    const container = screen.getByRole('region', { name: 'Full map' });
    const map = '_diagram' in container ? container._diagram : undefined;
    if (
      !map ||
      typeof map !== 'object' ||
      !('setCenter' in map) ||
      typeof map.setCenter !== 'function' ||
      !('fitView' in map) ||
      typeof map.fitView !== 'function'
    ) {
      throw new Error('Missing the diagram viewport');
    }
    const center = sinon.stub(map, 'setCenter').resolves(true);
    const fit = sinon.stub(map, 'fitView').resolves(true);
    try {
      await waitFor(() =>
        expect(center).to.have.been.calledOnceWithExactly(242, 32, {
          zoom: 0.6,
        })
      );
      expect(fit).not.to.have.been.called;
      const marked = within(screen.getByTestId('mock-diagram')).getByText(
        'customers'
      );
      expect(marked).to.have.attr('data-marked', 'true');
      expect(marked).not.to.have.attr('data-selected');
      expect(store.getState().diagram?.selectedItems).to.equal(null);
      const edits = store.getState().diagram?.edits.current;
      userEvent.keyboard('{Delete}{Backspace}');
      expect(store.getState().diagram?.edits.current).to.equal(edits);
    } finally {
      center.restore();
      fit.restore();
    }
  });

  it('clears the Follow links trail and selection when a delete takes the model down to 60 collections', async function () {
    const { store } = await renderDiagramEditor({
      existingDiagram: getLargeDiagram(),
    });
    await act(() => store.dispatch(deleteCollection('db.item59')));
    expect(screen.getByTestId('diagram-center-box')).to.be.visible;
    await act(() => store.dispatch(deleteCollection('db.orders')));
    expect(screen.getByTestId('mock-diagram')).to.be.visible;
    expect(store.getState().diagram?.navigation).to.equal(undefined);
    expect(store.getState().diagram?.selectedItems).to.equal(null);
    const edits = store.getState().diagram?.edits.current;
    userEvent.keyboard('{Delete}{Backspace}');
    expect(store.getState().diagram?.edits.current).to.equal(edits);
    await act(() =>
      store.dispatch(renameCollection('db.customers', 'db.clients'))
    );
    expect(store.getState().diagram?.selectedItems).to.equal(null);
    expect(store.getState().diagram?.edits.current.at(-1)).to.include({
      type: 'RenameCollection',
      fromNS: 'db.customers',
      toNS: 'db.clients',
    });
  });

  it('uses Backspace for navigation and leaves collections intact in Follow links and Overview', async function () {
    const { store } = await renderDiagramEditor({
      existingDiagram: getLargeDiagram(),
    });
    userEvent.click(
      screen.getByRole('button', { name: /^customers, .* links$/ })
    );
    const edits = store.getState().diagram?.edits.current;
    userEvent.keyboard('{Delete}{Backspace}');
    expect(screen.getByTestId('diagram-center-box')).to.have.attr(
      'data-namespace',
      'db.orders'
    );
    expect(store.getState().diagram?.edits.current).to.equal(edits);
    userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    userEvent.keyboard('{Delete}{Backspace}');
    expect(screen.getByTestId('diagram-view-overview')).to.be.visible;
    expect(store.getState().diagram?.edits.current).to.equal(edits);
  });

  it('redraws the connector anchor after a field edit without a resize or animation', async function () {
    const diagram = getLargeDiagram();
    const setup = diagram.edits[0];
    if (setup.type !== 'SetModel') throw new Error('Expected a model');
    const link = setup.model.relationships[0];
    link.id = new UUID().toString();
    const query = '(prefers-reduced-motion: reduce)';
    const mediaQuery = window.matchMedia(query);
    const motion = sinon.stub(window, 'matchMedia').callThrough();
    motion.withArgs(query).returns({ ...mediaQuery, matches: true });
    try {
      const { store } = await renderDiagramEditor({ existingDiagram: diagram });
      const line = () =>
        screen
          .getAllByTestId('diagram-link-line')
          .find((item) => item.dataset.linkKey === 'outgoing:db.customers');
      await waitFor(() =>
        expect(line()).to.have.attr('data-anchor-field', '["ref"]')
      );
      await act(() =>
        store.dispatch(
          applyEdit({
            type: 'UpdateRelationship',
            relationship: {
              ...link,
              relationship: [
                { ...link.relationship[0], fields: ['field0'] },
                link.relationship[1],
              ],
            },
          })
        )
      );
      expect(line()).to.have.attr('data-anchor-field', '["field0"]');
    } finally {
      motion.restore();
    }
  });

  it('clears a side-card highlight after following and going Back', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    const side = within(
      screen.getByTestId('diagram-follow-outgoing')
    ).getByRole('button', { name: /^customers/ });
    fireEvent.mouseOver(side);
    expect(
      screen
        .getAllByTestId('diagram-link-line')
        .some((line) => line.dataset.active === 'true')
    ).to.equal(true);
    fireEvent.click(side);
    fireEvent.click(screen.getByTestId('diagram-follow-back'));
    expect(
      screen
        .getAllByTestId('diagram-link-line')
        .some((line) => line.dataset.active === 'true')
    ).to.equal(false);
  });

  it('expands all fields in place and closes the expansion on another collection', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    const toggle = screen.getByTestId('diagram-more-fields');
    userEvent.click(toggle);
    expect(toggle).to.have.text('Fewer fields');
    expect(toggle).to.have.attr('aria-expanded', 'true');
    const fields = screen.getByRole('group', { name: 'Fields' });
    expect(fields).to.have.attr('data-scrollable', 'true');
    expect(screen.getAllByTestId('diagram-center-field')).to.have.length(42);
    const row = within(fields).getByTitle('ref');
    const rowBounds = sinon
      .stub(row, 'getBoundingClientRect')
      .returns(new DOMRect(0, 0, 100, 22));
    const viewBounds = sinon
      .stub(fields, 'getBoundingClientRect')
      .returns(new DOMRect(0, 40, 100, 100));
    try {
      fireEvent.scroll(fields);
      const line = screen
        .getAllByTestId('diagram-link-line')
        .find((item) => item.dataset.linkKey === 'outgoing:db.customers');
      expect(line?.querySelector('circle')).to.have.attr('cy', '40');
    } finally {
      rowBounds.restore();
      viewBounds.restore();
    }
    userEvent.click(toggle);
    expect(toggle).to.have.text('30 more fields');
    expect(screen.getAllByTestId('diagram-center-field')).to.have.length(12);
    userEvent.click(toggle);
    userEvent.click(
      screen.getByRole('button', { name: /^customers, .* links$/ })
    );
    expect(screen.getByTestId('diagram-more-fields')).to.have.attr(
      'aria-expanded',
      'false'
    );
    expect(screen.getAllByTestId('diagram-center-field')).to.have.length(12);
  });

  it('starts drawing relationships on Full map', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    userEvent.click(screen.getByRole('button', { name: 'Add Relationship' }));
    expect(screen.getByRole('region', { name: 'Full map' })).to.be.visible;
    expect(
      screen.getByRole('button', { name: 'Exit Relationship Drawing Mode' })
    ).to.have.attr('aria-pressed', 'true');
  });

  it('exports the current Follow links page without mounting the full map', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    userEvent.click(screen.getByTestId('diagram-outgoing-next'));
    const png = stubPngCanvas();
    try {
      userEvent.click(screen.getByRole('button', { name: 'Export' }));
      expect(
        screen.getByText(
          'Saves the current view. All 62 collections do not fit in one picture.'
        )
      ).to.be.visible;
      userEvent.click(screen.getByRole('radio', { name: 'PNG' }));
      userEvent.click(screen.getByTestId('export-button'));
      await waitFor(() => expect(png.download).to.have.been.calledOnce);
      const link: unknown = png.download.firstCall.thisValue;
      if (!(link instanceof HTMLAnchorElement))
        throw new Error('Missing download link');
      expect(link.download).to.equal('One - Follow links - orders.png');
      expect(png.fillText).to.have.been.calledWith('6-8 of 8');
      expect(png.fillText).not.to.have.been.calledWith('item1');
      expect(screen.queryByTestId('mock-diagram')).not.to.exist;
    } finally {
      png.restore();
    }
  });

  it('exports every member of an open Overview group, including virtualized rows', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram(380) });
    userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    userEvent.click(screen.getByRole('button', { name: /^Group No links,/ }));
    const png = stubPngCanvas();
    try {
      userEvent.click(screen.getByRole('button', { name: 'Export' }));
      expect(
        screen.getByText(
          'Saves the current view. All 380 collections do not fit in one picture.'
        )
      ).to.be.visible;
      userEvent.click(screen.getByRole('radio', { name: 'PNG' }));
      userEvent.click(screen.getByTestId('export-button'));
      await waitFor(() => expect(png.download).to.have.been.calledOnce);
      const link: unknown = png.download.firstCall.thisValue;
      if (!(link instanceof HTMLAnchorElement))
        throw new Error('Missing download link');
      expect(link.download).to.equal('One - Overview - No links.png');
      expect(png.fillText).to.have.been.calledWith('item377');
      expect(screen.queryByTestId('mock-diagram')).not.to.exist;
    } finally {
      png.restore();
    }
  });

  it('exports the entire model as JSON straight from Follow links', async function () {
    await renderDiagramEditor({ existingDiagram: getLargeDiagram() });
    let exported: Blob | undefined;
    const url = sinon.stub(window, 'URL').value(
      class extends window.URL {
        static createObjectURL(blob: Blob) {
          exported = blob;
          return 'blob:diagram';
        }
        static revokeObjectURL() {}
      }
    );
    const download = sinon.stub(window.HTMLAnchorElement.prototype, 'click');
    try {
      userEvent.click(screen.getByRole('button', { name: 'Export' }));
      userEvent.click(screen.getByRole('radio', { name: 'JSON' }));
      userEvent.click(screen.getByTestId('export-button'));
      expect(download).to.have.been.calledOnce;
      const blob = exported;
      if (!blob) throw new Error('No exported model');
      const content = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('JSON export did not contain text'));
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
      const json: unknown = JSON.parse(content);
      if (
        !json ||
        typeof json !== 'object' ||
        !('collections' in json) ||
        !json.collections ||
        typeof json.collections !== 'object' ||
        !('relationships' in json)
      )
        throw new Error('Unexpected JSON export');
      expect(Object.keys(json.collections)).to.have.length(62);
      expect(json.relationships).to.have.length(12);
      expect(screen.queryByTestId('mock-diagram')).not.to.exist;
    } finally {
      download.restore();
      url.restore();
    }
  });
});
