// Replaces dist/cdt-analyser.js of @mongodb-js/mongodb-ts-autocomplete, which
// parses the line with the TypeScript compiler only to find the collection in
// db.<collection>.find(
export const compileSourceFile = (code: string) => code;

export function inferCollectionNameFromFunctionCall(code: string) {
  return (
    /\.\s*([\p{ID_Start}$_][\p{ID_Continue}$]*)\s*\.\s*(?:aggregate|find|findOne)\s*\(/u.exec(
      code
    )?.[1] ?? null
  );
}
