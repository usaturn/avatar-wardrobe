import { startAdmin } from "../src/admin/index.ts";
import { loadConfig } from "../src/core/node.ts";

const [path = "private/config.json", port = "4322", ...rest] = process.argv.slice(2);
if (rest.length || !/^\d+$/.test(port) || Number(port) > 65535) {
  throw new Error("使い方: npx --no-install tsx scripts/admin.ts [設定パス] [ポート番号 0〜65535]");
}

const server = await startAdmin(await loadConfig(path), Number(port));
console.log("Avatar Wardrobe 管理画面 " + server.url);
const close = () => server.close();
process.once("SIGINT", close);
process.once("SIGTERM", close);
