import { join } from "node:path";
import { importBooth } from "../booth/index.ts";
import type { Config, Diagnostic, ImportOptions } from "../core/index.ts";
import { readImports, readSnapshot } from "../data/index.ts";
import { saveEdits } from "../store/index.ts";

export async function importProducts(
  config: Config, refresh: boolean, io: Pick<ImportOptions, "fetch" | "wait">,
) {
  // 通信中の編集も保存時に検出できるよう、取得前の状態を使い続ける。
  const before = await readSnapshot(config);
  const { products, categories } = before.data;
  const rows = await readImports(join(config.dataRoot, "imports.tsv"));
  const { changes, skipped, failures } = await importBooth(rows, {
    ...io, existing: products, categories, refresh: refresh ? products.map(p => p.id) : [],
  });
  const result = { added: 0, updated: 0, skipped: skipped.length, failures, diagnostics: [] as Diagnostic[] };
  if (!changes.length) return result;

  const saved = await saveEdits(config, before, changes);
  if (!saved.ok) return { ...result, diagnostics: saved.diagnostics };
  for (const change of changes) {
    if (change.kind === "addProduct") result.added++;
    else result.updated++;
  }
  return result;
}
