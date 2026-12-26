import { javascriptLanguage } from '@codemirror/lang-javascript';

const MAX_PIPELINE_LENGTH = 1024 * 1024;

export function isPipelineStageList(source: string): boolean {
  if (source.length > MAX_PIPELINE_LENGTH) {
    return false;
  }
  const tree = javascriptLanguage.parser.parse(source);
  let hasError = false;
  tree.iterate({
    enter(node) {
      if (node.type.isError) {
        hasError = true;
      }
      return !hasError;
    },
  });
  if (hasError) {
    return false;
  }

  const isComment = (node: { name: string }) =>
    node.name === 'LineComment' || node.name === 'BlockComment';

  let statement = tree.topNode.firstChild;
  while (statement && isComment(statement)) {
    statement = statement.nextSibling;
  }
  if (statement?.name !== 'ExpressionStatement') {
    return false;
  }
  for (let next = statement.nextSibling; next; next = next.nextSibling) {
    if (!isComment(next)) {
      return false;
    }
  }

  const array = statement.firstChild;
  if (array?.name !== 'ArrayExpression') {
    return false;
  }
  let expectStage = true;
  for (let node = array.firstChild; node; node = node.nextSibling) {
    if (isComment(node) || node.name === '[' || node.name === ']') {
      continue;
    }
    if (node.name !== (expectStage ? 'ObjectExpression' : ',')) {
      return false;
    }
    expectStage = !expectStage;
  }
  return true;
}
