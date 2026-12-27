import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { chromium, type Page } from "playwright";
import { readSnapshot } from "../../src/data/index.ts";
import { fixture, pageFor } from "./fixture.ts";

async function open(t: TestContext, origin: string) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const response = await page.goto(origin);
  assert.ok(response?.ok());
  await page.locator("#photo:not([hidden]) input[type=file]:enabled").waitFor({ state: "attached" });
  return page;
}

async function save(page: Page, button = "#submit", expected = 200) {
  const status = page.getByRole("status");
  const before = await status.innerText();
  const response = page.waitForResponse(r => r.url().endsWith("/api/save"));
  await page.locator(button).click();
  const result = await response;
  assert.equal(result.status(), expected, await result.text());
  await page.waitForSelector("#editor:not(:disabled)", { state: "attached" });
  const message = await status.innerText();
  assert.ok(message.length && (message !== before || result.ok()));
  return message;
}

test("BOOTH の部分失敗と重複を扱い、再取得しても編集結果と旧名の写真を残す", async t => {
  const first = "https://booth.pm/ja/items/1234";
  const second = "https://booth.pm/ja/items/2345";
  let title = "新しい帽子";
  const { config, requested, origin } = await fixture(t, async url =>
    url === first ? new Response(null, { status: 404 }) : pageFor(url, title));
  const page = await open(t, origin);
  await page.locator("#products-tab").click();
  const select = page.locator("#target");
  await select.selectOption("import");
  const urls = page.locator("#urls");
  await urls.fill(first + "\n" + second);
  await page.locator("#category").selectOption("hair");
  const message = await save(page);
  assert.ok(message.includes(first) && message.includes("404"));
  assert.equal(await urls.inputValue(), first);
  const get = async () => (await readSnapshot(config)).data.products.find(p => p.url === second)!;
  const product = await get();
  assert.equal(product.category, "hair");
  await urls.fill(second);
  await save(page);
  assert.deepEqual(requested, [first, second]);

  await select.selectOption(product.id);
  const name = "雨の日の帽子";
  await page.locator("#name").fill(name);
  await page.locator("#category").selectOption("outfit");
  await page.locator("#aliases").fill("雨具");
  await save(page);
  const edited = await get();
  assert.ok(edited.aliases.includes(product.name) && edited.aliases.includes("雨具"));
  title = "改訂版";
  await page.locator("#target").selectOption(product.id);
  await save(page, "#refresh");
  assert.deepEqual(requested, [first, second, second]);
  assert.deepEqual(await get(), { ...edited, name, category: "outfit", originalName: title });

  const { products, photos } = (await readSnapshot(config)).data;
  const old = products.find(p => p.aliases.length && p.id !== product.id)!;
  await select.selectOption(old.id);
  await page.locator("#name").fill("新しい商品名");
  await save(page);
  assert.deepEqual((await readSnapshot(config)).data.photos, photos);
});

test("手入力した同じ分類の2商品とドロップした写真を保存し、競合時は入力を残す", async t => {
  const { config, requested, origin } = await fixture(t);
  const page = await open(t, origin);
  await page.locator("#products-tab").click();
  const names = ["自作の飾り", "別のお店の飾り"];
  const url = "https://example.org/shop";
  for (const name of names) {
    await page.locator("#target").selectOption("");
    await page.locator("#name").fill(name);
    await page.locator("#category").selectOption("accessory");
    if (name === names[1]) await page.locator("#url").fill(url);
    await save(page);
  }
  const products = (await readSnapshot(config)).data.products.filter(p => names.includes(p.name));
  assert.equal(products.length, names.length);
  assert.equal(products.find(p => p.name === names[1])?.url, url);
  assert.equal(requested.length, 0);

  await page.locator("#photos-tab").click();
  const bytes = await readFile("samples/photos/夕 空.png");
  const image = "朝 焼け.png";
  await page.locator("#drop").evaluate((el, { image, data }) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(data)], image, { type: "image/png" }));
    el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  }, { image, data: [...bytes] });
  await page.locator("#preview").evaluate((img: HTMLImageElement) => img.decode());
  for (const p of products) await page.getByRole("checkbox", { name: new RegExp(p.id) }).check();
  const caption = "夜明け <&>\n雲の上 🌤️";
  const tags = ["春", "遠足"];
  await page.locator("#caption").fill(caption);
  await page.locator("#tags").fill(tags.join("|"));
  await save(page);
  const photo = (await readSnapshot(config)).data.photos.find(p => p.image === image)!;
  assert.deepEqual(new Set(photo.products), new Set(products.map(p => p.id)));
  assert.equal(photo.caption, caption);
  assert.deepEqual(photo.tags, tags);
  assert.deepEqual(await readFile(join(config.photoRoot, image)), bytes);
  await page.locator("#target").selectOption(photo.id);
  const unsaved = "まだ保存していない内容";
  await page.locator("#caption").fill(unsaved);
  await appendFile(join(config.dataRoot, "terms.json"), "\n");
  await save(page, "#submit", 409);
  assert.equal(await page.locator("#caption").inputValue(), unsaved);
  assert.deepEqual((await readSnapshot(config)).data.photos.find(p => p.id === photo.id), photo);
});

