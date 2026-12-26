import { expect } from 'chai';
import sinon from 'sinon';
import type { NodeProps } from '@mongodb-js/compass-components';
import FlightModel from '../../test/fixtures/flights-model.json';
import {
  getExportJsonFromModel,
  getDiagramNodesAndEdges,
} from './export-diagram';

import {
  MAX_OVERVIEW_PNG_CARDS,
  drawCurrentDiagramPng,
  exportCurrentViewToPng,
  getCurrentViewPngName,
  readFullMapPngView,
  type CurrentDiagramPngView,
} from './export-current-diagram-view';

describe('export-diagram', function () {
  context('json export', function () {
    it('should convert a model to JSON', function () {
      const json = getExportJsonFromModel(FlightModel as any);

      const expectedCollections = Object.fromEntries(
        FlightModel.collections
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          .map(({ ns, fieldData, ...rest }) => [
            ns,
            { ns, jsonSchema: fieldData },
          ])
      );
      expect(json.collections).to.deep.equal(expectedCollections);

      expect(json.relationships.length).to.equal(
        FlightModel.relationships.length
      );
    });
  });

  context('getDiagramNodesAndEdges', function () {
    it('should override selected to be false for nodes', function () {
      const originalNodes = [
        {
          id: '1',
          title: 'Node 1',
          type: 'collection' as const,
          position: { x: 0, y: 0 },
          fields: [],
        },
        {
          id: '2',
          title: 'Node 2',
          type: 'collection' as const,
          position: { x: 0, y: 0 },
          fields: [],
        },
      ];
      const diagramInstance = {
        getNodes: () => originalNodes,
        getEdges: () => [],
      };
      const { edges, nodes } = getDiagramNodesAndEdges(diagramInstance);
      expect(nodes).to.deep.equal([
        {
          ...originalNodes[0],
          selected: false,
        },
        {
          ...originalNodes[1],
          selected: false,
        },
      ]);
      expect(edges).to.deep.equal([]);
    });

    it('override selected to false and variant to undefined for nodes.fields', function () {
      const originalNodes = [
        {
          id: '2',
          title: 'Node 2',
          type: 'collection' as const,
          position: { x: 0, y: 0 },
          fields: [
            {
              name: 'field1',
              selected: true,
              variant: 'primary' as const,
            },
            {
              name: 'field2',
            },
          ],
        },
      ];
      const diagramInstance = {
        getNodes: () => originalNodes,
        getEdges: () => [],
      };
      const { edges, nodes } = getDiagramNodesAndEdges(diagramInstance);
      expect(nodes).to.deep.equal([
        {
          ...originalNodes[0],
          fields: [
            {
              ...originalNodes[0].fields[0],
              selected: false,
              variant: undefined,
            },
            {
              ...originalNodes[0].fields[1],
              selected: false,
              variant: undefined,
            },
          ],
          selected: false,
        },
      ]);
      expect(edges).to.deep.equal([]);
    });

    it('override selected and animated to be false for edges', function () {
      const originalEdges = [
        {
          id: 'edge1',
          source: 'node1',
          target: 'node2',
          selected: true,
          markerStart: 'many' as const,
          markerEnd: 'one' as const,
        },
        {
          id: 'edge2',
          source: 'node2',
          target: 'node3',
          markerStart: 'one' as const,
          markerEnd: 'many' as const,
        },
      ];
      const diagramInstance = {
        getNodes: () => [],
        getEdges: () => originalEdges,
      };
      const { edges, nodes } = getDiagramNodesAndEdges(diagramInstance);
      expect(edges).to.deep.equal([
        {
          ...originalEdges[0],
          selected: false,
          animated: false,
        },
        {
          ...originalEdges[1],
          selected: false,
          animated: false,
        },
      ]);
      expect(nodes).to.deep.equal([]);
    });
  });
});

