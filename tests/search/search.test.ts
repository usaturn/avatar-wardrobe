import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { PublicIndexSchema } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";
import { decodeFilter, encodeFilter, makeIndex, select } from "../../src/search/index.ts";
import { collection } from "./fixture.ts";

test("全写真を元の順で公開し、同じ写真の同じ商品は一度だけ数える", () => {
  const { data, images, cape, pin, ribbon } = collection();
  images[photoId("extra.jpg")] = images[data.photos[0].id];
  const before = structuredClone({ data, images });
  const index = makeIndex(data, images);

  assert.deepEqual({ data, images }, before);
  assert.deepEqual(index.products.map(p => p.id), data.products.map(p => p.id));
  assert.deepEqual(index.products.map(p => p.count), [4, 3, 2, 1, 0]);
  assert.deepEqual(index.photos.map(p => p.id), data.photos.map(p => p.id));
  assert.deepEqual(index.photos[24].products, [cape.id, pin.id, ribbon.id]);
  assert.deepEqual(index.photos[2].unknownProducts, data.photos[2].unknownProducts);
  assert.deepEqual(index.categories, data.categories);
  assert.deepEqual(index.terms, data.terms);
  assert.equal(index.products[0].url, cape.url);
  assert.equal(index.products[1].url, undefined);
  for (const [i, photo] of index.photos.entries()) {
    assert.deepEqual(photo.images, images[photo.id]);
    assert.equal(photo.caption, data.photos[i].caption);
    assert.equal(photo.alt, data.photos[i].alt);
    assert.deepEqual(photo.tags, data.photos[i].tags);
  }

  // 保存用の列や商品名の原文が混ざれば、公開用の厳密なスキーマに通らない。
  const published = JSON.parse(JSON.stringify(index));
  PublicIndexSchema.parse(published);
});

test("画像が欠けたときは対応する写真を特定できる", () => {
  const { data, images } = collection();
  const missing = data.photos[24].id;
  delete images[missing];
  assert.throws(() => makeIndex(data, images), (error: Error) => error.message.includes(missing));
});

test("未使用の画像も含めて公開基点の重複と非公開フィールドの混入を拒否する", () => {
  const { data, images } = collection();
  const pair = images[data.photos[0].id];
  const withBase = { ...pair.list, path: "/wardrobe/" + pair.list.path };
  assert.throws(() => makeIndex(data, { ...images, [photoId("extra.png")]: { ...pair, list: withBase } }));
  Object.assign(pair.large, { source: data.photos[0].image });
  assert.throws(() => makeIndex(data, images));
});

test("商品名、同じ分類の商品、タグを写真単位で絞り込み、条件を解除できる", () => {
  const { data, images, pin, ribbon, tags } = collection();
  const index = makeIndex(data, images);
  const before = structuredClone(index);
  const ids = data.photos.map(p => p.id);
  const both = [pin.id, ribbon.id];
  const last = select(index, { query: "ケープ", products: both, tags: [...tags, "正月"] });

  assert.deepEqual(select(index, { query: "ケープ", products: both, tags: [] }), ids.slice(24));
  assert.deepEqual(select(index, { query: "ケープ", products: [pin.id], tags: [] }),
    [ids[0], ...ids.slice(24)]);
  assert.deepEqual(select(index, { query: " 　", products: [ribbon.id], tags: [] }), ids.slice(24));
  assert.deepEqual(select(index, { query: "", products: [], tags }), ids.slice(24));
  assert.deepEqual(select(index, { query: "", products: [], tags: [] }), ids);
  assert.deepEqual(last, ids.slice(-1));
  assert.deepEqual(index, before);
});

test("未登録の語や別商品の同名、無効な条件で結果を広げない", () => {
  const { data, images, unused, pin } = collection();
  const index = makeIndex(data, images);
  assert.deepEqual(select(index, { query: data.photos[2].unknownProducts[0], products: [], tags: [] }), []);
  assert.deepEqual(select(index, { query: "", products: [unused.id], tags: [] }), []);
  assert.deepEqual(select(index, { query: "鈴", products: [pin.id], tags: ["冬"] }), []);
  for (const url of ["product=local-missing", "product=", "tag=未登録", "tag="]) {
    const filter = decodeFilter(new URLSearchParams(`product=${pin.id}&${url}`));
    assert.deepEqual(select(index, filter), []);
  }
});

test("複数指定と記号を含む共有 URL から、初回表示の外にある写真を同じ順で復元する", () => {
  const { data, images, pin, ribbon, bell, tags } = collection();
  const index = makeIndex(data, images);
  const ids = data.photos.map(p => p.id);
  const filter = { query: " riＢb ", products: [pin.id, ribbon.id, pin.id], tags };
  assert.deepEqual(select(index, { query: filter.query, products: [], tags: [] }), ids.slice(24));
  const expected = ids.slice(24);
  assert.deepEqual(select(index, filter), expected);
  const params = new URLSearchParams(encodeFilter(filter).toString());
  params.append("q", "余分な検索語");
  params.append("other", "無関係");
  const restored = decodeFilter(params);
  assert.deepEqual(restored, filter);
  assert.deepEqual(select(index, restored), expected);
  assert.deepEqual(select(index, decodeFilter(new URLSearchParams("product=" + bell.id))), ids.slice(-1));
});

test("既存のリンクは表示名が変わっても商品 ID とタグで同じ写真を選ぶ", () => {
  const { data, images, cape } = collection();
  const filter = decodeFilter(new URLSearchParams(`?product=${cape.id}&tag=和装`));
  const expected = data.photos.slice(24).map(p => p.id);
  assert.deepEqual(select(makeIndex(data, images), filter), expected);
  cape.name = "新しい名前";
  assert.deepEqual(select(makeIndex(data, images), filter), expected);
});

test("ブラウザから Node 専用の依存なしで検索を利用できる", async () => {
  await build({ entryPoints: ["src/search/index.ts"], bundle: true, platform: "browser", write: false });
});
