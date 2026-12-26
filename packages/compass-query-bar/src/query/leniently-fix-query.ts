import { parse, ParseMode } from '@mongodb-js/shell-bson-parser';

async function _isValidQuery(query: string): Promise<boolean> {
  try {
    return !!(await parse(query, {
      mode: ParseMode.Loose,
    }));
  } catch {
    return false;
  }
}

// Add _id: ObjectId("<id>") when a user pastes only an object id.
function _fixObjectIdInQuery(query: string): string | undefined {
  const objectIdRegex = /^{([0-9a-fA-F]{24})}$/;

  const match = query.match(objectIdRegex);
  if (match) {
    return `{ _id: ObjectId("${match[1]}") }`;
  }
}

async function _fixBraceEscapingInQuery(
  query: string
): Promise<string | undefined> {
  const isValid = await _isValidQuery(query);
  if (isValid) {
    return;
  }

  if (query.startsWith('{') && query.endsWith('}')) {
    const queryWithoutWrappingBraces = query.substring(1, query.length - 1);
    const isInnerQueryValid = await _isValidQuery(queryWithoutWrappingBraces);
    if (isInnerQueryValid) {
      return queryWithoutWrappingBraces;
    }
  } else {
    const wrappedQuery = `{${query}}`;
    if (await _isValidQuery(wrappedQuery)) {
      return wrappedQuery;
    }
  }
}

export async function lenientlyFixQuery(
  query: string
): Promise<string | false> {
  query = query.trim();

  if (query === '') {
    return '\\{${}}';
  }

  let modified = false;

  const fixedObjectId = _fixObjectIdInQuery(query);
  if (fixedObjectId) {
    modified = true;
    query = fixedObjectId;
  }

  const fixedBraceEscaping = await _fixBraceEscapingInQuery(query);
  if (fixedBraceEscaping) {
    modified = true;
    query = fixedBraceEscaping;
  }

  if (!modified) {
    return false;
  }

  // Add template formatting to put the cursor position before the last closing brace.
  query = query.replaceAll('{', '\\{');
  const caretPosition = query.lastIndexOf('}');

  query =
    query.substring(0, caretPosition) + '${}' + query.substring(caretPosition);
  return query;
}

const maxListBytes = 65536;
const maxIds = 500;
const byteLength = (value: string) => new TextEncoder().encode(value).length;

export function exceedsIdListSize(value: string): boolean {
  return value.length > maxListBytes || byteLength(value) > maxListBytes;
}

export const ID_LIST_TOO_LARGE =
  'List too large. Paste up to 500 IDs and 64 KiB.';
export const INVALID_ID_UNICODE =
  'IDs contain invalid Unicode. Correct the text and paste again.';

const jsonString = /^"(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/;
const singleString = /^'(?:[^'\\]|\\(?:['"\\/bfnrt]|u[0-9a-fA-F]{4}))*'/;
const bareId = /^[A-Za-z0-9_.-]+/;

function decodeId(token: string, quote: string): unknown {
  try {
    if (quote === '"') return JSON.parse(token);
    if (quote === "'") {
      const json = token.slice(1, -1).replace(/\\'|\\.|"/g, (part) => {
        if (part === "\\'") return "'";
        return part === '"' ? '\\"' : part;
      });
      return JSON.parse(`"${json}"`);
    }
  } catch {
    return;
  }
  return token;
}

export type IdList = {
  ids: string[];
  duplicates: number;
  kind: 'hex' | 'text';
  filter: string;
};

export function parseIdList(
  input: string
): IdList | 'too-large' | 'invalid-unicode' | undefined {
  if (input.trimStart().startsWith('{')) return;
  if (exceedsIdListSize(input)) {
    return 'too-large';
  }
  const text = input.trim();
  const ids: string[] = [];
  if (text.startsWith('[')) {
    let entries: unknown;
    try {
      entries = JSON.parse(text);
    } catch {
      return;
    }
    if (!Array.isArray(entries)) return;
    if (entries.length > maxIds) return 'too-large';
    for (const entry of entries) {
      if (typeof entry !== 'string' || !entry.length) return;
      if (byteLength(entry) > 256) return 'too-large';
      ids.push(entry);
    }
  } else {
    if (!/[,\n]/.test(text)) return;
    const quote = text[0];
    const tokenPattern =
      quote === '"' ? jsonString : quote === "'" ? singleString : bareId;
    let delimiter: string | undefined;
    let remaining = text;
    while (remaining) {
      const token = tokenPattern.exec(remaining)?.[0];
      if (!token) return;
      const id: unknown = decodeId(token, quote);
      if (typeof id !== 'string' || !id.length) return;
      if (ids.length === maxIds || byteLength(id) > 256) return 'too-large';
      ids.push(id);
      const rest = remaining.slice(token.length).replace(/^[ \t]+/, '');
      if (!rest) break;
      // One list item per line, as copied out of a JSON array, ends in `,\n`
      const separator = /^(?:(,)[ \t]*(?:\r?\n)?|(\r?\n))[ \t]*/.exec(rest);
      if (!separator || (delimiter && delimiter !== (separator[1] ?? '\n')))
        return;
      delimiter = separator[1] ?? '\n';
      remaining = rest.slice(separator[0].length);
      // A trailing comma is only clear after a quoted item
      if (!remaining && (delimiter !== ',' || !/["']/.test(quote))) return;
    }
  }
  if (ids.length < 2) return;
  if (ids.some((id) => /[\uD800-\uDFFF]/u.test(id))) return 'invalid-unicode';
  const unique = [...new Set(ids)];
  const filter = `{ _id: { $in: ${JSON.stringify(unique)} } }`;
  if (byteLength(filter) > maxListBytes) return 'too-large';
  return {
    ids: unique,
    duplicates: ids.length - unique.length,
    kind: unique.every((id) => /^[0-9a-fA-F]{24}$/.test(id)) ? 'hex' : 'text',
    filter,
  };
}
