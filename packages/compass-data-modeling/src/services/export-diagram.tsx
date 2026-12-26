import React, { useEffect, useRef } from 'react';
import ReactDOM from 'react-dom';
import { toPng } from 'html-to-image';
import type { DiagramInstance } from '@mongodb-js/compass-components';
import {
  rafraf,
  spacing,
  Diagram,
  DiagramProvider,
  getNodesBounds,
  getViewportForBounds,
  useDiagram,
} from '@mongodb-js/compass-components';
import { abortable } from '@mongodb-js/compass-events';
import { mapFieldDataToJsonSchema } from '../utils/utils';
import type { StaticModel } from './data-model-storage';

type DiagramExportSource = Pick<DiagramInstance, 'getNodes' | 'getEdges'>;

function moveSvgDefsToViewportElement(
  container: Element,
  targetElement: Element
) {
  const markerDef = container.querySelector('svg defs');
  if (!markerDef) {
    return;
  }
  const diagramSvgElements = targetElement.querySelectorAll('svg');
  diagramSvgElements.forEach((svg) => {
    const pathsWithMarkers = svg.querySelectorAll(
      'path[marker-end], path[marker-start]'
    );
    if (pathsWithMarkers.length !== 0) {
      const clonedDef = markerDef.cloneNode(true);
      svg.insertBefore(clonedDef, svg.firstChild);
    }
  });
  markerDef.remove();
}

export async function exportToPng(
  fileName: string,
  diagram: DiagramExportSource,
  signal?: AbortSignal
) {
  const dataUri = await getExportPngDataUri(diagram, signal);
  downloadFile(dataUri, fileName);
}

/**
 * @internal Exported for tests.
 */
export function getDiagramNodesAndEdges(diagram: DiagramExportSource) {
  const edges = diagram.getEdges().map((edge) => ({
    ...edge,
    // In export we dont want it to be highlighted.
    selected: false,
    animated: false,
  }));
  const nodes = diagram.getNodes().map((node) => ({
    ...node,
    // In export we dont want it to be highlighted.
    selected: false,
    fields: node.fields.map((field) => ({
      ...field,
      // In export we dont want field to be highlighted
      // either by individual selection or by relationship selection.
      variant: undefined,
      selected: false,
    })),
  }));
  return { nodes, edges };
}

function ExportCanvas({
  nodes,
  edges,
  onReady,
}: ReturnType<typeof getDiagramNodesAndEdges> & {
  onReady: (diagram: DiagramInstance) => void;
}) {
  const diagram = useRef(useDiagram());
  useEffect(() => rafraf(() => onReady(diagram.current)), [onReady]);
  return (
    <Diagram edges={edges} nodes={nodes} onlyRenderVisibleElements={false} />
  );
}

export function getExportPngDataUri(
  diagram: DiagramExportSource,
  signal?: AbortSignal
): Promise<string> {
  const { nodes, edges } = getDiagramNodesAndEdges(diagram);
  const initialBounds = getNodesBounds(nodes);
  const measure = nodes.some(
    ({ measured }) => !measured?.width || !measured?.height
  );
  const container = document.createElement('div');
  container.setAttribute('data-testid', 'export-diagram-container');
  container.style.position = 'fixed';
  container.style.top = '100vh';
  container.style.left = '100vw';
  container.style.width = `${Math.max(1, initialBounds.width)}px`;
  container.style.height = `${Math.max(1, initialBounds.height)}px`;
  document.body.appendChild(container);

  let cancelCapture: (() => void) | undefined;
  const capture = new Promise<string>((resolve, reject) => {
    function captureDiagram(rendered: DiagramInstance) {
      const viewport = container.querySelector('.react-flow__viewport');
      if (!(viewport instanceof HTMLElement)) {
        reject(new Error('Diagram element not found'));
        return;
      }
      const bounds = measure
        ? getNodesBounds(rendered.getNodes())
        : initialBounds;
      container.style.width = `${bounds.width}px`;
      container.style.height = `${bounds.height}px`;
      const transform = getViewportForBounds(
        bounds,
        bounds.width,
        bounds.height,
        0.5,
        2,
        `${spacing[400]}px`
      );
      moveSvgDefsToViewportElement(container, viewport);
      cancelCapture = rafraf(() => {
        toPng(viewport, {
          backgroundColor: '#fff',
          pixelRatio: 2,
          width: bounds.width,
          height: bounds.height,
          style: {
            width: `${bounds.width}px`,
            height: `${bounds.height}px`,
            transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.zoom})`,
          },
          filter: (node) => !node.classList?.contains('node-add-field-button'),
        }).then(resolve, reject);
      });
    }

    // Compass Web only has access to react-dom when embedded in MMS.
    // eslint-disable-next-line react/no-deprecated
    ReactDOM.render(
      <DiagramProvider>
        <ExportCanvas nodes={nodes} edges={edges} onReady={captureDiagram} />
      </DiagramProvider>,
      container
    );
  });
  return abortable(capture, { signal }).finally(() => {
    cancelCapture?.();
    // eslint-disable-next-line react/no-deprecated
    ReactDOM.unmountComponentAtNode(container);
    container.remove();
  });
}

export function exportToJson(fileName: string, model: StaticModel) {
  const json = getExportJsonFromModel(model);
  const blob = new Blob([JSON.stringify(json, null, 2)], {
    type: 'application/json',
  });
  const url = window.URL.createObjectURL(blob);
  downloadFile(url, fileName, () => {
    window.URL.revokeObjectURL(url);
  });
}

export function getExportJsonFromModel({
  collections,
  relationships,
}: StaticModel) {
  return {
    collections: Object.fromEntries(
      collections.map((collection) => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { ns, fieldData, ...ignoredProps } = collection;
        return [ns, { ns, jsonSchema: mapFieldDataToJsonSchema(fieldData) }];
      })
    ),
    relationships,
  };
}

export function downloadFile(
  uri: string,
  fileName: string,
  cleanup?: () => void
) {
  const link = document.createElement('a');
  link.download = fileName;
  link.href = uri;
  link.click();
  setTimeout(() => {
    link.remove();
    cleanup?.();
  }, 0);
}
