#!/usr/bin/env node
import { setTimeout } from "node:timers/promises";
import { startAdmin } from "../admin/index.ts";
import { importProducts } from "../build/import.ts";
import { build } from "./build.ts";
import { configure } from "./config.ts";

function parse(args: string[]) {
  const command = args.shift();
  if (!command || !["init", "admin", "import", "build"].includes(command)) {
    throw new Error("avatar-wardrobe の操作に init、admin、import、build のいずれかを指定してください");
  }
  let path = "private/config.json";
  let port = 4322;
  let refresh = false;
  const seen = new Set<string>();
  while (args.length) {
    const option = args.shift()!;
    if (seen.has(option)) throw new Error(option + " が重複しています");
    seen.add(option);
    if (option === "--refresh" && command === "import") {
      refresh = true;
    } else if (option === "--config" || (option === "--port" && command === "admin")) {
      const value = args.shift();
      if (!value?.trim() || value.startsWith("-")) throw new Error(option + " に値を指定してください");
      if (option === "--config") path = value;
      else if (/^\d+$/.test(value) && Number(value) <= 65535) port = Number(value);
      else throw new Error("--port には 0〜65535 の整数を指定してください");
    } else {
      throw new Error(command + " では指定できない引数です " + option);
    }
  }
  return { command, path, port, refresh };
}

try {
  const { command, path, port, refresh } = parse(process.argv.slice(2));
  const config = await configure(path, command === "init");
  if (command === "init") {
    console.log("設定 " + path + "、登録先 " + config.dataRoot);
  } else if (command === "admin") {
    const server = await startAdmin(config, port);
    console.log("Avatar Wardrobe 管理画面 " + server.url);
    const close = () => server.close();
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  } else if (command === "import") {
    const { added, updated, skipped, failures, diagnostics } =
      await importProducts(config, refresh, { fetch, wait: setTimeout });
    console.log(`追加 ${added}、更新 ${updated}、スキップ ${skipped}、取得失敗 ${failures.length}`);
    for (const failure of failures) console.error(failure.url, failure.reason);
    for (const diagnostic of diagnostics) console.error(diagnostic.file, diagnostic.reason);
    if (failures.length || diagnostics.length) process.exitCode = 1;
  } else {
    const { outputRoot, photoCount, productCount } = await build(config);
    console.log(`写真 ${photoCount} 枚、商品 ${productCount} 件を ${outputRoot} に出力しました`);
  }
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
