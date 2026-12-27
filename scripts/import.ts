import { setTimeout } from "node:timers/promises";
import { importProducts } from "../src/build/import.ts";
import { loadConfig } from "../src/core/node.ts";

try {
  const args = process.argv.slice(2);
  const refresh = args.at(-1) === "--refresh";
  if (refresh) args.pop();
  const [path = "private/config.json"] = args;
  if (args.length > 1 || path.startsWith("-")) {
    throw new Error("使い方: npx --no-install tsx scripts/import.ts [設定パス] [--refresh]");
  }

  const { added, updated, skipped, failures, diagnostics } =
    await importProducts(await loadConfig(path), refresh, { fetch, wait: setTimeout });
  console.log(`追加 ${added}、更新 ${updated}、スキップ ${skipped}、取得失敗 ${failures.length}`);
  for (const failure of failures) console.error(failure.url, failure.reason);
  for (const diagnostic of diagnostics) console.error(diagnostic.file, diagnostic.reason);
  if (failures.length || diagnostics.length) process.exitCode = 1;
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
