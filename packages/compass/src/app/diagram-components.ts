// Only the modeling workspace uses these runtime exports. Re-exporting them
// from the shared components entry pulls the entire diagram engine into startup.
export * from '@mongodb-js/compass-components';
export {
  DiagramProvider,
  Diagram,
  useDiagram,
  getNodesBounds,
  getViewportForBounds,
  applyLayout,
  getCoordinatesForNewNode,
} from '@mongodb-js/diagramming';
