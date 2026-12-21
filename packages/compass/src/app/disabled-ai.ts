import { createServiceLocator } from '@mongodb-js/compass-app-registry';
import { Fragment } from 'react';

// Shared plugins resolve their service locators even when the AI UI is disabled.
const assistant = { getIsAssistantEnabled: () => false };
export const compassAssistantServiceLocator = createServiceLocator(
  () => assistant
);
export const atlasAiServiceLocator = createServiceLocator(() => ({}));
export const useAssistantActions = () => assistant;
export const useSyncAssistantGlobalState = () => undefined;
export const CompassAssistantProvider = Fragment;
export const ToolsControllerProvider = Fragment;
export const AtlasAiServiceProvider = Fragment;
export const APP_NAMES_FOR_PROMPT = { Compass: 'Compass' };

const hidden = () => null;
export default hidden;
export const CompassAssistantDrawer = hidden;
export const CompassGenerativeAIPlugin = hidden;
export const AIExperienceEntry = hidden;
export const GenerativeAIInput = hidden;
export const createAIPlaceholderHTMLPlaceholder = hidden;

// Settings hides sections with no configurable fields. Mock data generation
// requires an AI-generated schema, so there is no offline entry point for it.
export const genaiFields: string[] = [];
export const MAX_COLLECTION_NESTING_DEPTH = 7;
export function unavailable(): never {
  throw new Error('AI is unavailable in this build');
}
export const getDefaultFakerMethod = unavailable;
export const isValidFakerMethod = unavailable;
