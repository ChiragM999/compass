import ConnectionForm from './components/connection-form';
import {
  ColorCircleGlyph,
  NoColorCircleGlyph,
} from './components/color-circle-glyphs';
import ConnectionFormModal from './components/connection-form-modal';
import { adjustConnectionOptionsBeforeConnect } from './hooks/use-connect-form';

export {
  adjustConnectionOptionsBeforeConnect,
  ConnectionFormModal,
  ColorCircleGlyph,
  NoColorCircleGlyph,
};

export type { ConnectionFormFolderOption } from './components/connection-form';

export {
  useConnectionColor,
  DefaultColorCode,
  CONNECTION_COLOR_CODES,
} from './hooks/use-connection-color';

export default ConnectionForm;
