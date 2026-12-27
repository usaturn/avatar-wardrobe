import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { buildSite } from "../../src/build/index.ts";
import { importProducts } from "../../src/build/import.ts";
import { PublicIndexSchema } from "../../src/core/index.ts";
import { readSnapshot } from "../../src/data/index.ts";
import { cli, expectFailure, sample } from "./sample.ts";

const failedUrl = "https://booth.pm/ja/items/900000000002";
const addedUrl = "https://booth.pm/ja/items/900000000003";
const wait = async () => {};

function listing(url: string, name: string, shop: string) {
  const product = { "@type": "Product", url, name, brand: { name: shop } };
  return new Response('<script type="application/ld+json">' + JSON.stringify(product) + "</script>");
}

test("取得失敗の後も追加し、手動補完した商品と重複行を再取得しない", async t => {
  const { config } = await sample(t);
  await writeFile(join(config.dataRoot, "imports.tsv"), ["url", failedUrl, addedUrl, addedUrl].join("\n"));
  const requests: string[] = [];
  const fetch = async (url: string) => {
    requests.push(url);
    return url === failedUrl ? new Response(null, { status: 404 }) : listing(url, "朝の帽子", "仕立屋");
  };
  const report = await importProducts(config, false, { fetch, wait });
  assert.equal(report.added, 1);
  assert.equal(report.skipped, 1);
  assert.equal(report.failures.length, 1);
  assert.equal(report.failures[0].url, failedUrl);
  assert.ok(report.failures[0].reason);
  const manual = {
    id: "booth-900000000002", name: "空の靴", originalName: "空の靴", category: "accessory",
    aliases: [], shop: "", url: failedUrl,
  };
  await writeFile(join(config.dataRoot, "products", manual.id + ".json"), JSON.stringify(manual));
  const again = await importProducts(config, false, { fetch, wait });
  assert.equal(again.skipped, 3);
  assert.deepEqual(requests, [failedUrl, addedUrl]);
  const { data } = await readSnapshot(config);
  assert.deepEqual(data.products.find(p => p.id === manual.id), manual);
  assert.ok(data.products.some(p => p.url === addedUrl));
  const built = await buildSite(config);
  assert.equal(built.outputRoot, config.outputRoot);
  assert.equal(built.photoCount, data.photos.length);
  assert.equal(built.productCount, data.products.length);
  const index = PublicIndexSchema.parse(JSON.parse(await readFile(join(built.outputRoot, "photos.json"), "utf8")));
  assert.ok(index.products.some(p => p.id === manual.id && p.name === manual.name));
});

test("明示した更新で一覧の商品の掲載情報だけを差し替える", async t => {
  const { config } = await sample(t);
  const { data } = await readSnapshot(config);
  const edited = data.products.find(p => p.url)!;
  const omitted = { ...edited, id: "booth-900000000002", name: "別の商品", url: failedUrl, aliases: [] };
  await writeFile(join(config.dataRoot, "products", omitted.id + ".json"), JSON.stringify(omitted));
  const originalName = "改訂版のケープ";
  const shop = "新しい店";
  const requests: string[] = [];
  const report = await importProducts(config, true, {
    wait, fetch: async url => {
      requests.push(url);
      return listing(url, originalName, shop);
    },
  });
  assert.equal(report.updated, 1);
  assert.deepEqual(requests, [edited.url]);
  const after = await readSnapshot(config);
  assert.deepEqual(after.data.products.find(p => p.id === edited.id), { ...edited, originalName, shop });
  assert.deepEqual(after.data.products.find(p => p.id === omitted.id), omitted);
});

test("取得中の編集を上書きせず、保存できなかった変更を数えない", async t => {
  const { config } = await sample(t);
  const { data } = await readSnapshot(config);
  const concurrent = { ...data.products.find(p => p.url)!, name: "手編集" };
  const report = await importProducts(config, true, {
    wait, fetch: async url => {
      await writeFile(join(config.dataRoot, "products", concurrent.id + ".json"), JSON.stringify(concurrent));
      return listing(url, "新版", "店");
    },
  });
  assert.ok(report.diagnostics.length);
  assert.equal(report.updated + report.added, 0);
  const after = await readSnapshot(config);
  assert.deepEqual(after.data.products.find(p => p.id === concurrent.id), concurrent);
});

test("取り込み CLI は既定設定で登録済みを飛ばし、引数・TSV・取得対象の誤りを通知する", async t => {
  const { cwd, config, path } = await sample(t);
  const existing = cli(cwd, "import");
  assert.equal(existing.status, 0, existing.stderr);
  assert.ok(existing.stdout.trim());
  expectFailure(cli(cwd, "import", "--unknown"));
  expectFailure(cli(cwd, "import", path, path));
  const table = join(config.dataRoot, "imports.tsv");
  await writeFile(table, "unknown\ninvalid");
  expectFailure(cli(cwd, "import", path));
  const invalid = "https://example.invalid/item";
  await writeFile(table, "url\n" + invalid);
  const failure = cli(cwd, "import", path, "--refresh");
  expectFailure(failure);
  assert.ok(failure.stderr.includes(invalid));
});
