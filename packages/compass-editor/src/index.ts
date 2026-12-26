export type { CompletionWithServerInfo, EditorRef } from './types';
export { prettify } from './prettify';
export type { FormatOptions } from './prettify';
export {
  CodemirrorInlineEditor,
  CodemirrorMultilineEditor,
  setCodemirrorEditorValue,
  getCodemirrorEditorValue,
} from './editor';
export { JSONPreview } from './json-preview';
export { JSONText, JSONView, MAX_JSON_VIEW_LENGTH } from './json-view';
export type { JSONFold } from './json-view';
export { generatedJSONFolds } from './editor';
export { ReadOnlyCode } from './read-only-code';
export type { EditorView, Command, Annotation, Completer } from './editor';
export type { Extension } from '@codemirror/state';
export type { Action } from './action-button';
export { createDocumentAutocompleter } from './codemirror/document-autocompleter';
export { createValidationAutocompleter } from './codemirror/validation-autocompleter';
export { createQueryAutocompleter } from './codemirror/query-autocompleter';
export { createStageAutocompleter } from './codemirror/stage-autocompleter';
export { createAggregationAutocompleter } from './codemirror/aggregation-autocompleter';
export { createSearchIndexAutocompleter } from './codemirror/search-index-autocompleter';
export {
  createQueryHistoryAutocompleter,
  type SavedQuery,
} from './codemirror/query-history-autocompleter';
export { createQueryWithHistoryAutocompleter } from './codemirror/query-autocompleter-with-history';
export { useJsonSchemaAutocompleter } from './use-json-schema-autocompleter';
export type { JsonSchemaAutocompleterResult } from './use-json-schema-autocompleter';
export { useSafeIntegerLinter } from './codemirror/use-safe-integer-linter';

export { isPipelineStageList } from './is-pipeline-stage-list';
export {
  getQuerySyntaxError,
  highlightQueryError,
} from './codemirror/query-error';
export {
  replaceQueryText,
  undoQueryText,
} from './codemirror/replace-query-text';
export type {
  FieldValueCompletions,
  FilterValueCompletions,
} from './codemirror/query-autocompleter';
export { acceptCompletion, completionStatus } from '@codemirror/autocomplete';

export { getConditionRanges, listenForCompletionMenu } from './editor';
