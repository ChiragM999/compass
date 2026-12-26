import {
  snippetCompletion,
  type CompletionResult,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete';
import type { CompletionOptions } from '../autocompleter';
import { completer } from '../autocompleter';
import {
  resolveTokenAtCursor,
  completeWordsInString,
  mapMongoDBCompletionToCodemirrorCompletion,
  isPropertyValue,
  getPropertyNameFromPropertyToken,
  parents,
} from './utils';

export type FilterValueCompletions = (
  context: CompletionContext,
  field: string
) => Completion[];

export type FieldValueCompletions = (
  context: CompletionContext,
  field: string,
  prefix: string,
  quoted: boolean
) => Promise<Completion[]>;

type QueryCompletionResult = (CompletionResult & { filterTools?: true }) | null;
type QueryCompletionSource = (
  context: CompletionContext
) => QueryCompletionResult | Promise<QueryCompletionResult>;

function idDateCompletions() {
  return [
    snippetCompletion("{ $gt: ISODate('${YYYY-MM-DD}') }", {
      label: 'created after',
    }),
    snippetCompletion("{ $lt: ISODate('${YYYY-MM-DD}') }", {
      label: 'created before',
    }),
    snippetCompletion(
      "{ $gte: ISODate('${1:YYYY-MM-DD}'), $lt: ISODate('${2:YYYY-MM-DD}') }",
      { label: 'created between' }
    ),
  ];
}

/**
 * Autocompleter for MongoDB queries, completes field names, query
 * operators, and bson values based on the context.
 */
export const createQueryAutocompleter = (
  options: Pick<CompletionOptions, 'fields' | 'serverVersion'> = {},
  suggestIdDates = true,
  filterValueCompletions?: FilterValueCompletions,
  fieldValueCompletions?: FieldValueCompletions
): QueryCompletionSource => {
  let fieldCompletions: ReturnType<typeof completer> | undefined;
  let valueCompletions: ReturnType<typeof completer> | undefined;

  return async (context) => {
    const token = resolveTokenAtCursor(context);

    // Don't autocomplete while in a comment.
    if (['BlockComment', 'LineComment'].includes(token.type.name)) {
      return null;
    }
    if (suggestIdDates || filterValueCompletions || fieldValueCompletions) {
      const property = [token, ...parents(token)].find(
        ({ name }) => name === 'Property' || name === 'PatternProperty'
      );
      const object = property?.parent;
      const expression = object?.parent;
      // Lezer recovers an unfinished object with a quoted key as an assignment pattern.
      const topLevelObject =
        (object?.name === 'ObjectExpression' &&
          expression?.name === 'SingleExpression') ||
        (object?.name === 'ObjectPattern' &&
          expression?.name === 'AssignmentExpression' &&
          expression.parent?.name === 'SingleExpression' &&
          object.to === expression.to);
      const colon = property?.getChild(':');
      const fieldToken = property?.firstChild;
      const fieldSource =
        fieldToken && context.state.sliceDoc(fieldToken.from, fieldToken.to);
      const literalField =
        fieldSource &&
        topLevelObject &&
        /^([A-Za-z_][\w]*|"[^$"\\\r\n][^"\\\r\n]*"|'[^$'\\\r\n][^'\\\r\n]*')$/.test(
          fieldSource
        );
      if (
        fieldValueCompletions &&
        property &&
        colon &&
        context.pos >= colon.to &&
        literalField
      ) {
        const literal = colon.nextSibling;
        const string = literal?.name === 'String' && literal;
        const quoted =
          !!string && context.pos > string.from && context.pos < string.to;
        const empty =
          (!literal || literal.type.isError) &&
          /^\s*$/.test(context.state.sliceDoc(colon.to, property.to)) &&
          /^\s*$/.test(context.state.sliceDoc(colon.to, context.pos));
        const prefix =
          quoted && string
            ? context.state.sliceDoc(string.from + 1, context.pos)
            : '';
        const completeString =
          string &&
          /^("[^"\\\r\n]*"|'[^'\\\r\n]*')$/.test(
            context.state.sliceDoc(string.from, string.to)
          );
        if (empty || (quoted && completeString)) {
          const field = getPropertyNameFromPropertyToken(
            context.state,
            property
          );
          const values = await fieldValueCompletions(
            context,
            field,
            prefix,
            quoted
          );
          if (context.aborted) return null;
          if (values.length) {
            const dateOptions = empty
              ? [
                  ...(filterValueCompletions?.(context, field) ?? []),
                  ...(suggestIdDates && field === '_id'
                    ? idDateCompletions()
                    : []),
                ]
              : [];
            return {
              from: quoted && string ? string.from : context.pos,
              to:
                quoted && string
                  ? string.to
                  : Math.max(context.pos, property.to),
              options: [...values, ...dateOptions],
              filterTools: true,
              filter: false,
            };
          }
        }
      }

      if (
        property &&
        colon &&
        context.pos >= colon.to &&
        /^\s*$/.test(context.state.sliceDoc(colon.to, context.pos))
      ) {
        const field = getPropertyNameFromPropertyToken(context.state, property);
        const queryOptions =
          literalField &&
          /^\s*$/.test(context.state.sliceDoc(context.pos, property.to))
            ? (filterValueCompletions?.(context, field) ?? [])
            : [];
        const idOptions =
          suggestIdDates && field === '_id' ? idDateCompletions() : [];
        if (queryOptions.length) {
          return {
            from: context.pos,
            to: property.to,
            options: [...queryOptions, ...idOptions],
            filterTools: true,
            filter: false,
          };
        }
        if (idOptions.length) return { from: context.pos, options: idOptions };
      }
    }
    const prefix = context.state
      .sliceDoc(token.from, context.pos)
      .replace(/^("|')/, '');

    if (!prefix) {
      return null;
    }

    const isValueCompletion = isPropertyValue(token);

    if (isValueCompletion && token.type.name === 'String') {
      return completeWordsInString(context) ?? null;
    }

    const completions = isValueCompletion
      ? (valueCompletions ??= completer('', {
          meta: ['bson', 'bson-legacy-uuid'],
          ...options,
        }))
      : (fieldCompletions ??= completer('', {
          meta: ['query', 'field:identifier'],
          ...options,
        }));

    return {
      from: token.from,
      to: token.to,
      options: completions
        .filter((completion) =>
          completion.value.toLowerCase().includes(prefix.toLowerCase())
        )
        .map((completion) =>
          mapMongoDBCompletionToCodemirrorCompletion(completion)
        ),
      filter: false,
    };
  };
};
