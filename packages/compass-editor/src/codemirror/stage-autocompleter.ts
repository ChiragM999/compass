import type { CompletionSource } from '@codemirror/autocomplete';
import type { CompletionOptions } from '../autocompleter';
import { completer } from '../autocompleter';
import {
  createAceCompatAutocompleter,
  createCompletionResultForIdPrefix,
} from './ace-compat-autocompleter';
import { aggLink, completeWordsInString } from './utils';
import { createQueryAutocompleter } from './query-autocompleter';

export const createStageAutocompleter = ({
  stageOperator,
  utmSource,
  utmMedium,
  ...options
}: Pick<
  CompletionOptions,
  'fields' | 'serverVersion' | 'utmSource' | 'utmMedium'
> & {
  stageOperator?: string;
} = {}): CompletionSource => {
  // Every stage gets an autocompleter, most are never used
  let queryAutocompleter: CompletionSource | undefined;

  let fieldsReferenceCompletions: ReturnType<typeof completer> | undefined;
  const getFieldsReferenceCompletions = () => {
    return (fieldsReferenceCompletions ??= completer('', {
      ...options,
      meta: ['field:reference'],
    }));
  };

  let systemVariableCompletions: ReturnType<typeof completer> | undefined;
  const getSystemVariableCompletions = () =>
    (systemVariableCompletions ??= completer('', {
      ...options,
      meta: ['variable:system'],
    }));

  let stageCompletions: ReturnType<typeof completer> | undefined;
  const getStageCompletions = () => {
    return (stageCompletions ??= createStageCompletions());
  };
  const createStageCompletions = () =>
    completer('', {
      ...options,
      meta: [
        'expr:*',
        'conv',
        'bson',
        'bson-legacy-uuid',
        'field:identifier',
        ...([
          '$project',
          '$group',
          '$bucket',
          '$bucketAuto',
          '$setWindowFields',
        ].includes(stageOperator ?? '')
          ? (['accumulator', 'accumulator:*'] as const)
          : []),
      ],
    }).map((completion) => {
      if (completion.meta?.startsWith('expr:')) {
        return {
          ...completion,
          get description() {
            return `<p>${aggLink(completion.value, {
              utmSource,
              utmMedium,
            })} pipeline operator</p>`;
          },
        };
      }

      return completion;
    });

  return createAceCompatAutocompleter({
    String({ prefix, context }) {
      if (prefix.text.startsWith('$')) {
        return createCompletionResultForIdPrefix({
          prefix,
          completions: prefix.text.startsWith('$$')
            ? getSystemVariableCompletions()
            : getFieldsReferenceCompletions(),
          // We don't need escaping, we are inside a string
          escape: 'never',
        });
      }

      return completeWordsInString(context);
    },
    IdentifierLike({ prefix, context }) {
      if (stageOperator === '$match') {
        queryAutocompleter ??= createQueryAutocompleter(options);
        return queryAutocompleter(context);
      }
      return createCompletionResultForIdPrefix({
        prefix,
        completions: getStageCompletions(),
      });
    },
  });
};
