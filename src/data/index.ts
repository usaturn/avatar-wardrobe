import { readFile } from "node:fs/promises";
import { ImportRowSchema, type Diagnostic, type ImportRow } from "../core/index.ts";
import { DataError, decode, throwIfErrors } from "./input.ts";
import { readTable } from "./table.ts";

export { DataError };

export async function readImports(path: string): Promise<ImportRow[]> {
  let text: string;
  try {
    text = decode(await readFile(path));
  } catch (error) {
    throw new DataError([{ severity: "error", file: path, reason: String(error) }]);
  }

  const diagnostics: Diagnostic[] = [];
  const rows: ImportRow[] = [];
  for (const { values, source } of readTable(text, path, "imports", diagnostics)) {
    const { url, name, category } = values;
    const result = ImportRowSchema.safeParse({ url, ...(name && { name }), ...(category && { category }) });
    if (result.success) rows.push(result.data);
    else diagnostics.push({ severity: "error", file: path, line: source.line, reason: "url が空です" });
  }
  throwIfErrors(diagnostics);
  return rows;
}

export { readSnapshot } from "./snapshot.ts";
