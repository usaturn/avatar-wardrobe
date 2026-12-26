import assert from "node:assert/strict";
import { test } from "node:test";
import { PublicIndexSchema } from "../../src/core/index.ts";
import { photoId } from "../../src/core/node.ts";
import { makeIndex } from "../../src/search/index.ts";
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