test("一言の編集で別名や独自列を書き換えず、商品の変更時も未登録名を残す", async t => {
  const { config, origin } = await fixture(t);
  const path = join(config.dataRoot, "photos/2026-11-managed.tsv");
  const other = "未知の髪飾り";
  const row = 'dawn.jpg\t"月衣 | ' + other + '"\t"メモ"';
  const table = "image\tproducts\tcustom\tcaption\n" + row + "\t";
  await writeFile(path, table + "変更前\n");
  const page = await open(t, origin);
  const get = async () => (await readSnapshot(config)).data.photos.find(p => p.image === "dawn.jpg")!;
  const photo = await get();
  await page.locator("#target").selectOption(photo.id);
  const text = "星空";
  await page.locator("#caption").fill(text);
  await save(page);
  assert.deepEqual(await get(), { ...photo, caption: text });
  assert.ok((await readFile(path, "utf8")).startsWith(table));
  await page.locator("#target").selectOption(photo.id);
  await page.getByRole("checkbox", { checked: true }).uncheck();
  await save(page);
  assert.deepEqual(await get(), { ...photo, products: [], caption: text, unknownProducts: [other] });
});

test("別ポートのページから埋め込みとフォーム送信を試しても保存されない", async t => {
  const { origin, config, state } = await fixture(t);
  const before = await readSnapshot(config);
  const page = await open(t, origin);
  const site = createServer((_, response) => {
    response.setHeader("Content-Type", "text/html");
    response.end('<iframe src="' + origin + '"></iframe><form method="post" enctype="multipart/form-data" ' +
      'action="' + origin + '/api/save"><input name="data"><button>Send</button></form>');
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  t.after(() => new Promise<void>(resolve => site.close(() => resolve())));
  const address = site.address();
  assert.ok(address && typeof address !== "string");
  await page.goto("http://127.0.0.1:" + address.port);
  assert.ok(!page.frames().some(frame => frame.url().startsWith(origin + "/")));
  await page.locator("input").fill(JSON.stringify({
    version: (await state()).version, kind: "addProduct", name: "帽子", category: "hair", aliases: [],
  }));
  const response = page.waitForResponse(r => r.url() === origin + "/api/save");
  await page.locator("button").click();
  assert.equal((await response).status(), 403);
  assert.deepEqual((await readSnapshot(config)).files, before.files);
});

test("再読み込みに失敗しても選択中の商品の編集が新規登録に変わらない", async t => {
  const { origin, config } = await fixture(t);
  const page = await open(t, origin);
  const before = (await readSnapshot(config)).data.products;
  const item = before.find(p => !p.url)!;
  await page.locator("#products-tab").click();
  await page.locator("#target").selectOption(item.id);
  await page.route("**/api/state", route => route.abort(), { times: 1 });
  await page.locator("#reload").click();
  await page.locator("#reload:enabled").waitFor();
  const name = "編集後の名前";
  await page.locator("#name").fill(name);
  await save(page);
  const after = (await readSnapshot(config)).data.products;
  assert.equal(after.length, before.length);
  assert.equal(after.find(p => p.id === item.id)?.name, name);
});
