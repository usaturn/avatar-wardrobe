import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "csv-parse/sync";
import { build } from "esbuild";
import sharp from "sharp";
import {
  CategoriesSchema, FilterSchema, ImageMapSchema, ImportRowSchema, PhotoRowSchema,
  ProductSchema, PublicIndexSchema, splitCaption, TermsSchema,
} from "../../src/core/index.ts";
import { loadConfig } from "../../src/core/node.ts";

for (const moved of [false, true]) {
  test(moved ? "移設先から同じ写真と辞書を開く" : "初期配置で写真と辞書を開く", async t => {
    const root = await mkdtemp(join(tmpdir(), "wardrobe-sample-"));
    t.after(() => rm(root, { recursive: true }));
    const file = join(root, "config.json");
    const data = join(root, moved ? "登録 ファイル" : "data");
    const photos = join(root, moved ? "撮影 素材" : "photos");
    await cp("samples/data", data, { recursive: true });
    await cp("samples/photos", photos, { recursive: true });
    if (moved) {
      await writeFile(file, JSON.stringify({ dataRoot: "登録 ファイル", photoRoot: photos, base: "/gallery/" }));
    } else {
      await cp("samples/config.json", file);
    }

    const config = await loadConfig(file);
    assert.equal(config.dataRoot, await realpath(data));
    const json = async (name: string) => JSON.parse(await readFile(join(config.dataRoot, name), "utf8"));
    const categories = CategoriesSchema.parse(await json("categories.json"));
    TermsSchema.parse(await json("terms.json"));
    for (const name of await readdir(join(config.dataRoot, "products"))) {
      const product = ProductSchema.parse(await json(join("products", name)));
      assert.equal(name, product.id + ".json");
      assert.ok(Object.hasOwn(categories, product.category));
    }
    const table = async (name: string): Promise<unknown[]> =>
      parse(await readFile(join(config.dataRoot, name)), {
        columns: true, delimiter: name.endsWith(".tsv") ? "\t" : ",", bom: true,
      });
    for (const raw of await table("imports.tsv")) ImportRowSchema.parse(raw);
    const images = new Set<string>();
    for (const name of await readdir(join(config.dataRoot, "photos"))) {
      for (const raw of await table(join("photos", name))) {
        const row = PhotoRowSchema.parse(raw);
        assert.ok(!images.has(row.image));
        images.add(row.image);
        for (const path of [row.image, row.thumbnail]) {
          if (!path) continue;
          const image = join(config.photoRoot, path);
          assert.equal(await realpath(image), await realpath(join(photos, path)));
          assert.ok((await sharp(image).metadata()).width);
        }
      }
    }
    assert.ok(images.size > 0);
  });
}

test("公開用の例を JSON にして読み戻し、管理用の情報が混ざると拒否する", async () => {
  const { images, filter, index } = await import("../../samples/examples.ts");
  ImageMapSchema.parse(images);
  FilterSchema.parse(filter);
  PublicIndexSchema.parse(JSON.parse(JSON.stringify(index)));
  const photos = [{ ...index.photos[0], image: "/private/original.png" }];
  const products = [{ ...index.products[0], version: "private" }];
  assert.throws(() => PublicIndexSchema.parse({ ...index, photos }));
  assert.throws(() => PublicIndexSchema.parse({ ...index, products }));
});

test("用語参照から公開辞書を引くときも、特別なプロパティ名の説明を失わない", async () => {
  const { index } = await import("../../samples/examples.ts");
  const source = JSON.parse('{"__proto__":"原型","constructor":"組み立て","夜光糸":"光る糸"}');
  const terms = TermsSchema.parse(source);
  const published = PublicIndexSchema.parse(JSON.parse(JSON.stringify({ ...index, terms })));
  for (const [name, explanation] of Object.entries(source)) {
    const [ref] = splitCaption("[[" + name + "]]");
    assert.ok(ref && typeof ref !== "string");
    assert.equal(published.terms[ref.term], explanation);
  }
  assert.equal(Object.getPrototypeOf(published.terms), Object.prototype);
});

test("辞書の特殊なキーにも分類名と説明の制限を適用する", () => {
  assert.throws(() => CategoriesSchema.parse(JSON.parse('{"__proto__":"無効な分類"}')));
  assert.throws(() => TermsSchema.parse(JSON.parse('{"__proto__":42}')));
  assert.throws(() => TermsSchema.parse({ 夜光糸: " " }));
  assert.throws(() => TermsSchema.parse(["説明"]));
});

test("共通のブラウザ用エントリを Node API なしでバンドルできる", async () => {
  await build({ entryPoints: ["src/core/index.ts"], bundle: true, platform: "browser", write: false });
});
