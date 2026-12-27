import { buildSite } from "../src/build/index.ts";
import { loadConfig } from "../src/core/node.ts";

try {
  const [path = "private/config.json", ...rest] = process.argv.slice(2);
  if (rest.length || path.startsWith("-")) {
    throw new Error("使い方: npx --no-install tsx scripts/build.ts [設定パス]");
  }
  const { outputRoot, photoCount, productCount } = await buildSite(await loadConfig(path));
  console.log(`写真 ${photoCount} 枚、商品 ${productCount} 件を ${outputRoot} に出力しました`);
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