describe('large diagram PNG export', function () {
  function drawing() {
    return {
      arc: sinon.stub(),
      beginPath: sinon.stub(),
      bezierCurveTo: sinon.stub(),
      clip: sinon.stub<[], void>(),
      fill: sinon.stub<[], void>(),
      fillRect: sinon.stub(),
      fillStyle: '',
      fillText: sinon.stub(),
      font: '',
      lineWidth: 1,
      measureText: (value: string) => ({ width: value.length * 7 }),
      moveTo: sinon.stub(),
      rect: sinon.stub(),
      restore: sinon.stub(),
      roundRect: sinon.stub(),
      save: sinon.stub(),
      scale: sinon.stub(),
      stroke: sinon.stub<[path?: Path2D], void>(),
      strokeStyle: '',
      translate: sinon.stub(),
    } satisfies Parameters<typeof drawCurrentDiagramPng>[1];
  }

  it('draws just the current page, with the diagram and collection titles', function () {
    const canvas = { width: 0, height: 0 };
    const context = drawing();
    const view: CurrentDiagramPngView = {
      kind: 'Follow links',
      name: 'orders',
      fields: [
        { id: 'ownerId', label: 'ownerId', type: 'ObjectId', linked: true },
      ],
      fieldCount: 1,
      linkCount: 39,
      selfLinks: 0,
      outgoing: {
        cards: [
          {
            name: 'customers',
            field: 'ownerId',
            extra: 0,
            previous: false,
            anchor: 'ownerId',
          },
        ],
        total: 39,
        start: 5,
      },
      incoming: { cards: [], total: 0, start: 0 },
    };

    drawCurrentDiagramPng(canvas, context, 'Commerce', view, true);
    expect(context.scale).to.have.been.calledOnceWithExactly(2, 2);
    expect(context.fillRect).to.have.been.calledWithExactly(
      0,
      0,
      canvas.width / 2,
      canvas.height / 2
    );
    expect(context.roundRect).to.have.been.calledTwice;
    expect(context.bezierCurveTo).to.have.been.calledOnce;
    expect(context.fillText).to.have.been.calledWith('Commerce');
    expect(context.fillText).to.have.been.calledWith('Follow links · orders');
    expect(context.fillText).to.have.been.calledWith('6-6 of 39');
    expect(getCurrentViewPngName('Commerce', view)).to.equal(
      'Commerce - Follow links - orders.png'
    );
  });

  it('draws all 380 group members and caps oversized lists', function () {
    const entries = Array.from({ length: 430 }, (_, i) => ({
      label: `Collection ${i + 1}`,
      detail: '2 links',
    }));
    const context = drawing();
    const canvas = { width: 0, height: 0 };
    drawCurrentDiagramPng(
      canvas,
      context,
      'Commerce',
      {
        kind: 'Overview',
        name: 'Orders',
        sections: [
          { heading: 'Orders', cards: entries.slice(0, 380), total: 380 },
        ],
      },
      false
    );
    expect(context.roundRect.callCount).to.equal(380);
    expect(context.fillText).to.have.been.calledWith('Collection 380');
    expect(canvas.width * canvas.height).to.be.lessThan(16_000_000);

    context.roundRect.resetHistory();
    context.fillText.resetHistory();
    drawCurrentDiagramPng(
      canvas,
      context,
      'Commerce',
      {
        kind: 'Overview',
        sections: [
          { heading: 'Collections', cards: entries, total: entries.length },
        ],
      },
      false
    );
    expect(context.roundRect.callCount).to.equal(MAX_OVERVIEW_PNG_CARDS);
    expect(context.fillText).to.have.been.calledWith('Showing 400 of 430');
    expect(context.fillText).not.to.have.been.calledWith('Collection 401');
  });

  it('captures the live Full map viewport and clips nodes to it', function () {
    const preview = document.createElement('div');
    Object.defineProperties(preview, {
      clientWidth: { value: 500 },
      clientHeight: { value: 300 },
    });
    preview.innerHTML = `
      <div class="react-flow__viewport">
        <div class="react-flow__node" data-id="orders"></div>
        <div class="react-flow__node" data-id="far-away"></div>
      </div>
      <div class="react-flow__minimap"><div class="react-flow__node" data-id="minimap"></div></div>
    `;
    const getNode = sinon.spy((id: string): NodeProps => ({
      id,
      type: 'collection',
      title: id,
      fields: [],
      position: { x: id === 'orders' ? 100 : 4000, y: 0 },
    }));
    const view = readFullMapPngView(preview, {
      getNode,
      getViewport: () => ({ x: -30, y: 22, zoom: 0.6 }),
    });
    if (!view) throw new Error('Missing map view');
    const context = drawing();
    const canvas = { width: 0, height: 0 };
    drawCurrentDiagramPng(canvas, context, 'Commerce', view, false);
    expect(getNode).not.to.have.been.calledWith('minimap');
    expect(context.rect).to.have.been.calledWithExactly(0, 60, 500, 300);
    expect(context.roundRect).to.have.been.calledOnce;
    expect(context.fillText).to.have.been.calledWith('orders');
    expect(context.fillText).not.to.have.been.calledWith('far-away');
    expect(getCurrentViewPngName('Commerce', view)).to.equal(
      'Commerce - Full map.png'
    );
  });

  it('does not download a PNG canceled while encoding', async function () {
    const canvas = document.createElement('canvas');
    Object.defineProperty(canvas, 'getContext', { value: () => drawing() });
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
    const encoding = Promise.withResolvers<BlobCallback>();
    const toBlob = sinon
      .stub(canvas, 'toBlob')
      .callsFake((callback) => encoding.resolve(callback));
    const download = sinon.stub(window.HTMLAnchorElement.prototype, 'click');
    try {
      const controller = new AbortController();
      const result = exportCurrentViewToPng(
        'Commerce',
        {
          kind: 'Overview',
          sections: [],
        },
        false,
        controller.signal
      ).catch((error: unknown) => error);
      const finish = await encoding.promise;
      controller.abort();
      finish(new Blob([], { type: 'image/png' }));
      expect(await result).to.equal(controller.signal.reason);
      expect(download).not.to.have.been.called;
      expect(canvas.width).to.equal(0);
    } finally {
      download.restore();
      toBlob.restore();
      create.restore();
    }
  });
});
