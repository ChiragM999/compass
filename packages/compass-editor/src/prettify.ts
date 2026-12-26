import {
  createScanner,
  format as formatJson,
  parse,
  SyntaxKind,
} from 'jsonc-parser';
import type { Edit, ParseError } from 'jsonc-parser';

export type FormatOptions = { singleQuote?: boolean };

type CodeFormatter = (
  code: string,
  fileName: string,
  options: FormatOptions & {
    indentStyle: 'space';
    indentWidth: number;
    lineWidth: number;
    trailingComma: 'none';
    // The types of the package say boolean, which it rejects when it runs
    semi?: 'always' | 'as-needed';
  }
) => string;

let formatCode: CodeFormatter | undefined;

// 1.6 MB of WebAssembly that most sessions need only after a while
function getFormatter(): CodeFormatter {
  if (!formatCode) {
    const oxc: { format: CodeFormatter } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('@wasm-fmt/oxc_fmt/node');
    formatCode = (...args) => {
      try {
        return oxc.format(...args);
      } catch (error) {
        // It throws the message without an error around it
        throw typeof error === 'string' ? new SyntaxError(error) : error;
      }
    };
  }
  return formatCode;
}

// `applyEdits` of the parser copies the whole text for every edit, which takes
// half a second for 80 KB. The formatter returns its edits in order
function applySortedEdits(code: string, edits: Edit[]): string {
  let result = '';
  let end = 0;
  for (const { offset, length, content } of edits) {
    result += code.slice(end, offset) + content;
    end = offset + length;
  }
  return result + code.slice(end);
}

// The code formatter would change quotes, which JSON does not allow
function formatStrictJson(code: string): string | null {
  const errors: ParseError[] = [];
  parse(code, errors);
  if (errors.length > 0) {
    return null;
  }
  return applySortedEdits(
    code,
    formatJson(code, undefined, { tabSize: 2, insertSpaces: true, eol: '\n' })
  ).trim();
}

const LEADING_COMMENTS = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/;

function quoteKeys(code: string): string {
  const scanner = createScanner(code, true);
  let quoted = '';
  let end = 0;
  let key: { offset: number; name: string } | null = null;
  for (
    let token = scanner.scan();
    token !== SyntaxKind.EOF;
    token = scanner.scan()
  ) {
    if (token === SyntaxKind.ColonToken && key) {
      quoted += `${code.slice(end, key.offset)}"${key.name}"`;
      end = key.offset + key.name.length;
    }
    const name = scanner.getTokenValue();
    key =
      token === SyntaxKind.Unknown && /^[$\w]+$/.test(name)
        ? { offset: scanner.getTokenOffset(), name }
        : null;
  }
  return quoted + code.slice(end);
}

// On its own, `{ foo: 1 }` would be a block with a label. The right side of an
// assignment is an expression and doesn't get parentheses around it
const ASSIGNMENT = '_ = ';

export function prettify(
  code: string,
  parser:
    'javascript-expression' | 'javascript' | 'json' = 'javascript-expression',
  formatOptions?: FormatOptions
): string {
  if (parser === 'json') {
    const formatted =
      formatStrictJson(code) ?? formatStrictJson(quoteKeys(code));
    if (formatted !== null) {
      return formatted;
    }
  }

  const options = {
    indentStyle: 'space',
    indentWidth: 2,
    lineWidth: 50,
    trailingComma: 'none',
    ...formatOptions,
  } as const;

  if (parser === 'javascript') {
    return getFormatter()(code, 'code.js', options).trim();
  }

  const comments = LEADING_COMMENTS.exec(code)?.[0] ?? '';
  const expression = code.slice(comments.length).trimEnd();
  if (!expression) {
    return code.trim();
  }
  // The semicolon would not be the last character before a trailing comment
  const lastLine = expression.slice(expression.lastIndexOf('\n') + 1);
  const semicolon = !lastLine.includes('//') && !lastLine.endsWith('*/');
  const formatted = getFormatter()(
    `${comments}${ASSIGNMENT}(${expression}\n)`,
    'code.js',
    {
      ...options,
      lineWidth: options.lineWidth + ASSIGNMENT.length,
      semi: semicolon ? 'always' : 'as-needed',
    }
  ).trim();
  const formattedComments = LEADING_COMMENTS.exec(formatted)?.[0] ?? '';
  if (
    !formatted.startsWith('_ =', formattedComments.length) ||
    (semicolon && !formatted.endsWith(';'))
  ) {
    // Left as it was, because of a `prettier-ignore` comment
    return code.trim();
  }
  return (
    formattedComments +
    formatted
      .slice(formattedComments.length, semicolon ? -1 : undefined)
      .replace(/^_ =\s+/, '')
      // Comments after the expression belong to the assignment
      .replace(/(?:\n {2}\/\/[^\n]*)+$/, (lines) =>
        lines.replaceAll('\n  ', '\n')
      )
  );
}
