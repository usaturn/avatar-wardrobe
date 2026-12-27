import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import type { Page } from "playwright";
import { startAdmin } from "../../src/admin/index.ts";
import { buildSite } from "../../src/build/index.ts";
import type { Config } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";
import { lastProduct, png, product, published, setup, table, withPage } from "./fixtures.ts";

type Entry = { image: string; products: string; tags: string; caption: string };

async function save(page: Page, entry: Entry) {
  for (const item of [product, lastProduct]) {
    await page.locator(`#choices input[value="${item.id}"]`).setChecked(item.id === entry.products);
  }
  await page.locator("#tags").fill(entry.tags);
  await page.locator("#caption").fill(entry.caption);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/api/save")),
    page.locator("#submit").click(),
  ]);
  assert.equal(response.status(), 200, await response.text());
  await page.locator("#editor:enabled").waitFor();
}

async function rebuild(config: Config, entries: Entry[]) {
  console.log("再ビルドの期待値", entries);
  await buildSite(config);
  const photos = await published(config);
  const actual = photos.map(({ id, products, unknownProducts, tags, caption }) =>
    ({ id, products, unknownProducts, tags, caption }));
  console.log("公開件数", photos.length, "実測", actual);
  assert.equal(photos.length, entries.length);
  assert.equal(new Set(photos.map(p => p.id)).size, entries.length);
  for (const { image, products, tags, caption } of entries) {
    const id = photoId(image);
    assert.deepEqual(actual.find(p => p.id === id), {
      id, products: [products], unknownProducts: [], tags: [tags], caption,
    });
  }
}

async function registerBoth(config: Config, page: Page, first: Entry) {
  const target = page.locator("#target");
  await target.selectOption({ label: first.image });
  const form = {
    image: await page.locator("#filename").textContent(),
    products: await page.locator("#choices input:checked").evaluateAll(
      inputs => inputs.map(input => (input as HTMLInputElement).value)),
    tags: await page.locator("#tags").inputValue(),
    caption: await page.locator("#caption").inputValue(),
  };
  console.log("管理画面の編集前", form);
  assert.deepEqual(form, { ...first, products: [first.products] });
  const edited = { ...first, products: lastProduct.id, tags: "公園", caption: "日暮れに散歩" };
  await save(page, edited);
  await rebuild(config, [edited]);

  const second = { image: "upload.png", products: lastProduct.id, tags: "冬", caption: "初雪" };
  console.log("管理画面で新規登録 → ファイルで編集", second);
  await target.selectOption("");
  const buffer = await png("red");
  await page.locator("#file").setInputFiles({ name: second.image, mimeType: "image/png", buffer });
  await page.locator("#preview").evaluate(img => (img as HTMLImageElement).decode());
  await save(page, second);

  assert.deepEqual(await readFile(join(config.photoRoot, second.image)), buffer);
  const dir = join(config.dataRoot, "photos");
  const managed = (await readdir(dir)).filter(file => file.endsWith("-managed.tsv"));
  assert.equal(managed.length, 1);
  const rows: Entry[] = parse(await readFile(join(dir, managed[0])), { columns: true, delimiter: "\t" });
  console.log("ファイルの編集前", rows);
  assert.deepEqual(rows.map(({ image, products, tags, caption }) => ({ image, products, tags, caption })), [second]);
  const revised = { ...second, products: product.id, tags: "山", caption: "雪の尾根" };
  await table(config, managed[0], [revised]);
  await rebuild(config, [edited, revised]);
}

export async function register(dir: string) {
  const config = await setup(dir);
  const first = { image: "manual.png", products: product.id, tags: "朝", caption: "湖畔にて" };
  console.log("ファイルで新規登録 → 管理画面で編集", first);
  await writeFile(join(config.photoRoot, first.image), await png("blue"));
  await table(config, "manual.tsv", [first]);
  const server = await startAdmin(config, 0);
  try {
    await withPage(server.url, page => registerBoth(config, page, first));
  } finally {
    await server.close();
  }
}
